import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { stripe } from '@/src/lib/stripe';
import { reconcileStuckStripeTransfers } from '@/src/lib/payouts/stripe-connect-transfer';

function getSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase env not configured');
  return createClient(url, key);
}

const STUCK_THRESHOLD_MS = 60 * 60 * 1000; // 1 hour

/**
 * Daily reconciliation for the Stripe Connect payout rail: finds
 * payout_requests stuck in 'processing' with a Stripe transfer id recorded
 * (real Stripe transfer ids always start with "tr_" -- Fincra's own
 * transfer id never does, so this can't accidentally touch a Fincra row)
 * and compares each against Stripe directly via reconcileStuckStripeTransfers.
 *
 * Rows stuck in 'processing' with NO transfer id at all (the server died
 * before or during the Stripe call, on either rail) can't be resolved
 * against Stripe and are only counted here for admin visibility -- the
 * admin payouts list shows payout_rail per row for manual follow-up.
 *
 * Usage: GET /api/cron/reconcile-stripe-payouts with header
 * Authorization: Bearer {CRON_SECRET} (Vercel Cron sends this automatically).
 * Unlike some of the older /api/cron/* routes, this one does NOT accept the
 * secret as a query string or in a custom header -- it triggers reversals
 * and wallet credits, and a query string can end up in request logs or a
 * Referer header, which a bearer header does not.
 */
export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;

    const isAuthorized = Boolean(cronSecret) && authHeader === `Bearer ${cronSecret}`;

    if (!isAuthorized) {
      console.error('[cron] reconcile-stripe-payouts: unauthorized access attempt');
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    if (!stripe) {
      return NextResponse.json({ error: 'Stripe is not configured' }, { status: 500 });
    }

    const supabase = getSupabase();
    const threshold = new Date(Date.now() - STUCK_THRESHOLD_MS).toISOString();

    const { data: stuckRows, error: stuckError } = await supabase
      .from('payout_requests')
      .select('id, stripe_transfer_id, creator_id, amount, currency')
      .eq('status', 'processing')
      .like('stripe_transfer_id', 'tr_%')
      .lt('updated_at', threshold);

    if (stuckError) {
      console.error('[cron] reconcile-stripe-payouts: query failed:', stuckError);
      return NextResponse.json({ error: 'Query failed' }, { status: 500 });
    }

    const rows = (stuckRows ?? []) as {
      id: string;
      stripe_transfer_id: string;
      creator_id: string;
      amount: number;
      currency: string | null;
    }[];

    const summary = await reconcileStuckStripeTransfers(supabase, stripe, rows);

    const { count: noTransferIdCount } = await supabase
      .from('payout_requests')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'processing')
      .is('stripe_transfer_id', null)
      .lt('updated_at', threshold);

    console.log('[cron] reconcile-stripe-payouts:', summary);

    return NextResponse.json({
      success: true,
      ...summary,
      stuck_without_transfer_id: noTransferIdCount ?? 0,
    });
  } catch (error) {
    console.error('[cron] reconcile-stripe-payouts error:', error);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
