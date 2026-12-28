/**
 * Database reads for the Income Statement and Balance Sheet. Read-only.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import {
  buildBalanceSheet,
  buildIncomeStatement,
  type BalanceSheet,
  type IncomeStatement,
  type MarketplaceRevenueRow,
  type OperatingExpenseRow,
  type SubscriptionRevenueRow,
} from '@/src/lib/financial-statements';

const PAGE = 1000;

/** Read every row of a query, 1000 at a time (PostgREST caps a single response). */
export async function fetchAllRows<T>(
  query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** A date range as YYYY-MM-DD days (UTC), for the incurred_on date column. */
export function dayRange(from: Date, to: Date): { fromDay: string; toDay: string } {
  return { fromDay: from.toISOString().slice(0, 10), toDay: to.toISOString().slice(0, 10) };
}

export async function loadIncomeStatement(
  supabase: SupabaseClient,
  range: { from: Date; to: Date },
): Promise<IncomeStatement> {
  const fromIso = range.from.toISOString();
  const toIso = range.to.toISOString();
  const { fromDay, toDay } = dayRange(range.from, range.to);

  const [marketplace, subscriptions, expenses] = await Promise.all([
    fetchAllRows<MarketplaceRevenueRow>((a, b) =>
      supabase
        .from('platform_revenue')
        .select('gross_amount, platform_fee_amount, creator_payout_amount, processing_fee_amount, currency')
        .gte('created_at', fromIso)
        .lte('created_at', toIso)
        .order('id')
        .range(a, b),
    ),
    fetchAllRows<SubscriptionRevenueRow>((a, b) =>
      supabase
        .from('subscription_revenue')
        .select('gross_amount, processing_fee_amount, currency')
        .gte('created_at', fromIso)
        .lte('created_at', toIso)
        .order('id')
        .range(a, b),
    ),
    fetchAllRows<OperatingExpenseRow>((a, b) =>
      supabase
        .from('operating_expenses')
        .select('category, amount, currency')
        .gte('incurred_on', fromDay)
        .lte('incurred_on', toDay)
        .order('id')
        .range(a, b),
    ),
  ]);

  return buildIncomeStatement({ marketplace, subscriptions, expenses, periodFrom: range.from });
}

export async function loadBalanceSheet(
  supabase: SupabaseClient,
  stripe: Stripe | null,
  now = new Date(),
): Promise<BalanceSheet> {
  let stripeBalance: { available: Array<{ amount: number; currency: string }>; pending: Array<{ amount: number; currency: string }> } | null = null;
  let stripeError: string | null = null;
  if (!stripe) {
    stripeError = 'Stripe is not configured on this server.';
  } else {
    try {
      const b = await stripe.balance.retrieve();
      stripeBalance = { available: b.available, pending: b.pending };
    } catch (e) {
      stripeError = 'Could not read the Stripe balance right now.';
      console.error('[financial-statements] stripe balance:', e instanceof Error ? e.message : e);
    }
  }

  const [fincraRes, wallets, internalProfiles, creatorShares, completedPayouts, directPayouts] = await Promise.all([
    supabase.from('fincra_funded_balance').select('amount, currency, updated_at').eq('id', 1).maybeSingle(),
    fetchAllRows<{ balance: unknown; currency: string | null; user_id: string }>((a, b) =>
      supabase.from('user_wallets').select('balance, currency, user_id').order('id').range(a, b),
    ),
    fetchAllRows<{ id: string }>((a, b) =>
      supabase.from('profiles').select('id').eq('is_internal_team', true).order('id').range(a, b),
    ),
    fetchAllRows<{ creator_payout_amount: number; currency: string | null }>((a, b) =>
      supabase.from('platform_revenue').select('creator_payout_amount, currency').order('id').range(a, b),
    ),
    fetchAllRows<{ amount: unknown; currency: string | null }>((a, b) =>
      supabase.from('payout_requests').select('amount, currency').eq('status', 'completed').order('id').range(a, b),
    ),
    fetchAllRows<{ amount: unknown; currency: string | null }>((a, b) =>
      supabase.from('fincra_direct_payouts_log').select('amount, currency').order('id').range(a, b),
    ),
  ]);
  if (fincraRes.error) throw new Error(fincraRes.error.message);

  const internal = new Set(internalProfiles.map((p) => p.id));

  return buildBalanceSheet({
    asOf: now,
    stripeBalance,
    stripeError,
    fincra: fincraRes.data ?? null,
    wallets: wallets.map((w) => ({ balance: w.balance, currency: w.currency, internal: internal.has(w.user_id) })),
    creatorShares,
    completedPayouts: [...completedPayouts, ...directPayouts],
  });
}
