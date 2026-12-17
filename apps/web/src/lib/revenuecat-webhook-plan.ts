/**
 * Pure mapping from a RevenueCat webhook event to what we do with the profile.
 * Kept separate from the route so it can be unit-tested without Supabase.
 */
export type PaidTier = 'premium' | 'unlimited';

export type RevenueCatWebhookAction =
  | { kind: 'activate'; tier: PaidTier }
  /** Auto-renew turned off: keep the tier until EXPIRATION arrives. */
  | { kind: 'cancel' }
  | { kind: 'expire' }
  | { kind: 'ignore'; reason: string };

const ACTIVATING_EVENTS = new Set([
  'INITIAL_PURCHASE',
  'RENEWAL',
  'PRODUCT_CHANGE',
  'UNCANCELLATION',
  'SUBSCRIPTION_EXTENDED',
  'TEMPORARY_ENTITLEMENT_GRANT',
]);

/** Map a RevenueCat product id (e.g. "premium_monthly", "soundbridge_unlimited_annual") to a tier. */
export function productIdToPaidTier(productId: string | null | undefined): PaidTier | null {
  if (!productId) return null;
  const id = productId.toLowerCase();
  if (id.includes('unlimited')) return 'unlimited';
  if (id.includes('premium')) return 'premium';
  return null;
}

/** Billing period from a RevenueCat product id (same rules as the legacy parser), or null. */
export function productIdToPeriod(productId: string | null | undefined): 'monthly' | 'annual' | null {
  if (!productId) return null;
  const id = productId.toLowerCase();
  if (id.includes('monthly') || id.includes('month')) return 'monthly';
  if (id.includes('annual') || id.includes('year')) return 'annual';
  return null;
}

export function planRevenueCatWebhookAction(event: {
  type?: string | null;
  product_id?: string | null;
  new_product_id?: string | null;
}): RevenueCatWebhookAction {
  const type = String(event.type ?? '').toUpperCase();

  if (type === 'CANCELLATION') return { kind: 'cancel' };
  if (type === 'EXPIRATION') return { kind: 'expire' };

  if (ACTIVATING_EVENTS.has(type)) {
    // On PRODUCT_CHANGE, product_id is the OLD product; the new one is new_product_id.
    const productId =
      type === 'PRODUCT_CHANGE'
        ? event.new_product_id ?? event.product_id
        : event.product_id ?? event.new_product_id;
    const tier = productIdToPaidTier(productId);
    if (tier) return { kind: 'activate', tier };
    if (type === 'TEMPORARY_ENTITLEMENT_GRANT') return { kind: 'activate', tier: 'premium' };
    // Previously an unmapped product on a purchase event wrote tier=free.
    return { kind: 'ignore', reason: `unmapped product on ${type}: ${productId ?? 'none'}` };
  }

  return { kind: 'ignore', reason: `unhandled event type ${type || 'none'}` };
}

/** RevenueCat sends epoch milliseconds; return ISO or null. */
export function msToIso(ms: unknown): string | null {
  const n = typeof ms === 'string' ? Number(ms) : (ms as number);
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  return new Date(n).toISOString();
}
