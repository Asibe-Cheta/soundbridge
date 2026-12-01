import { NextResponse } from 'next/server';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
};

/**
 * Retired 2026-12-02: confirmed no caller in web or mobile. This route
 * duplicated the admin-approved payout_requests flow with its own
 * un-re-verified balance/bank-detail trust model (the exact class of gap
 * PAYOUTS_PAUSED exists to block) and wrote to a separate `payouts` table
 * never read by the admin approval screen. Fixed response regardless of
 * any pause-flag state, so it can never be reopened by flipping a flag --
 * use POST /api/payouts/request (which creates a payout_requests row for
 * admin approval) instead.
 */
export async function OPTIONS() {
  return NextResponse.json({}, { headers: corsHeaders });
}

export async function POST() {
  return NextResponse.json(
    { error: 'This endpoint has been retired. Use POST /api/payouts/request instead.' },
    { status: 410, headers: corsHeaders },
  );
}
