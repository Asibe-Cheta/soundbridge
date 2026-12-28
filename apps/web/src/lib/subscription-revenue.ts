/**
 * Records subscription payments (Premium, Unlimited) in subscription_revenue
 * for the admin Income Statement. All of a subscription payment is
 * SoundBridge's own revenue, so there is no creator split.
 *
 * These helpers only ever add a row. They never throw and never change any
 * subscription status, so a failure here cannot affect the webhook that
 * calls them. Retries are safe: the table is unique on the Stripe invoice id
 * and on the RevenueCat transaction id, and a duplicate insert is ignored.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type SubscriptionRevenueInsert = {
  source: 'stripe_web' | 'revenuecat_mobile';
  gross_amount: number;
  currency: string;
  user_id: string | null;
  subscription_tier: string | null;
  stripe_subscription_id: string | null;
  stripe_invoice_id: string | null;
  revenuecat_transaction_id: string | null;
  created_at: string;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** RevenueCat events that are an actual payment. */
const REVENUECAT_PAYMENT_EVENTS = new Set(['INITIAL_PURCHASE', 'RENEWAL']);

/** Currencies with no minor unit (an amount of 500 JPY is stored as 500). */
const ZERO_DECIMAL_CURRENCIES = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);

function idOf(value: unknown): string | null {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') {
    return (value as { id: string }).id;
  }
  return null;
}

function epochSecondsToIso(value: unknown): string | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}

type StripeInvoiceLike = {
  id?: string | null;
  amount_paid?: number | null;
  currency?: string | null;
  created?: number | null;
  subscription?: unknown;
  subscription_details?: { metadata?: Record<string, string> | null } | null;
  parent?: {
    subscription_details?: { subscription?: unknown; metadata?: Record<string, string> | null } | null;
  } | null;
  status_transitions?: { paid_at?: number | null } | null;
};

/**
 * The subscription id of a Stripe invoice. Older API versions put it on
 * invoice.subscription, newer ones (2025-03-31.basil and later) on
 * invoice.parent.subscription_details.subscription.
 */
export function stripeInvoiceSubscriptionId(invoice: StripeInvoiceLike): string | null {
  return idOf(invoice.subscription) ?? idOf(invoice.parent?.subscription_details?.subscription);
}

function stripeInvoiceMetadata(invoice: StripeInvoiceLike): Record<string, string> {
  return {
    ...(invoice.subscription_details?.metadata ?? {}),
    ...(invoice.parent?.subscription_details?.metadata ?? {}),
  };
}

/**
 * The row to record for a paid Stripe subscription invoice, or null when the
 * invoice is not a paid subscription invoice (one-off invoice, free trial, 0 paid).
 */
export function stripeInvoiceRevenueRow(
  invoice: StripeInvoiceLike,
  resolved: { userId: string | null; tier: string | null },
): SubscriptionRevenueInsert | null {
  const subscriptionId = stripeInvoiceSubscriptionId(invoice);
  const amount = Number(invoice.amount_paid);
  if (!invoice.id || !subscriptionId || !Number.isInteger(amount) || amount <= 0 || !invoice.currency) {
    return null;
  }
  return {
    source: 'stripe_web',
    gross_amount: amount,
    currency: invoice.currency.toUpperCase(),
    user_id: resolved.userId && UUID_RE.test(resolved.userId) ? resolved.userId : null,
    subscription_tier: resolved.tier ? resolved.tier.toLowerCase() : null,
    stripe_subscription_id: subscriptionId,
    stripe_invoice_id: invoice.id,
    revenuecat_transaction_id: null,
    created_at:
      epochSecondsToIso(invoice.status_transitions?.paid_at) ??
      epochSecondsToIso(invoice.created) ??
      new Date().toISOString(),
  };
}

type RevenueCatEventLike = {
  type?: unknown;
  environment?: unknown;
  transaction_id?: unknown;
  app_user_id?: unknown;
  original_app_user_id?: unknown;
  price_in_purchased_currency?: unknown;
  currency?: unknown;
  purchased_at_ms?: unknown;
};

