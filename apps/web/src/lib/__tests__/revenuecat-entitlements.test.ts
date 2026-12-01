import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTierFromEntitlements, shouldPreserveGrantOnRevenueCatSync } from '../revenuecat-entitlements';

const FUTURE = Date.now() + 1000 * 60 * 60 * 24;
const PAST = Date.now() - 1000 * 60 * 60 * 24;

function lookupMap(entries: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(entries));
}

test('no active items resolves to free', () => {
  const result = resolveTierFromEntitlements(lookupMap({}), []);
  assert.deepEqual(result, { tier: 'free', periodEnd: null });
});

test('a single active premium entitlement resolves to premium with its expiry', () => {
  const map = lookupMap({ ent_premium: 'premium_features' });
  const result = resolveTierFromEntitlements(map, [{ entitlement_id: 'ent_premium', expires_at: FUTURE }]);
  assert.equal(result.tier, 'premium');
  assert.equal(result.periodEnd, new Date(FUTURE).toISOString());
});

test('unlimited wins over premium when both are active', () => {
  const map = lookupMap({ ent_premium: 'premium_features', ent_unlimited: 'unlimited_features' });
  const result = resolveTierFromEntitlements(map, [
    { entitlement_id: 'ent_premium', expires_at: FUTURE },
    { entitlement_id: 'ent_unlimited', expires_at: FUTURE },
  ]);
  assert.equal(result.tier, 'unlimited');
});

test('an expired entitlement is ignored', () => {
  const map = lookupMap({ ent_premium: 'premium_features' });
  const result = resolveTierFromEntitlements(map, [{ entitlement_id: 'ent_premium', expires_at: PAST }]);
  assert.deepEqual(result, { tier: 'free', periodEnd: null });
});

test('an entitlement with no expiry (lifetime) is treated as active, with a null periodEnd', () => {
  const map = lookupMap({ ent_premium: 'premium_features' });
  const result = resolveTierFromEntitlements(map, [{ entitlement_id: 'ent_premium', expires_at: null }]);
  assert.equal(result.tier, 'premium');
  assert.equal(result.periodEnd, null);
});

test('an entitlement id with no matching lookup key is ignored, not treated as paid', () => {
  const map = lookupMap({}); // empty -- entitlement_id below has no mapping
  const result = resolveTierFromEntitlements(map, [{ entitlement_id: 'unknown_ent', expires_at: FUTURE }]);
  assert.deepEqual(result, { tier: 'free', periodEnd: null });
});

test('a lookup key not in the premium/unlimited sets is ignored', () => {
  const map = lookupMap({ ent_other: 'some_other_entitlement' });
  const result = resolveTierFromEntitlements(map, [{ entitlement_id: 'ent_other', expires_at: FUTURE }]);
  assert.deepEqual(result, { tier: 'free', periodEnd: null });
});

test('picks the latest expiry among multiple active items of the same tier', () => {
  const map = lookupMap({ a: 'premium_features', b: 'premium' });
  const later = FUTURE + 1000 * 60 * 60;
  const result = resolveTierFromEntitlements(map, [
    { entitlement_id: 'a', expires_at: FUTURE },
    { entitlement_id: 'b', expires_at: later },
  ]);
  assert.equal(result.tier, 'premium');
  assert.equal(result.periodEnd, new Date(later).toISOString());
});

// shouldPreserveGrantOnRevenueCatSync -- guards (a) any manual grant with a
// future period_end and no revenuecat_customer_id, and (b) any active/
// trialing Stripe subscriber, against being wiped by RevenueCat reporting
// no active premium/unlimited entitlement, whether that's a 404 (no
// customer record) or a known customer with an empty/inactive entitlements
// list -- both resolve to tier: 'free', which is what /sync-revenuecat
// would otherwise read as a real downgrade. Widened 2026-12-01 to drop the
// early_adopter requirement (comped accounts, founding members, staff get
// the same protection) and to add the Stripe branch (paying web subscribers
// have no reason to have a RevenueCat record at all).

const futureIso = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
const pastIso = new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString();

test('a manual grant (future period end, no RC id) keeps tier and dates on a 404-shaped result -- early_adopter is irrelevant now', () => {
  // resolveRevenueCatSubscriptionTier maps a 404 straight to tier: 'free'.
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { revenuecat_customer_id: null, subscription_period_end: futureIso },
    { tier: 'free' },
  );
  assert.equal(preserve, true);
});

test('a manual grant also keeps tier and dates when a known RC customer has an empty entitlements list', () => {
  // A known customer (not a 404) who opened the app but has no active
  // premium/unlimited entitlement -- resolveTierFromEntitlements resolves
  // this through the real production code path, landing on the same
  // tier: 'free' as the 404 case.
  const resolved = resolveTierFromEntitlements(lookupMap({ ent_premium: 'premium_features' }), []);
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { revenuecat_customer_id: null, subscription_period_end: futureIso },
    resolved,
  );
  assert.equal(preserve, true);
});

test('a real active RC entitlement always proceeds to the write, manual grant or not', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { revenuecat_customer_id: null, subscription_period_end: futureIso },
    { tier: 'premium' },
  );
  assert.equal(preserve, false);
});

test('a manual grant with an expired period end is still downgraded', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { revenuecat_customer_id: null, subscription_period_end: pastIso },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

test('a profile that already has a revenuecat_customer_id is not treated as an unresolved manual grant', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { revenuecat_customer_id: 'rc_123', subscription_period_end: futureIso },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

test('no period end at all (a true permanent grant) is not covered by this guard -- that is hasManualPermanentSubscriptionGrant\'s job', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { revenuecat_customer_id: null, subscription_period_end: null },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

test('a profile with neither a manual grant nor a Stripe subscription is set to free (nothing to preserve)', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { revenuecat_customer_id: null, subscription_period_end: null, stripe_subscription_id: null },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

// Stripe branch: a paying web subscriber with no RevenueCat record.

test('an active Stripe subscriber with no RC entitlement keeps their tier', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { stripe_subscription_id: 'sub_123', subscription_status: 'active' },
    { tier: 'free' },
  );
  assert.equal(preserve, true);
});

test('a trialing Stripe subscriber with no RC entitlement keeps their tier', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { stripe_subscription_id: 'sub_123', subscription_status: 'trialing' },
    { tier: 'free' },
  );
  assert.equal(preserve, true);
});

test('Stripe subscription_status is matched case-insensitively', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { stripe_subscription_id: 'sub_123', subscription_status: 'ACTIVE' },
    { tier: 'free' },
  );
  assert.equal(preserve, true);
});

test('a cancelled Stripe subscriber with no RC entitlement is not protected -- stripe_subscription_id alone is not enough', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { stripe_subscription_id: 'sub_123', subscription_status: 'cancelled' },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

test('a real active RC entitlement overrides an active Stripe subscriber too -- a genuine purchase still updates the tier', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { stripe_subscription_id: 'sub_123', subscription_status: 'active' },
    { tier: 'premium' },
  );
  assert.equal(preserve, false);
});

test('an active Stripe subscriber is protected even with a revenuecat_customer_id set (RC knows them but reports free)', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { stripe_subscription_id: 'sub_123', subscription_status: 'active', revenuecat_customer_id: 'rc_123' },
    { tier: 'free' },
  );
  assert.equal(preserve, true);
});
