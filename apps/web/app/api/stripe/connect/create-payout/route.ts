import { NextResponse } from 'next/server';

/**
 * Retired 2026-12-02: confirmed no caller in web or mobile. This route
 * duplicated Stripe transfer logic outside the admin-approved
 * payout_requests flow, reading from creator_revenue (a ledger that lags
 * user_wallets) without the admin screen's fraud check, MFA freshness
 * check, or per-rail pause switch. Fixed response regardless of any
 * pause-flag state, so it can never be reopened by flipping a flag -- the
 * real Stripe Connect transfer path lives in POST /api/admin/payouts.
 */
export async function POST() {
  return NextResponse.json(
    { error: 'This endpoint has been retired. Stripe Connect payouts are initiated via the admin payout_requests flow.' },
    { status: 410 },
  );
}