/**
 * The row to record for a RevenueCat event, or null when the event is not a
 * real paid purchase or renewal (other event types, sandbox, free trial, no
 * transaction id).
 */
export function revenueCatRevenueRow(
  event: RevenueCatEventLike,
  tier: string | null,
): SubscriptionRevenueInsert | null {
  const type = String(event.type ?? '').toUpperCase();
  if (!REVENUECAT_PAYMENT_EVENTS.has(type)) return null;
  if (String(event.environment ?? '').toUpperCase() === 'SANDBOX') return null;

  const transactionId = typeof event.transaction_id === 'string' ? event.transaction_id : null;
  const currency = typeof event.currency === 'string' ? event.currency.toUpperCase() : null;
  const price = Number(event.price_in_purchased_currency);
  if (!transactionId || !currency || !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(price) || price <= 0) {
    return null;
  }
  const minor = ZERO_DECIMAL_CURRENCIES.has(currency) ? Math.round(price) : Math.round(price * 100);
  if (minor <= 0) return null;

  const appUserId = String(event.app_user_id ?? event.original_app_user_id ?? '');
  const purchasedMs = Number(event.purchased_at_ms);

  return {
    source: 'revenuecat_mobile',
    gross_amount: minor,
    currency,
    user_id: UUID_RE.test(appUserId) ? appUserId : null,
    subscription_tier: tier,
    stripe_subscription_id: null,
    stripe_invoice_id: null,
    revenuecat_transaction_id: transactionId,
    created_at:
      Number.isFinite(purchasedMs) && purchasedMs > 0 ? new Date(purchasedMs).toISOString() : new Date().toISOString(),
  };
}

/** Insert a row; a duplicate (same invoice or transaction) is not an error. */
export async function insertSubscriptionRevenue(
  supabase: SupabaseClient,
  row: SubscriptionRevenueInsert,
): Promise<'recorded' | 'duplicate' | 'failed'> {
  const { error } = await supabase.from('subscription_revenue').insert(row);
  if (!error) return 'recorded';
  if ((error as { code?: string }).code === '23505') return 'duplicate';
  console.error('[subscription-revenue] insert failed:', row.source, error.message);
  return 'failed';
}

/** Called from the Stripe webhook on invoice.payment_succeeded. Never throws. */
export async function recordStripeSubscriptionRevenue(
  supabase: SupabaseClient,
  invoice: StripeInvoiceLike,
): Promise<void> {
  try {
    const subscriptionId = stripeInvoiceSubscriptionId(invoice);
    if (!subscriptionId || !(Number(invoice.amount_paid) > 0)) return;

    const metadata = stripeInvoiceMetadata(invoice);
    let userId: string | null = null;
    const { data: sub } = await supabase
      .from('user_subscriptions')
      .select('user_id')
      .eq('stripe_subscription_id', subscriptionId)
      .maybeSingle();
    userId = (sub?.user_id as string | undefined) ?? metadata.user_id ?? metadata.userId ?? null;

    let tier: string | null = metadata.plan ?? metadata.tier ?? null;
    if (!tier && userId && UUID_RE.test(userId)) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('subscription_tier')
        .eq('id', userId)
        .maybeSingle();
      tier = (profile?.subscription_tier as string | undefined) ?? null;
    }

    const row = stripeInvoiceRevenueRow(invoice, { userId, tier });
    if (row) await insertSubscriptionRevenue(supabase, row);
  } catch (error) {
    console.error('[subscription-revenue] stripe record failed:', error);
  }
}

/** Called from the RevenueCat webhook. Never throws. */
export async function recordRevenueCatSubscriptionRevenue(
  supabase: SupabaseClient,
  event: RevenueCatEventLike,
  tier: string | null,
): Promise<void> {
  try {
    const row = revenueCatRevenueRow(event, tier);
    if (row) await insertSubscriptionRevenue(supabase, row);
  } catch (error) {
    console.error('[subscription-revenue] revenuecat record failed:', error);
  }
}
