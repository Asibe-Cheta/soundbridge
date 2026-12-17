/**
 * Pure rules for the daily subscription-management cron.
 *
 * Expiry: a paid tier whose end date (subscription_period_end, falling back to
 * subscription_renewal_date) has passed is downgraded to free, whatever its
 * status says. Rows are left to their own owners when:
 *  - early_adopter = true          -> early-adopter-premium-expiry cron (keeps its
 *                                     conversion tracking and pushes)
 *  - a Stripe subscription id or
 *    RevenueCat customer id exists -> the signed webhooks are authoritative for
 *                                     real payers; their renewal dates move on
 *                                     every renewal event
 *  - no end date at all            -> never "expires" here (data remediation
 *                                     handles rows like that)
 */
export type GrantExpiryRow = {
  subscription_tier?: string | null;
  subscription_period_end?: string | null;
  subscription_renewal_date?: string | null;
  early_adopter?: boolean | null;
  stripe_subscription_id?: string | null;
  revenuecat_customer_id?: string | null;
};

const PAID = new Set(['premium', 'unlimited', 'pro', 'enterprise']);

export function grantEndDate(row: GrantExpiryRow): Date | null {
  const raw = row.subscription_period_end ?? row.subscription_renewal_date;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isFinite(d.getTime()) ? d : null;
}

export function isExpiredGrantToDowngrade(row: GrantExpiryRow, now: Date): boolean {
  if (!PAID.has(String(row.subscription_tier ?? 'free').toLowerCase())) return false;
  if (row.early_adopter === true) return false;
  if (row.stripe_subscription_id || row.revenuecat_customer_id) return false;
  const end = grantEndDate(row);
  if (!end) return false;
  return end.getTime() <= now.getTime();
}

/**
 * Monthly upload counter reset, keyed on upload_period_start. It must NOT move
 * subscription_renewal_date: the old version pushed it forward a month for
 * every active Premium row, so expiry never saw any of them.
 */
export function needsUploadCounterReset(uploadPeriodStart: string | null | undefined, now: Date): boolean {
  if (!uploadPeriodStart) return true;
  const start = new Date(uploadPeriodStart);
  if (!Number.isFinite(start.getTime())) return true;
  const next = new Date(start);
  next.setMonth(next.getMonth() + 1);
  return next.getTime() <= now.getTime();
}
