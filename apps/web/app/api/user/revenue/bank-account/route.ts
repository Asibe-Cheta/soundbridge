import { NextRequest, NextResponse } from 'next/server';
import { syncFincraWalletWithdrawalMethodsFromCreatorBank } from '@/src/lib/payouts/sync-fincra-withdrawal-method-from-creator-bank';
import { encryptSecret, decryptIfEncrypted } from '@/src/lib/encryption';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';

export async function GET(request: NextRequest) {
  try {
    // getSupabaseRouteClient accepts either a session cookie (web) or an
    // Authorization: Bearer <token> header (mobile) — createRouteHandlerClient
    // only supported cookies, which is why mobile has its own direct-to-Supabase
    // write/read path instead of calling this route (see
    // WEB_TEAM_BANK_ACCOUNT_ENCRYPTION_MOBILE_RESPONSE.MD).
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }
    
    // Get bank account information - use RPC function to avoid PostgREST issues
    const { data, error } = await supabase
      .rpc('get_user_bank_account', { user_uuid: user.id });

    if (error) {
      console.error('Error fetching bank account:', error);
      // Fallback to direct query if RPC fails
      const { data: fallbackData, error: fallbackError } = await supabase
        .from('creator_bank_accounts')
        .select('*')
        .eq('user_id', user.id)
        .limit(1);

      if (fallbackError) {
        console.error('Fallback query also failed:', fallbackError);
        return NextResponse.json(
          { error: 'Failed to fetch bank account information' },
          { status: 500 }
        );
      }

      // Handle empty result (no bank account found)
      if (!fallbackData || fallbackData.length === 0) {
        return NextResponse.json({
          has_account: false,
          is_verified: false,
          verification_status: 'pending'
        });
      }

      // Don't return sensitive information like account numbers
      const bankAccount = fallbackData[0];
      const { account_number_encrypted, routing_number_encrypted, account_last4, ...safeData } = bankAccount;
      const last4 = account_last4 || (account_number_encrypted ? decryptIfEncrypted(account_number_encrypted).slice(-4) : null);
      return NextResponse.json({
        ...safeData,
        has_account: true,
        // Only show last 4 digits of account number
        account_number_masked: last4 ? `****${last4}` : null
      });
    }

    // Handle RPC result
    if (!data || data.length === 0) {
      return NextResponse.json({
        has_account: false,
        is_verified: false,
        verification_status: 'pending'
      });
    }

    // Don't return sensitive information like account numbers
    const bankAccount = data[0];
    const { account_number_encrypted, routing_number_encrypted, account_last4, ...safeData } = bankAccount;
    const last4 = account_last4 || (account_number_encrypted ? decryptIfEncrypted(account_number_encrypted).slice(-4) : null);
    return NextResponse.json({
      ...safeData,
      has_account: true,
      // Only show last 4 digits of account number
      account_number_masked: last4 ? `****${last4}` : null
    });
    
  } catch (error) {
    console.error('Error in bank account GET:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }
    
    // Parse request body
    const body: any = await request.json();
    const bd = body.bank_details || {};

    // Defensive extraction: try top level then bank_details (WEB_TEAM_BANK_ACCOUNTS_NULL_FIELDS_FIX.md)
    const bankData: any = {
      account_holder_name: body.account_holder_name ?? bd.account_holder_name ?? null,
      bank_name: body.bank_name ?? bd.bank_name ?? null,
      account_number: body.account_number ?? bd.account_number ?? bd.iban ?? null,
      account_type: body.account_type ?? bd.account_type ?? 'checking',
      bank_code: body.bank_code ?? bd.bank_code ?? null,
      swift_code: body.swift_code ?? bd.swift_code ?? null,
      routing_number: body.routing_number ?? bd.routing_number ?? null,
      sort_code: body.sort_code ?? bd.sort_code ?? null,
      branch_code: body.branch_code ?? bd.branch_code ?? null,
      bsb_code: body.bsb_code ?? bd.bsb_code ?? null,
      iban: body.iban ?? bd.iban ?? null,
      country: body.country ?? bd.country ?? 'US',
      currency: body.currency ?? bd.currency ?? 'USD'
    };

    if (!bankData.account_holder_name || !String(bankData.account_holder_name).trim()) {
      return NextResponse.json(
        { error: 'Account holder name is required' },
        { status: 400 }
      );
    }
    if (!bankData.bank_name || !String(bankData.bank_name).trim()) {
      return NextResponse.json(
        { error: 'Bank name is required' },
        { status: 400 }
      );
    }
    if (!bankData.account_number || !String(bankData.account_number).trim()) {
      return NextResponse.json(
        { error: 'Account number (or IBAN) is required' },
        { status: 400 }
      );
    }

    // Country-specific validation
    const country = bankData.country || 'US';
    const currency = bankData.currency || 'USD';

    // For African countries and other non-US countries, validate based on country
    if (country === 'NG') {
      // Nigeria: bank_code (3 digits) instead of routing_number
      if (!bankData.bank_code || !/^\d{3}$/.test(bankData.bank_code)) {
        return NextResponse.json(
          { error: 'Nigerian bank code must be 3 digits' },
          { status: 400 }
        );
      }
      if (!/^\d{10}$/.test(bankData.account_number)) {
        return NextResponse.json(
          { error: 'Nigerian account number must be 10 digits' },
          { status: 400 }
        );
      }
    } else if (country === 'GH') {
      // Ghana: swift_code instead of routing_number
      if (!bankData.swift_code || !/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}$/.test(bankData.swift_code)) {
        return NextResponse.json(
          { error: 'Ghanaian SWIFT/BIC code must be 8 characters (e.g., GTBIGHAC)' },
          { status: 400 }
        );
      }
      if (!/^\d{10,15}$/.test(bankData.account_number)) {
        return NextResponse.json(
          { error: 'Ghanaian account number must be 10-15 digits' },
          { status: 400 }
        );
      }
    } else if (country === 'KE') {
      // Kenya: swift_code instead of routing_number
      if (!bankData.swift_code || !/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}$/.test(bankData.swift_code)) {
        return NextResponse.json(
          { error: 'Kenyan SWIFT/BIC code must be 8 characters (e.g., KCBKENX)' },
          { status: 400 }
        );
      }
      if (!/^\d{10,15}$/.test(bankData.account_number)) {
        return NextResponse.json(
          { error: 'Kenyan account number must be 10-15 digits' },
          { status: 400 }
        );
      }
    } else if (country === 'ZA') {
      // South Africa: branch_code (6 digits) instead of routing_number
      if (!bankData.branch_code || !/^\d{6}$/.test(bankData.branch_code)) {
        return NextResponse.json(
          { error: 'South African branch code must be 6 digits' },
          { status: 400 }
        );
      }
      if (!/^\d{9,12}$/.test(bankData.account_number)) {
        return NextResponse.json(
          { error: 'South African account number must be 9-12 digits' },
          { status: 400 }
        );
      }
    } else {
      // Default: US-style routing number (9 digits)
      // Check if routing_number exists (for backward compatibility)
      if (bankData.routing_number) {
        if (!/^\d{9}$/.test(bankData.routing_number)) {
          return NextResponse.json(
            { error: 'Routing number must be 9 digits' },
            { status: 400 }
          );
        }
      }
      
      // Validate account number (should be at least 4 digits)
      if (!/^\d{4,}$/.test(bankData.account_number)) {
        return NextResponse.json(
          { error: 'Account number must be at least 4 digits' },
          { status: 400 }
        );
      }
    }

    // Prepare routing/bank identifier based on country
    // Store country-specific identifier in routing_number_encrypted field
    // (This field is used generically for routing_number, bank_code, swift_code, branch_code, etc.)
    let routingIdentifier = '';
    if (country === 'NG' && bankData.bank_code) {
      routingIdentifier = bankData.bank_code;
    } else if ((country === 'GH' || country === 'KE') && bankData.swift_code) {
      routingIdentifier = bankData.swift_code;
    } else if (country === 'ZA' && bankData.branch_code) {
      routingIdentifier = bankData.branch_code;
    } else if (bankData.routing_number) {
      routingIdentifier = bankData.routing_number;
    } else if (bankData.sort_code) {
      routingIdentifier = bankData.sort_code;
    } else if (bankData.bsb_code) {
      routingIdentifier = bankData.bsb_code;
    } else if (bankData.iban) {
      routingIdentifier = bankData.iban;
    }
    
    // Fincra-rail currencies (NGN/GHS/KES) auto-verify — enforced by the
    // apply_fincra_rail_auto_verification DB trigger, not here, so every client
    // (web, mobile, future) gets the same behavior with nothing to replicate.
    // Service role, not the user's own session client: this upsert resets
    // is_verified/verification_status/verification_attempts/account_last4 on
    // every save (any bank-detail change must force re-verification), and
    // those four columns are intentionally NOT grantable to `authenticated`
    // as of 20261125100000_emergency_lock_money_tables.sql -- a user's own
    // client can no longer set is_verified directly, by design. Writing them
    // with the user-session client (as this route did before) now fails
    // outright with "permission denied for table creator_bank_accounts",
    // since Postgres rejects the whole statement when any referenced column
    // lacks the privilege, not just those columns. user_id is still the
    // server-derived, already-authenticated user.id -- never client-supplied.
    const rawAccountNumber = String(bankData.account_number);
    const rawRoutingIdentifier = routingIdentifier || bankData.routing_number || '';
    const { data, error } = await createServiceClient()
      .from('creator_bank_accounts')
      .upsert({
        user_id: user.id,
        account_holder_name: bankData.account_holder_name,
        bank_name: bankData.bank_name,
        account_number_encrypted: encryptSecret(rawAccountNumber),
        routing_number_encrypted: rawRoutingIdentifier ? encryptSecret(rawRoutingIdentifier) : '',
        account_last4: rawAccountNumber.slice(-4),
        account_type: bankData.account_type || 'checking',
        currency: currency,
        verification_status: 'pending',
        is_verified: false,
        verification_attempts: 0
      });

    if (error) {
      console.error('Error saving bank account:', error);
      return NextResponse.json(
        { error: error.message || 'Failed to save bank account information' },
        { status: 500 }
      );
    }

    await syncFincraWalletWithdrawalMethodsFromCreatorBank(supabase, user.id);

    return NextResponse.json({ 
      success: true, 
      message: 'Bank account information saved successfully. Verification pending.' 
    });
    
  } catch (error) {
    console.error('Error in bank account POST:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
