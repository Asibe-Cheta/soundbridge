/**
 * Looks up the real Stripe processing fee for recent payments and stores it in
 * processing_fee_amount (platform_revenue and subscription_revenue). Run by
 * /api/cron/record-processing-fees.
 *
 * Read-only towards Stripe: it only retrieves payment intents and invoice
 * payments, and only writes the new processing_fee_amount column. It does not
 * touch any payment, refund, transfer or payout.
 *
 * Why a separate job and not inside the payment routes: Stripe often attaches
 * the balance transaction (where the fee lives) a little after the payment
 * succeeds, and the payment routes must not change. A row whose fee is not
 * ready yet is simply tried again on the next run.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { PROCESSING_FEE_TRACKING_START } from '@/src/lib/financial-statements';

/** How far back each run looks. Older rows that never got a fee are left alone. */
export const FEE_LOOKBACK_DAYS = 14;
export const FEE_BATCH_SIZE = 40;

type BalanceTransactionLike = { fee: number; currency: string; exchange_rate: number | null };

/**
 * The two read-only Stripe calls this job makes. The real Stripe client fits
 * this shape; tests pass a small fake.
 */
export type StripeFeeReader = {
  paymentIntents: {
    retrieve(
      id: string,
      params: { expand: string[] },
    ): Promise<{
      status: string;
      latest_charge: string | { balance_transaction: string | BalanceTransactionLike | null } | null;
    }>;
  };
  invoicePayments: {
    list(params: { invoice: string; limit: number }): Promise<{
      data: Array<{ status: string; payment: { type: string; payment_intent?: string | { id: string } } }>;
    }>;
  };
};

/**
 * The fee in minor units of the row's own currency. When Stripe settled the
 * payment in another currency (for example a USD tip paid into a GBP balance),
 * the fee is converted back with Stripe's own exchange rate for that payment.
 */
export function feeInRowCurrency(bt: BalanceTransactionLike, rowCurrency: string): number | null {
  if (!Number.isFinite(bt.fee) || bt.fee < 0) return null;
  if (bt.currency.toUpperCase() === rowCurrency.toUpperCase()) return Math.round(bt.fee);
  if (!bt.exchange_rate || !(bt.exchange_rate > 0)) return null;
  return Math.round(bt.fee / bt.exchange_rate);
}

/** Earliest created_at a run looks at: not before tracking started, not older than the lookback. */
export function feeLookupFrom(now: Date): string {
  const lookback = new Date(now.getTime() - FEE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const start = new Date(PROCESSING_FEE_TRACKING_START);
  return (lookback > start ? lookback : start).toISOString();
}

/** Balance transaction of a succeeded payment intent, or null if not ready yet. */
async function paymentIntentBalanceTransaction(
  stripe: StripeFeeReader,
  paymentIntentId: string,
): Promise<BalanceTransactionLike | null> {
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ['latest_charge.balance_transaction'],
  });
  if (pi.status !== 'succeeded') return null;
  const charge = pi.latest_charge;
  if (!charge || typeof charge === 'string') return null;
  const bt = charge.balance_transaction;
  if (!bt || typeof bt === 'string') return null;
  return { fee: bt.fee, currency: bt.currency, exchange_rate: bt.exchange_rate };
}

/** The payment intent that paid a Stripe invoice, if it was paid by card or bank. */
async function invoicePaymentIntentId(stripe: StripeFeeReader, invoiceId: string): Promise<string | null> {
  const payments = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 10 });
  for (const p of payments.data) {
    if (p.status !== 'paid' || p.payment.type !== 'payment_intent') continue;
    const id = typeof p.payment.payment_intent === 'string' ? p.payment.payment_intent : p.payment.payment_intent?.id;
    if (id) return id;
  }
  return null;
}

export type FeeRunResult = { checked: number; recorded: number; not_ready: number; failed: number };

export async function recordProcessingFees(
  supabase: SupabaseClient,
  stripe: StripeFeeReader,
  now = new Date(),
): Promise<FeeRunResult> {
  const result: FeeRunResult = { checked: 0, recorded: 0, not_ready: 0, failed: 0 };
  const from = feeLookupFrom(now);

  const { data: marketplace, error: mErr } = await supabase
    .from('platform_revenue')
    .select('id, stripe_payment_intent_id, currency')
    .is('processing_fee_amount', null)
    .like('stripe_payment_intent_id', 'pi_%')
    .gte('created_at', from)
    .order('created_at', { ascending: true })
    .limit(FEE_BATCH_SIZE);
  if (mErr) throw new Error(`platform_revenue query failed: ${mErr.message}`);

  const { data: subscriptions, error: sErr } = await supabase
    .from('subscription_revenue')
    .select('id, stripe_invoice_id, currency')
    .eq('source', 'stripe_web')
    .is('processing_fee_amount', null)
    .not('stripe_invoice_id', 'is', null)
    .gte('created_at', from)
    .order('created_at', { ascending: true })
    .limit(FEE_BATCH_SIZE);
  if (sErr) throw new Error(`subscription_revenue query failed: ${sErr.message}`);

  const save = async (table: string, id: string, fee: number) => {
    const { error } = await supabase
      .from(table)
      .update({ processing_fee_amount: fee })
      .eq('id', id)
      .is('processing_fee_amount', null);
    if (error) throw new Error(error.message);
  };

  const handle = async (table: string, id: string, currency: string, piId: () => Promise<string | null>) => {
    result.checked += 1;
    try {
      const pi = await piId();
      const bt = pi ? await paymentIntentBalanceTransaction(stripe, pi) : null;
      const fee = bt ? feeInRowCurrency(bt, currency) : null;
      if (fee == null) {
        result.not_ready += 1;
        return;
      }
      await save(table, id, fee);
      result.recorded += 1;
    } catch (error) {
      result.failed += 1;
      console.error('[processing-fees]', table, id, error instanceof Error ? error.message : error);
    }
  };

  for (const row of marketplace ?? []) {
    await handle('platform_revenue', row.id, row.currency, async () => row.stripe_payment_intent_id);
  }
  for (const row of subscriptions ?? []) {
    await handle('subscription_revenue', row.id, row.currency, () => invoicePaymentIntentId(stripe, row.stripe_invoice_id));
  }
  return result;
}
