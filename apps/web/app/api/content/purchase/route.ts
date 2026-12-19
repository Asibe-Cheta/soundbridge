import { NextRequest, NextResponse } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { stripe } from '@/src/lib/stripe';
import { addStripePaymentIntentIdToMetadata } from '@/src/lib/stripe-payment-intent-metadata';
import { PLATFORM_FEE_DECIMAL, PLATFORM_FEE_PERCENT } from '@/src/lib/platform-fees';
import {
  finalizeContentPurchaseFromPaymentIntent,
  finalizeResultFor,
  type FinalizeResult,
} from '@/src/lib/content-purchase-finalize';
import { contentSaleFromPaymentIntent, recordContentSale } from '@/src/lib/content-sale';
import { createServiceClient } from '@/src/lib/supabase';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  try {
    let supabase;
    let user;
    let authError;

    // Handle authentication (mobile and web)
    const authHeader = request.headers.get('authorization') || 
                      request.headers.get('Authorization') ||
                      request.headers.get('x-authorization') ||
                      request.headers.get('x-auth-token') ||
                      request.headers.get('x-supabase-token');
    
    if (authHeader && (authHeader.startsWith('Bearer ') || request.headers.get('x-supabase-token'))) {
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
              } catch (error) {}
            },
            remove(name: string, options: CookieOptions) {
              try {
                cookieStore.set({ name, value: '', ...options, maxAge: 0 });
              } catch (error) {}
            },
          },
        }
      );
      const { data: { user: userData }, error: userError } = await supabase.auth.getUser();
      user = userData;
      authError = userError;
    }
    
    if (authError || !user) {
      return NextResponse.json(
        { success: false, message: 'Authentication required' },
        { status: 401, headers: corsHeaders }
      );
    }

    // Writes the purchase record. Created before any charge, so a config problem fails first.
    const service = createServiceClient();

    const body = await request.json().catch(() => ({}));

    // Stripe Elements flow: PI already confirmed client-side (create-intent + confirmPayment)
    if (body.payment_intent_id && typeof body.payment_intent_id === 'string') {
      if (!stripe) {
        return NextResponse.json(
          { success: false, message: 'Payment system not configured' },
          { status: 500, headers: corsHeaders }
        );
      }
      const pi = await stripe.paymentIntents.retrieve(body.payment_intent_id, { expand: ['latest_charge'] });
      if (pi.status !== 'succeeded') {
        return NextResponse.json(
          { success: false, message: 'Payment not completed' },
          { status: 400, headers: corsHeaders }
        );
      }
      const result = await finalizeContentPurchaseFromPaymentIntent(supabase, user, pi, service);
      if (!result.ok) {
        return NextResponse.json(
          { success: false, message: result.message },
          { status: result.status, headers: corsHeaders }
        );
      }
      const purchase = result.purchase as Record<string, string | number | null>;
      return NextResponse.json(
        {
          success: true,
          data: {
            purchase: {
              id: purchase.id,
              user_id: purchase.user_id,
              content_id: purchase.content_id,
              content_type: purchase.content_type,
              price_paid: purchase.price_paid,
              currency: purchase.currency,
              platform_fee: purchase.platform_fee,
              creator_earnings: purchase.creator_earnings,
              transaction_id: purchase.transaction_id,
              status: purchase.status,
              purchased_at: purchase.purchased_at,
              download_count: purchase.download_count,
            },
          },
          message: result.alreadyCompleted ? 'Purchase already recorded' : 'Purchase successful',
        },
        { headers: corsHeaders }
      );
    }

    const { content_id, content_type, payment_method_id } = body;

    if (!content_id || !content_type || !payment_method_id) {
      return NextResponse.json(
        { success: false, message: 'content_id, content_type, and payment_method_id are required' },
        { status: 400, headers: corsHeaders }
      );
    }

    if (!['track', 'album', 'podcast'].includes(content_type)) {
      return NextResponse.json(
        { success: false, message: 'content_type must be track, album, or podcast' },
        { status: 400, headers: corsHeaders }
      );
    }

    // Check if user already owns the content
    const { data: existingPurchase } = await supabase
      .from('content_purchases')
      .select('id')
      .eq('user_id', user.id)
      .eq('content_id', content_id)
      .eq('content_type', content_type)
      .eq('status', 'completed')
      .single();

    if (existingPurchase) {
      return NextResponse.json(
        { success: false, message: 'You already own this content' },
        { status: 400, headers: corsHeaders }
      );
    }

    // Get content details (for tracks)
    let content: any = null;
    let creatorId: string | null = null;
    let price: number = 0;
    let currency: string = 'USD';

    if (content_type === 'track') {
      const { data: track, error: trackError } = await supabase
        .from('audio_tracks')
        .select('id, title, creator_id, is_paid, price, currency')
        .eq('id', content_id)
        .single();

      if (trackError || !track) {
        return NextResponse.json(
          { success: false, message: 'Content not found' },
          { status: 404, headers: corsHeaders }
        );
      }

      if (!track.is_paid) {
        return NextResponse.json(
          { success: false, message: 'This content is free' },
          { status: 400, headers: corsHeaders }
        );
      }

      if (track.creator_id === user.id) {
        return NextResponse.json(
          { success: false, message: 'You cannot purchase your own content' },
          { status: 400, headers: corsHeaders }
        );
      }

      content = track;
      creatorId = track.creator_id;
      price = Number(track.price);
      currency = track.currency || 'USD';
    } else if (content_type === 'album') {
      const { data: album, error: albumError } = await supabase
        .from('albums')
        .select('id, title, creator_id, is_paid, price, currency')
        .eq('id', content_id)
        .single();

      if (albumError || !album) {
        return NextResponse.json(
          { success: false, message: 'Content not found' },
          { status: 404, headers: corsHeaders }
        );
      }

      if (!album.is_paid) {
        return NextResponse.json(
          { success: false, message: 'This content is free' },
          { status: 400, headers: corsHeaders }
        );
      }

      if (album.creator_id === user.id) {
        return NextResponse.json(
          { success: false, message: 'You cannot purchase your own content' },
          { status: 400, headers: corsHeaders }
        );
      }

      content = album;
      creatorId = album.creator_id;
      price = Number(album.price);
      currency = album.currency || 'USD';
    } else {
      return NextResponse.json(
        { success: false, message: 'Podcast purchases not yet implemented' },
        { status: 501, headers: corsHeaders }
      );
    }

    const stripeChargeType = content_type === 'album' ? 'album_sale' : 'audio_sale';

    // Validate price range
    if (price < 0.99 || price > 50.00) {
      return NextResponse.json(
        { success: false, message: 'Invalid price range' },
        { status: 400, headers: corsHeaders }
      );
    }

    // 15% platform / 85% creator (MOBILE_PRICING_MODEL_UPDATE.md)
    const amountCents = Math.round(price * 100);
    const platformFeeCents = Math.round(amountCents * PLATFORM_FEE_DECIMAL);

    // Create Stripe Payment Intent
    if (!stripe) {
      return NextResponse.json(
        { success: false, message: 'Payment system not configured' },
        { status: 500, headers: corsHeaders }
      );
    }

    const { data: creatorBank } = creatorId
      ? await supabase
          .from('creator_bank_accounts')
          .select('stripe_account_id')
          .eq('user_id', creatorId)
          .not('stripe_account_id', 'is', null)
          .maybeSingle()
      : { data: null };
    const stripeAccountId = (creatorBank as { stripe_account_id?: string } | null)?.stripe_account_id;

    const creatorPayoutCents = amountCents - platformFeeCents;
    const piParams: Parameters<typeof stripe.paymentIntents.create>[0] = {
      amount: amountCents,
      currency: currency.toLowerCase(),
      payment_method: payment_method_id,
      confirm: true,
      return_url: `${process.env.NEXT_PUBLIC_SITE_URL || 'https://www.soundbridge.live'}/purchase-success`,
      metadata: {
        content_id: content_id,
        content_type: content_type,
        creator_id: creatorId || '',
        buyer_id: user.id,
        buyer_email: user.email || '',
        charge_type: stripeChargeType,
        platform_fee_amount: String(platformFeeCents),
        platform_fee_percent: String(PLATFORM_FEE_PERCENT),
        creator_payout_amount: String(creatorPayoutCents),
        reference_id: content_id,
        creator_user_id: creatorId || '',
      },
      description: `Purchase: ${content.title || 'Content'}`,
    };
    if (stripeAccountId && platformFeeCents > 0 && platformFeeCents < amountCents) {
      piParams.application_fee_amount = platformFeeCents;
      piParams.transfer_data = { destination: stripeAccountId };
    }

    const paymentIntent = await stripe.paymentIntents.create(piParams);
    await addStripePaymentIntentIdToMetadata(stripe, paymentIntent.id, (paymentIntent.metadata ?? {}) as Record<string, string>);

    if (paymentIntent.status !== 'succeeded') {
      return NextResponse.json(
        { success: false, message: 'Payment failed. Please try again.' },
        { status: 400, headers: corsHeaders }
      );
    }

    const sale = contentSaleFromPaymentIntent(paymentIntent);
    const result: FinalizeResult = sale
      ? finalizeResultFor(await recordContentSale(service, sale, 'card'))
      : { ok: false, status: 500, message: 'Could not record purchase. Contact support if you were charged.' };
    if (!('purchase' in result)) {
      return NextResponse.json(
        { success: false, message: result.message },
        { status: result.status, headers: corsHeaders }
      );
    }
    const purchase = result.purchase;

    return NextResponse.json(
      {
        success: true,
        data: {
          purchase: {
            id: purchase.id,
            user_id: purchase.user_id,
            content_id: purchase.content_id,
            content_type: purchase.content_type,
            price_paid: purchase.price_paid,
            currency: purchase.currency,
            platform_fee: purchase.platform_fee,
            creator_earnings: purchase.creator_earnings,
            transaction_id: purchase.transaction_id,
            status: purchase.status,
            purchased_at: purchase.purchased_at,
            download_count: purchase.download_count,
          },
        },
        message: 'Purchase successful',
      },
      { headers: corsHeaders }
    );

  } catch (error: any) {
    console.error('Error processing purchase:', error);
    return NextResponse.json(
      { success: false, message: error.message || 'Internal server error' },
      { status: 500, headers: corsHeaders }
    );
  }
}
