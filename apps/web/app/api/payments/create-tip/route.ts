import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { stripe } from '@/src/lib/stripe';
import { addStripePaymentIntentIdToMetadata } from '@/src/lib/stripe-payment-intent-metadata';
import {
  createStripeCustomerEphemeralKey,
  getOrCreateStripeCustomer,
  paymentIntentCustomerOptions,
  type StripePayerProfile,
} from '@/src/lib/stripe-payment-sheet-customer';
import { PLATFORM_FEE_DECIMAL, PLATFORM_FEE_PERCENT, getMinimumTipAmount } from '@/src/lib/platform-fees';
import { isTippableCreator } from '@/src/lib/tippable-creator';
import { createServiceClient } from '@/src/lib/supabase';
import { handleGiftBundleTip } from '@/src/lib/gift-bundle-tip';
import { resolveTipDestinationStripeAccountId } from '@/src/lib/payouts/payout-readiness';

// Currencies Stripe can charge in directly. Others (e.g. NGN, KES, GHS) fall back to USD; local payout at withdrawal.
const STRIPE_SUPPORTED_CURRENCIES = new Set([
  'usd', 'gbp', 'eur', 'cad', 'aud', 'sgd', 'hkd', 'jpy', 'nzd', 'dkk', 'sek', 'nok', 'chf',
  'mxn', 'brl', 'inr', 'pln', 'zar', 'krw', 'try', 'thb', 'myr', 'php', 'idr', 'aed', 'sar', 'ils',
  'egp', 'ars', 'clp', 'cop', 'pen', 'vnd', 'cny',
]);

// Stripe minimum charge per currency (in major units). NGN etc. charge in USD so use USD minimum when fallback.
const STRIPE_MIN_AMOUNTS: Record<string, number> = {
  usd: 0.5,
  gbp: 0.3,
  eur: 0.5,
  jpy: 50,
  krw: 500,
  inr: 0.5,
  mxn: 10,
  brl: 0.5,
  aud: 0.5,
  cad: 0.5,
  chf: 0.5,
  dkk: 2.5,
  nok: 3,
  sek: 3,
  sgd: 0.5,
  hkd: 4,
  nzd: 0.5,
  thb: 15,
  myr: 2,
  php: 25,
  idr: 5000,
  vnd: 10000,
  aed: 2,
  sar: 2,
  ils: 2,
  pln: 2,
  zar: 5,
  try: 2,
  egp: 15,
  ars: 100,
  clp: 500,
  cop: 2000,
  pen: 2,
  cny: 3,
};

