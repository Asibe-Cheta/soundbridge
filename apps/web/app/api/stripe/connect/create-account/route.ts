import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@/src/lib/stripe';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';
import { getCurrencyForCountry, resolveStripeConnectCountry } from '@/src/lib/stripe-connect-countries';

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
        { error: 'Authentication required', code: 'AUTH_REQUIRED' },
        { status: 401, headers: corsHeaders }
      );
    }

    if (!stripe) {
      return NextResponse.json(
        { error: 'Stripe not configured', code: 'STRIPE_NOT_CONFIGURED' },
        { status: 500, headers: corsHeaders }
      );
    }

    // Country never comes from the request body -- a client-supplied country
    // let anyone claim any country regardless of where they actually are,
    // including ones this platform can never transfer money to. It comes
    // from (in priority order, see resolveStripeConnectCountry): the
    // currency of the bank account the creator is actually onboarding, then
    // falls back to profiles.country_code. A tester can add a GBP (Monzo)
    // bank account while their profile's country is stale/unset/wrong (e.g.
    // still 'NG' from signup); the bank's own currency is the more reliable
    // signal for what Stripe account to create, so it takes priority.
    const [{ data: profile, error: profileError }, { data: existingAccount }] = await Promise.all([
      supabase.from('profiles').select('country_code').eq('id', user.id).single(),
      supabase.from('creator_bank_accounts').select('*').eq('user_id', user.id).single(),
    ]);

    if (profileError && !existingAccount) {
      // Only fatal if we also have no bank row to fall back on for country
      // derivation -- profileError alone (e.g. no profile row at all yet)
      // shouldn't block a creator who already has a bank account on file.
      return NextResponse.json(
        { error: 'Your profile has no country set. Please set your country in your profile before connecting a payout account.', code: 'COUNTRY_NOT_SET' },
        { status: 400, headers: corsHeaders }
      );
    }

    const profileCountryRaw = profile?.country_code ? String(profile.country_code).toUpperCase() : null;
    const resolution = resolveStripeConnectCountry({
      profileCountryRaw,
      bankCurrency: (existingAccount as { currency?: string } | null)?.currency,
    });

    if (!resolution.ok) {
      return NextResponse.json(
        { error: resolution.error, details: resolution.details, code: resolution.code },
        { status: resolution.status, headers: corsHeaders }
      );
    }

    const country = resolution.country;

    // Keep profiles.country_code in sync going forward, but only when it was
    // genuinely unset -- never overwrite an existing value, even one that
    // disagrees with the bank-derived country (that disagreement might be
    // real, e.g. someone banking in a different country than they live in,
    // and overwriting it silently would be a surprising side effect of
    // clicking a verification button). Service role: country_code isn't
    // necessarily writable by the user's own session client, and this is a
    // server-derived fact, not user input.
    if (resolution.derivedFromBank && !profileCountryRaw) {
      const { error: backfillError } = await createServiceClient()
        .from('profiles')
        .update({ country_code: country })
        .eq('id', user.id)
        .is('country_code', null);
      if (backfillError) {
        console.error('Failed to backfill profiles.country_code from bank currency (non-fatal):', backfillError);
      }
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

    // existingAccount was already fetched above (needed earlier for country
    // derivation) -- reused here rather than queried a second time.
    //
    // Service role, not the user's own session client: stripe_account_id,
    // verification_status, and is_verified are intentionally NOT in
    // authenticated's column grant on creator_bank_accounts as of
    // 20261125100000_emergency_lock_money_tables.sql (a user's own client
    // can no longer self-verify or self-assign a Stripe account id). Postgres
    // rejects the WHOLE statement when any referenced column lacks the
    // privilege, not just those columns, so writing these with `supabase`
    // here fails outright with "permission denied for table
    // creator_bank_accounts" -- user.id is still the server-derived,
    // already-authenticated user.id from getSupabaseRouteClient above, never
    // client-supplied.
    const service = createServiceClient();
    let updateError;

    if (existingAccount) {
      const { error } = await service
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
      const { error } = await service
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
          { error: 'Database tables not set up. Please run the database setup script first.', code: 'DB_NOT_SET_UP' },
          { status: 500, headers: corsHeaders }
        );
      }

      return NextResponse.json(
        { error: 'Failed to store account information: ' + updateError.message, code: 'ACCOUNT_STORAGE_FAILED' },
        { status: 500, headers: corsHeaders }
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
            action: 'enable_connect',
            code: 'STRIPE_CONNECT_NOT_ENABLED',
          },
          { status: 400, headers: corsHeaders }
        );
      }

      if (error.message?.includes('platform-profile') || error.message?.includes('managing losses')) {
        return NextResponse.json(
          {
            error: 'Platform profile setup required',
            details: 'You need to complete your Stripe Connect platform profile setup. Please visit https://dashboard.stripe.com/settings/connect/platform-profile to complete the setup.',
            action: 'setup_platform_profile',
            url: 'https://dashboard.stripe.com/settings/connect/platform-profile',
            code: 'PLATFORM_PROFILE_SETUP_REQUIRED',
          },
          { status: 400, headers: corsHeaders }
        );
      }

      return NextResponse.json(
        { error: `Stripe error: ${error.message}`, code: 'STRIPE_INVALID_REQUEST' },
        { status: 400, headers: corsHeaders }
      );
    }

    if (error.message?.includes('relation') && error.message?.includes('does not exist')) {
      return NextResponse.json(
        { error: 'Database tables not set up. Please run the database setup script first.', code: 'DB_NOT_SET_UP' },
        { status: 500, headers: corsHeaders }
      );
    }

    return NextResponse.json(
      { error: `Internal server error: ${error.message || 'Unknown error'}`, code: 'INTERNAL_ERROR' },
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
