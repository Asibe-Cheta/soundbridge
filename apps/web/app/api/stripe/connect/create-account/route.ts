import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@/src/lib/stripe';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { isTransferableConnectCountry } from '@/src/lib/stripe-connect-countries';

/**
 * Currency Stripe assigns a new Express account by default for that
 * country. Covers every country in TRANSFERABLE_CONNECT_COUNTRIES.
 */
const CURRENCY_BY_COUNTRY: Record<string, string> = {
  US: 'USD',
  GB: 'GBP',
  CA: 'CAD',
  CH: 'CHF',
  LI: 'CHF',
  IS: 'ISK',
  NO: 'NOK',
  SE: 'SEK',
  DK: 'DKK',
  PL: 'PLN',
  CZ: 'CZK',
  HU: 'HUF',
  RO: 'RON',
  BG: 'BGN',
  // Eurozone (includes Croatia, which adopted EUR in 2023)
  AT: 'EUR', BE: 'EUR', HR: 'EUR', CY: 'EUR', EE: 'EUR', FI: 'EUR',
  FR: 'EUR', DE: 'EUR', GR: 'EUR', IE: 'EUR', IT: 'EUR', LV: 'EUR',
  LT: 'EUR', LU: 'EUR', MT: 'EUR', NL: 'EUR', PT: 'EUR', SK: 'EUR',
  SI: 'EUR', ES: 'EUR',
};

function getCurrencyForCountry(countryCode: string): string {
  return CURRENCY_BY_COUNTRY[countryCode.toUpperCase()] || 'USD';
}

export async function POST(request: NextRequest) {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };

  try {
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);

    if (authError || !user) {
      console.error('Authentication failed:', authError);
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401, headers: corsHeaders }
      );
    }

    if (!stripe) {
      return NextResponse.json(
        { error: 'Stripe not configured' },
        { status: 500 }
      );
    }

    // Country comes from the creator's own profile, never the request body --
    // a client-supplied country let anyone claim any country regardless of
    // where they actually are, including ones this platform can never
    // transfer money to.
    const { data: profile, error: profileError } = await supabase
      .from('profiles')
      .select('country_code')
      .eq('id', user.id)
      .single();

    if (profileError || !profile?.country_code) {
      return NextResponse.json(
        { error: 'Your profile has no country set. Please set your country in your profile before connecting a payout account.' },
        { status: 400, headers: corsHeaders }
      );
    }

    const country = String(profile.country_code).toUpperCase();

    if (!isTransferableConnectCountry(country)) {
      return NextResponse.json(
        {
          error: `Payouts to ${country} are not available yet.`,
          details: 'SoundBridge can currently only pay creators in the US, UK, EEA, Canada, or Switzerland via Stripe. We will let you know when your country is supported.',
        },
        { status: 400, headers: corsHeaders }
      );
    }

    // Create Stripe Connect account
    const account = await stripe.accounts.create({
      type: 'express',
      country,
      email: user.email,
      capabilities: {
        card_payments: { requested: true },
        transfers: { requested: true },
      },
      business_type: 'individual',
      individual: {
        email: user.email,
      },
    });

    // Every account now goes through Stripe's hosted verification -- the
    // old 'deferred' mode (create the account, skip onboarding, let
    // is_verified sit at false indefinitely with no way to complete it
    // later) is removed entirely.
    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://www.soundbridge.live';
    const accountLink = await stripe.accountLinks.create({
      account: account.id,
      refresh_url: `${baseUrl}/profile?tab=revenue&refresh=true`,
      return_url: `${baseUrl}/profile?tab=revenue&success=true`,
      type: 'account_onboarding',
    });

    const currency = getCurrencyForCountry(country);

    const { data: existingAccount } = await supabase
      .from('creator_bank_accounts')
      .select('*')
      .eq('user_id', user.id)
      .single();

    let updateError;

    if (existingAccount) {
      const { error } = await supabase
        .from('creator_bank_accounts')
        .update({
          stripe_account_id: account.id,
          verification_status: 'pending',
          is_verified: false,
          updated_at: new Date().toISOString(),
        })
        .eq('user_id', user.id);

      updateError = error;
    } else {
      const { error } = await supabase
        .from('creator_bank_accounts')
        .insert({
          user_id: user.id,
          stripe_account_id: account.id,
          verification_status: 'pending',
          is_verified: false,
          account_holder_name: user.user_metadata?.display_name || user.email,
          bank_name: 'Stripe Connect',
          account_number_encrypted: '', // Not needed for Stripe Connect
          routing_number_encrypted: '', // Not needed for Stripe Connect
          account_type: 'checking',
          currency,
        });

      updateError = error;
    }

    if (updateError) {
      console.error('Error storing Stripe account:', updateError);

      if (updateError.message?.includes('relation "creator_bank_accounts" does not exist')) {
        return NextResponse.json(
          { error: 'Database tables not set up. Please run the database setup script first.' },
          { status: 500 }
        );
      }

      return NextResponse.json(
        { error: 'Failed to store account information: ' + updateError.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      accountId: account.id,
      onboardingUrl: accountLink.url,
    }, { headers: corsHeaders });

  } catch (error: any) {
    console.error('Error creating Stripe Connect account:', error);

    if (error.type === 'StripeInvalidRequestError') {
      if (error.message?.includes('Connect')) {
        return NextResponse.json(
          {
            error: 'Stripe Connect not enabled',
            details: 'Your Stripe account needs to be set up for Connect. Please visit https://stripe.com/docs/connect to enable Connect for your account.',
            action: 'enable_connect'
          },
          { status: 400 }
        );
      }

      if (error.message?.includes('platform-profile') || error.message?.includes('managing losses')) {
        return NextResponse.json(
          {
            error: 'Platform profile setup required',
            details: 'You need to complete your Stripe Connect platform profile setup. Please visit https://dashboard.stripe.com/settings/connect/platform-profile to complete the setup.',
            action: 'setup_platform_profile',
            url: 'https://dashboard.stripe.com/settings/connect/platform-profile'
          },
          { status: 400 }
        );
      }

      return NextResponse.json(
        { error: `Stripe error: ${error.message}` },
        { status: 400 }
      );
    }

    if (error.message?.includes('relation') && error.message?.includes('does not exist')) {
      return NextResponse.json(
        { error: 'Database tables not set up. Please run the database setup script first.' },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { error: `Internal server error: ${error.message || 'Unknown error'}` },
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 200,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
}