function stripeAmountInMinorUnits(amountMajor: number, currencyLower: string): number {
  const zeroDecimal = new Set(['jpy', 'krw', 'vnd', 'clp', 'pyg', 'jod', 'kwd', 'omr', 'bif', 'djf', 'gnf', 'kmf', 'xaf', 'xof', 'mad']);
  if (zeroDecimal.has(currencyLower)) return Math.round(amountMajor);
  return Math.round(amountMajor * 100);
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
  };
  return NextResponse.json({ error: 'Method not allowed' }, { status: 405, headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
  };

  try {
    let supabase;
    let user;
    let authError;

    // Check for Authorization header (mobile app) - try ALL mobile app headers
    const authHeader = request.headers.get('authorization') || 
                      request.headers.get('Authorization') ||
                      request.headers.get('x-authorization') ||
                      request.headers.get('x-auth-token') ||
                      request.headers.get('x-supabase-token');
    
    if (authHeader && (authHeader.startsWith('Bearer ') || request.headers.get('x-supabase-token'))) {
      // Mobile app authentication
      const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7) : authHeader;
      supabase = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
          global: {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          },
        }
      );
      
      const { data: userData, error: userError } = await supabase.auth.getUser();
      user = userData.user;
      authError = userError;
    } else {
      const cookieStore = await cookies();
      supabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
          cookies: {
            get(name: string) {
              return cookieStore.get(name)?.value;
            },
            set(name: string, value: string, options: CookieOptions) {
              try {
                cookieStore.set({ name, value, ...options });
              } catch {
                /* ignore */
              }
            },
            remove(name: string, options: CookieOptions) {
              try {
                cookieStore.set({ name, value: '', ...options, maxAge: 0 });
              } catch {
                /* ignore */
              }
            },
          },
        }
      );
      const {
        data: { user: userData },
        error: userError,
      } = await supabase.auth.getUser();
      user = userData;
      authError = userError;
    }
    
    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401, headers: corsHeaders }
      );
    }
    
    const raw = await request.text();
    let body: {
      creatorId?: string;
      amount?: number;
      message?: string;
      isAnonymous?: boolean;
      userTier?: string;
      paymentMethod?: string;
      trackId?: string;
      liveStreamId?: string;
      sessionId?: string;
    };
    try {
      body = raw ? (JSON.parse(raw) as typeof body) : {};
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: corsHeaders });
    }
    const {
      creatorId,
      amount,
      message,
      isAnonymous,
      userTier: _userTierIgnored = 'free',
      paymentMethod = 'card',
      trackId: trackIdRaw,
      liveStreamId: liveStreamIdRaw,
      sessionId: sessionIdRaw,
    } = body;

    const trackId = typeof trackIdRaw === 'string' && trackIdRaw.trim() ? trackIdRaw.trim() : null;
    const liveStreamIdCandidate =
      typeof liveStreamIdRaw === 'string' && liveStreamIdRaw.trim() ? liveStreamIdRaw.trim() : null;
    const sessionIdCandidate =
      typeof sessionIdRaw === 'string' && sessionIdRaw.trim() ? sessionIdRaw.trim() : null;
    
    // Validate required fields
    if (!creatorId || !amount || amount <= 0) {
      return NextResponse.json(
        { error: 'Creator ID and valid amount are required' },
        { status: 400, headers: corsHeaders }
      );
    }

    const { data: creatorProfile, error: creatorError } = await supabase
      .from('profiles')
      .select('id, role')
      .eq('id', creatorId)
      .single();

    if (creatorError || !creatorProfile) {
      return NextResponse.json(
        { error: 'Creator not found' },
        { status: 404, headers: corsHeaders }
      );
    }

    const service = createServiceClient();
    const canReceiveTips = await isTippableCreator(
      service,
      creatorId,
      creatorProfile.role,
    );
    if (!canReceiveTips) {
      return NextResponse.json(
        { error: 'Tips can only be sent to creator accounts' },
        { status: 400, headers: corsHeaders }
      );
    }

    if (trackId) {
      const { data: trackRow, error: trackErr } = await supabase
        .from('audio_tracks')
        .select('id, creator_id')
        .eq('id', trackId)
        .maybeSingle();
      if (trackErr || !trackRow) {
        return NextResponse.json({ error: 'Track not found' }, { status: 404, headers: corsHeaders });
      }
      if (trackRow.creator_id !== creatorId) {
        return NextResponse.json(
          { error: 'Track does not belong to this creator' },
          { status: 400, headers: corsHeaders },
        );
      }
    }

    let liveStreamId: string | null = null;
    if (liveStreamIdCandidate) {
      const { data: liveStreamRow } = await supabase
        .from('live_streams')
        .select('id, user_id, status')
        .eq('id', liveStreamIdCandidate)
        .maybeSingle();
      // Silently drop rather than error — a tip attempted right as a stream
      // ends shouldn't fail the whole tip, it just won't be tagged to it.
      if (liveStreamRow && liveStreamRow.user_id === creatorId && liveStreamRow.status === 'active') {
        liveStreamId = liveStreamRow.id;
      }
    }

    // Live Sessions is a separate feature from Live Streams (different
    // table, different id space) -- a tip sent from the Live Tipping modal
    // during a live session passes sessionId here, not liveStreamId.
    let sessionId: string | null = null;
    if (sessionIdCandidate) {
      const { data: sessionRow } = await supabase
        .from('live_sessions')
        .select('id, creator_id, status')
        .eq('id', sessionIdCandidate)
        .maybeSingle();
      if (sessionRow && sessionRow.creator_id === creatorId && sessionRow.status === 'live') {
        sessionId = sessionRow.id;
      }
    }

    // Gift Bundle path: no Stripe involved at all — debit the prepaid balance and
    // complete the tip synchronously. Skips every Stripe-specific step below
    // (currency support, minimum charge amount, PaymentIntent creation).
    if (paymentMethod === 'gift_bundle') {
      return handleGiftBundleTip({
        service,
        user,
        creatorId,
        amount: Number(amount),
        message,
        isAnonymous,
        trackId,
        liveStreamId,
        sessionId,
        corsHeaders,
      });
    }

    // Resolve tip currency from creator's wallet (WEB_TEAM_TIP_CURRENCY_FIX)
    const { data: creatorWallets } = await supabase
      .from('user_wallets')
      .select('currency, balance')
      .eq('user_id', creatorId)
      .order('balance', { ascending: false });

    const creatorCurrencyRaw = creatorWallets?.[0]?.currency ?? 'USD';
    const creatorCurrencyLower = String(creatorCurrencyRaw).toLowerCase();
    const tipCurrencyLower = STRIPE_SUPPORTED_CURRENCIES.has(creatorCurrencyLower)
      ? creatorCurrencyLower
      : 'usd';
    const tipCurrency = tipCurrencyLower.toUpperCase();

    const tipAmount = Number(amount);
    // Math.max against the Stripe technical minimum so the business floor can
    // never undercut it. Gift Bundle tips never reach this line — that branch
    // returns at the top of this handler, before Stripe is even resolved.
    const minAmount = Math.max(
      STRIPE_MIN_AMOUNTS[tipCurrencyLower] ?? STRIPE_MIN_AMOUNTS.usd ?? 0.5,
      getMinimumTipAmount(tipCurrencyLower),
    );
    if (tipAmount < minAmount) {
      return NextResponse.json(
        { error: 'Minimum card tip is $5 (£4, €4.50). For smaller tips, top up a Gift Bundle.' },
        { status: 400, headers: corsHeaders }
      );
    }

    // Flat 15% platform fee for all tiers (MOBILE_PRICING_MODEL_UPDATE.md)
    const normalizedTier = String(_userTierIgnored || 'free').toLowerCase();
    const platformFeeRate = PLATFORM_FEE_DECIMAL;
    const analyticsTier = ['free', 'pro', 'enterprise'].includes(normalizedTier)
      ? normalizedTier
      : ['premium', 'unlimited'].includes(normalizedTier)
        ? 'pro'
        : 'free';
    const platformFee = Math.round(tipAmount * platformFeeRate * 100) / 100;
    const creatorEarnings = Math.round((tipAmount - platformFee) * 100) / 100;

    const stripeFeeRate = PLATFORM_FEE_DECIMAL;

    // Create real Stripe payment intent
    if (!stripe) {
      return NextResponse.json({ error: 'Stripe not configured' }, { status: 500, headers: corsHeaders });
    }

    const amountMinor = stripeAmountInMinorUnits(tipAmount, tipCurrencyLower);
    const { data: creatorBank } = await supabase
      .from('creator_bank_accounts')
      .select('stripe_account_id, is_verified, stripe_requirements_due')
      .eq('user_id', creatorId)
      .not('stripe_account_id', 'is', null)
      .maybeSingle();
    // Only take the destination-charge branch when Stripe Connect is actually
    // ready to receive funds (verified, nothing outstanding). Otherwise fall
    // back to the platform-charge branch below, which pays the platform and
    // credits the creator's wallet instead -- a connected-but-unverified
    // account can't receive a direct transfer, and crediting the wallet is
    // the only way the creator still gets paid for this tip.
    const stripeAccountId = resolveTipDestinationStripeAccountId(creatorBank as {
      is_verified?: boolean | null;
      stripe_account_id?: string | null;
      stripe_requirements_due?: string[] | null;
    } | null);

    const platformFeeMinor = Math.round(amountMinor * stripeFeeRate);
    const creatorPayoutMinor = amountMinor - platformFeeMinor;

    const { data: tipperProfile } = await supabase
      .from('profiles')
      .select('display_name')
      .eq('id', user.id)
      .maybeSingle();

    const payer: StripePayerProfile = {
      soundbridgeUserId: user.id,
      email: user.email,
      displayName: tipperProfile?.display_name ?? (user.user_metadata as { full_name?: string })?.full_name,
    };

    let customerId: string | null = null;
    let ephemeral_key_secret: string | null = null;
    if (payer.email) {
      const customer = await getOrCreateStripeCustomer(stripe, payer);
      if (customer?.id) {
        customerId = customer.id;
        ephemeral_key_secret = await createStripeCustomerEphemeralKey(stripe, customer.id);
      }
    }

    const paymentIntentConfig: Record<string, unknown> = {
      amount: amountMinor,
      currency: tipCurrencyLower,
      ...(customerId ? paymentIntentCustomerOptions(customerId) : {}),
      metadata: {
        creatorId,
        tipperId: user.id,
        userTier: normalizedTier,
        paymentMethod,
        platformFee: platformFee.toString(),
        creatorEarnings: creatorEarnings.toString(),
        tipMessage: message || '',
        isAnonymous: (isAnonymous || false).toString(),
        charge_type: 'tip',
        platform_fee_amount: String(platformFeeMinor),
        platform_fee_percent: String(PLATFORM_FEE_PERCENT),
        creator_payout_amount: String(creatorPayoutMinor),
        creator_id: creatorId,
        creator_user_id: creatorId,
        ...(trackId ? { trackId } : {}),
        ...(liveStreamId ? { liveStreamId } : {}),
        ...(sessionId ? { sessionId } : {}),
      },
      description: `Tip to creator ${creatorId}`,
    };
    if (stripeAccountId && amountMinor > 0) {
      const applicationFeeMinor = Math.round(amountMinor * stripeFeeRate);
      if (applicationFeeMinor > 0 && applicationFeeMinor < amountMinor) {
        paymentIntentConfig.application_fee_amount = applicationFeeMinor;
        paymentIntentConfig.transfer_data = { destination: stripeAccountId };
      }
    }

    // Configure payment methods based on selection
    if (paymentMethod === 'apple_pay') {
      paymentIntentConfig.payment_method_types = ['card', 'apple_pay'];
      // Don't set automatic_payment_methods when specifying payment_method_types
    } else if (paymentMethod === 'google_pay') {
      paymentIntentConfig.payment_method_types = ['card', 'google_pay'];
      // Don't set automatic_payment_methods when specifying payment_method_types
    } else {
      // Regular card payment - use automatic payment methods for better UX
      paymentIntentConfig.automatic_payment_methods = {
        enabled: true,
      };
    }

    const paymentIntent = await stripe.paymentIntents.create(paymentIntentConfig as Parameters<typeof stripe.paymentIntents.create>[0]);
    await addStripePaymentIntentIdToMetadata(stripe, paymentIntent.id, (paymentIntent.metadata ?? {}) as Record<string, string>);

    // Record the tip in the enhanced tip analytics system
    const { data: tipData, error: tipError } = await supabase
      .from('tip_analytics')
      .insert({
        creator_id: creatorId,
        tipper_id: user.id,
        tipper_tier: analyticsTier,
        tip_amount: tipAmount,
        platform_fee: platformFee,
        creator_earnings: creatorEarnings,
        fee_percentage: PLATFORM_FEE_PERCENT,
        tip_message: message,
        is_anonymous: isAnonymous || false,
        stripe_payment_intent_id: paymentIntent.id,
        status: 'pending'
      })
      .select()
      .single();

    // Record in the tips table for mobile flow compatibility.
    // Service role: tips' INSERT policy no longer lets a user set
    // amount/status/recipient_id directly (RLS lockdown).
    const { data: tipsRow, error: tipsError } = await service
      .from('tips')
      .insert({
        sender_id: user.id,
        recipient_id: creatorId,
        amount: tipAmount,
        currency: tipCurrency,
        message: message,
        is_anonymous: isAnonymous || false,
        status: 'pending',
        payment_intent_id: paymentIntent.id,
        platform_fee: platformFee,
        creator_earnings: creatorEarnings,
        ...(trackId ? { track_id: trackId } : {}),
        ...(liveStreamId ? { live_stream_id: liveStreamId } : {}),
      })
      .select()
      .single();

    // Also record in the original creator_tips table for backward compatibility.
    // Service role: creator_tips' INSERT policy no longer lets a user set
    // amount/status/platform_fee/creator_earnings directly (RLS lockdown).
    const { error: legacyTipError } = await service
      .from('creator_tips')
      .insert({
        creator_id: creatorId,
        tipper_id: user.id,
        amount: tipAmount,
        currency: tipCurrency,
        message: message,
        is_anonymous: isAnonymous || false,
        stripe_payment_intent_id: paymentIntent.id,
        status: 'pending',
        ...(liveStreamId ? { live_stream_id: liveStreamId } : {}),
      });

    if (tipError) {
      console.warn('Tip analytics insert failed (non-blocking):', tipError);
    }

    if (tipsError) {
      console.error('Error creating tip record:', tipsError);
      return NextResponse.json(
        { error: 'Failed to create tip record' },
        { status: 500, headers: corsHeaders }
      );
    }

    if (legacyTipError) {
      console.error('Error creating creator_tips row:', legacyTipError);
      return NextResponse.json(
        { error: 'Failed to create tip record (creator_tips)' },
        { status: 500, headers: corsHeaders }
      );
    }

    return NextResponse.json({
      success: true,
      paymentIntentId: paymentIntent.id,
      clientSecret: paymentIntent.client_secret,
      stripe_client_secret: paymentIntent.client_secret,
      tipId: tipData.id,
      tipRecordId: tipsRow?.id || null,
      platformFee,
      creatorEarnings,
      currency: tipCurrency,
      message: 'Payment intent created',
      ...(customerId && ephemeral_key_secret
        ? { customer_id: customerId, ephemeral_key_secret }
        : {}),
    }, { headers: corsHeaders });
    
  } catch (error) {
    // Log the real error server-side, but never echo it to the client --
    // Stripe error messages can include account IDs, card-decline detail,
    // or other internal detail that shouldn't reach the fan's browser.
    console.error('Error in create-tip:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500, headers: corsHeaders });
  }
}

// Handle preflight CORS requests
export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
    },
  });
}
