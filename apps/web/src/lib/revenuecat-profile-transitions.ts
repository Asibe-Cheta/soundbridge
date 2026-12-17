/**
 * Profile transitions shared by BOTH RevenueCat webhook endpoints
 * (/api/webhooks/revenuecat and the legacy RevenueCat branch of
 * /api/webhooks/subscription). While both webhooks are configured in
 * RevenueCat, every event is processed twice, possibly concurrently, so each
 * transition here must be safe to run twice:
 *
 * - Dates are copied from the event (absolute), never "now + period".
 * - The paid -> free downgrade is claimed with a conditional UPDATE
 *   (… WHERE subscription_tier <> 'free'), so only the caller that actually
 *   flips the row grants the grace period / logs subscription_changes.
 * - Conversion side effects (partner referral, early adopter) are idempotent
 *   and are owned by /api/webhooks/revenuecat only, so turning the legacy
 *   webhook off changes nothing.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { grantGracePeriod } from './grace-period-service';
import { shouldSkipRevenueCatDowngradeToFree } from './revenuecat-entitlements';
import { recordReferralConversion } from './partner-referrals';
import { markEarlyAdopterConverted } from './early-adopter-conversion';

/** A purchase-type event whose expiration is already in the past is stale (late retry / out of order). */
export function isStaleRevenueCatActivation(
  expirationAtMs: unknown,
  nowMs: number = Date.now()
): boolean {
  const n = typeof expirationAtMs === 'string' ? Number(expirationAtMs) : (expirationAtMs as number);
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return false; // no expiry (lifetime / non-renewing)
  return n <= nowMs;
}

/** Map a stored tier to the paid tier the grace period is granted from, or null for free/unknown. */
export function gracePeriodFromTier(tier: unknown): 'premium' | 'unlimited' | null {
  const t = String(tier ?? '').toLowerCase();
  if (t === 'premium' || t === 'pro') return 'premium';
  if (t === 'unlimited' || t === 'enterprise') return 'unlimited';
  return null;
}

export type ExpireOutcome = 'skipped_still_entitled' | 'expired' | 'already_free';

/**
 * Downgrade to free on EXPIRATION (or Stripe subscription deletion via the legacy route).
 * Exactly one concurrent caller wins the paid -> free transition and grants the grace period.
 */
export async function expireSubscriptionProfile(
  supabase: SupabaseClient,
  userId: string,
  deps: { grantGracePeriod: typeof grantGracePeriod } = { grantGracePeriod }
): Promise<ExpireOutcome> {
  if (await shouldSkipRevenueCatDowngradeToFree(supabase, userId)) {
    return 'skipped_still_entitled';
  }

  const { data: before } = await supabase
    .from('profiles')
    .select('subscription_tier')
    .eq('id', userId)
    .maybeSingle();
  const fromTier = gracePeriodFromTier(before?.subscription_tier);

  const downgrade = {
    subscription_tier: 'free',
    subscription_status: 'expired',
    subscription_period: null,
    custom_username: null, // custom URL is a paid feature
  };

  // Conditional claim: only a row that is still non-free is updated.
  const { data: claimed, error } = await supabase
    .from('profiles')
    .update(downgrade)
    .eq('id', userId)
    .neq('subscription_tier', 'free')
    .select('id');
  if (error) throw error;

  if (claimed && claimed.length > 0) {
    if (fromTier) {
      const grace = await deps.grantGracePeriod(userId, fromTier, 'free');
      if (!grace.success) {
        console.log(`[revenuecat] Grace period not granted to ${userId}: ${grace.error}`);
      }
    }
    return 'expired';
  }

  // Already free (the other endpoint, or a retry, got here first): just make sure status reads expired.
  const { error: statusError } = await supabase
    .from('profiles')
    .update({ subscription_status: 'expired' })
    .eq('id', userId)
    .eq('subscription_tier', 'free');
  if (statusError) throw statusError;
  return 'already_free';
}

/**
 * Record a real purchase for partner referral commission and early-adopter conversion.
 * Both are idempotent (referral only converts an unconverted signup; early-adopter
 * keeps the first converted_at). Not for TEMPORARY_ENTITLEMENT_GRANT (nothing was paid).
 */
export async function recordRevenueCatPurchaseConversions(
  supabase: SupabaseClient,
  userId: string,
  tier: 'premium' | 'unlimited'
): Promise<void> {
  await recordReferralConversion(supabase, userId, tier);
  await markEarlyAdopterConverted(supabase, userId);
}
