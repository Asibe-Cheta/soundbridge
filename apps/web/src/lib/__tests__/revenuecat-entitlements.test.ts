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

// shouldPreserveGrantOnRevenueCatSync -- guards an early-adopter grant
// (period_end set, no stripe/revenuecat ids) against being wiped by
// RevenueCat reporting no active premium/unlimited entitlement, whether
// that's a 404 (no customer record) or a known customer with an
// empty/inactive entitlements list -- both resolve to tier: 'free', which
// is what /sync-revenuecat would otherwise read as a real downgrade.

const futureIso = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
const pastIso = new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString();

test('early adopter with a future period end and no active RC entitlement (404 or empty/inactive list) keeps tier and dates', () => {
  // resolveRevenueCatSubscriptionTier maps a 404 straight to tier: 'free'.
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { early_adopter: true, revenuecat_customer_id: null, subscription_period_end: futureIso },
    { tier: 'free' },
  );
  assert.equal(preserve, true);
});

test('early adopter with a future period end and a known RC customer with an empty entitlements list also keeps tier and dates', () => {
  // A known customer (not a 404) who opened the app but has no active
  // premium/unlimited entitlement -- resolveTierFromEntitlements resolves
  // this through the real production code path, landing on the same
  // tier: 'free' as the 404 case.
  const resolved = resolveTierFromEntitlements(lookupMap({ ent_premium: 'premium_features' }), []);
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { early_adopter: true, revenuecat_customer_id: null, subscription_period_end: futureIso },
    resolved,
  );
  assert.equal(preserve, true);
});

test('early adopter with a real active RC entitlement is updated (a real tier always proceeds)', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { early_adopter: true, revenuecat_customer_id: null, subscription_period_end: futureIso },
    { tier: 'premium' },
  );
  assert.equal(preserve, false);
});

test('non-early-adopter with no active RC entitlement is still set to free (no grant to preserve)', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { early_adopter: false, revenuecat_customer_id: null, subscription_period_end: futureIso },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

test('early adopter with an expired period end is still downgraded', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { early_adopter: true, revenuecat_customer_id: null, subscription_period_end: pastIso },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

test('early adopter who already has a revenuecat_customer_id is not treated as an unresolved grant', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { early_adopter: true, revenuecat_customer_id: 'rc_123', subscription_period_end: futureIso },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});

test('early adopter with no period end at all (a true permanent grant) is not covered by this guard', () => {
  const preserve = shouldPreserveGrantOnRevenueCatSync(
    { early_adopter: true, revenuecat_customer_id: null, subscription_period_end: null },
    { tier: 'free' },
  );
  assert.equal(preserve, false);
});
