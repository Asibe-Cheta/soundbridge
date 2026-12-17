/**
 * While both RevenueCat webhooks are configured (/api/webhooks/revenuecat and the
 * legacy branch of /api/webhooks/subscription), every event is processed twice.
 * These tests pin down that the shared transitions are idempotent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  expireSubscriptionProfile,
  gracePeriodFromTier,
  isStaleRevenueCatActivation,
} from '../revenuecat-profile-transitions';
import { productIdToPeriod } from '../revenuecat-webhook-plan';

// No RevenueCat API key: the entitlement lookup returns null ("unreachable").
delete process.env.REVENUECAT_SECRET_API_KEY;
delete process.env.REVENUECAT_API_SECRET_KEY;
delete process.env.RC_SECRET_KEY;

type Row = Record<string, any>;

/** Tiny in-memory stand-in for the supabase-js query builder (only what the helpers use). */
function fakeSupabase(tables: Record<string, Row[]>) {
  function builder(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let op: 'select' | 'update' = 'select';
    let patch: Row = {};
    let returning = false;
    const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const run = () => {
      if (op === 'update') {
        // Evaluate filters and apply the patch in one step, like a single UPDATE … WHERE.
        const hit = rows();
        for (const r of hit) Object.assign(r, patch);
        return { data: returning ? hit.map((r) => ({ id: r.id })) : null, error: null };
      }
      return { data: rows(), error: null };
    };
    const b: any = {
      select() { if (op === 'update') returning = true; return b; },
      update(p: Row) { op = 'update'; patch = p; return b; },
      eq(c: string, v: any) { filters.push((r) => r[c] === v); return b; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== null && r[c] !== undefined && r[c] !== v); return b; },
      maybeSingle() { const { data } = run(); return Promise.resolve({ data: (data as Row[])[0] ?? null, error: null }); },
      single() { return b.maybeSingle(); },
      then(res: any, rej: any) { return Promise.resolve(run()).then(res, rej); },
    };
    return b;
  }
  return { from: (t: string) => builder(t), rpc: async () => ({ data: null, error: null }) } as any;
}

const USER = '00000000-0000-0000-0000-000000000001';

function paidProfile(extra: Row = {}): Row {
  return {
    id: USER,
    subscription_tier: 'premium',
    subscription_status: 'active',
    subscription_period: 'monthly',
    subscription_period_end: '2026-12-01T00:00:00Z', // already ended
    subscription_renewal_date: '2026-12-01T00:00:00Z',
    custom_username: 'artist',
    early_adopter: false,
    ...extra,
  };
}

test('same EXPIRATION delivered twice (sequential): downgraded once, grace period granted once', async () => {
  const tables = { profiles: [paidProfile()], partners: [], institutional_access: [] };
  const db = fakeSupabase(tables);
  let graceCalls = 0;
  const deps = { grantGracePeriod: async () => { graceCalls++; return { success: true }; } } as any;

  assert.equal(await expireSubscriptionProfile(db, USER, deps), 'expired');
  assert.equal(await expireSubscriptionProfile(db, USER, deps), 'already_free');
  assert.equal(graceCalls, 1);
  const p = tables.profiles[0];
  assert.equal(p.subscription_tier, 'free');
  assert.equal(p.subscription_status, 'expired');
  assert.equal(p.custom_username, null);
});

test('same EXPIRATION delivered twice (concurrent): exactly one caller wins the claim', async () => {
  const tables = { profiles: [paidProfile()], partners: [], institutional_access: [] };
  const db = fakeSupabase(tables);
  let graceCalls = 0;
  const deps = { grantGracePeriod: async () => { graceCalls++; return { success: true }; } } as any;

  const outcomes = await Promise.all([
    expireSubscriptionProfile(db, USER, deps),
    expireSubscriptionProfile(db, USER, deps),
  ]);
  assert.deepEqual([...outcomes].sort(), ['already_free', 'expired']);
  assert.equal(graceCalls, 1);
});

test('EXPIRATION for a recorded grant (partner) is skipped on both deliveries and changes nothing', async () => {
  const tables = {
    profiles: [paidProfile({ subscription_period_end: null, subscription_renewal_date: null })],
    partners: [{ id: 'p1', user_id: USER }],
    institutional_access: [],
  };
  const db = fakeSupabase(tables);
  let graceCalls = 0;
  const deps = { grantGracePeriod: async () => { graceCalls++; return { success: true }; } } as any;
  assert.equal(await expireSubscriptionProfile(db, USER, deps), 'skipped_still_entitled');
  assert.equal(await expireSubscriptionProfile(db, USER, deps), 'skipped_still_entitled');
  assert.equal(tables.profiles[0].subscription_tier, 'premium');
  assert.equal(graceCalls, 0);
});

test('EXPIRATION is skipped while the stored period end is in the future and RevenueCat is unreachable', async () => {
  const tables = {
    profiles: [paidProfile({ subscription_period_end: '2099-01-01T00:00:00Z' })],
    partners: [],
    institutional_access: [],
  };
  const db = fakeSupabase(tables);
  assert.equal(await expireSubscriptionProfile(db, USER, { grantGracePeriod: async () => ({ success: true }) } as any), 'skipped_still_entitled');
  assert.equal(tables.profiles[0].subscription_tier, 'premium');
});

test('stale activation: an event whose expiry has passed is ignored; missing expiry is not stale', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  assert.equal(isStaleRevenueCatActivation(Date.parse('2026-12-17T11:59:59Z'), now), true);
  assert.equal(isStaleRevenueCatActivation(Date.parse('2027-01-17T12:00:00Z'), now), false);
  assert.equal(isStaleRevenueCatActivation(String(Date.parse('2026-12-01T00:00:00Z')), now), true);
  assert.equal(isStaleRevenueCatActivation(null, now), false);
  assert.equal(isStaleRevenueCatActivation(undefined, now), false);
  assert.equal(isStaleRevenueCatActivation(0, now), false);
});

test('grace period source tier and RevenueCat period parsing', () => {
  assert.equal(gracePeriodFromTier('premium'), 'premium');
  assert.equal(gracePeriodFromTier('pro'), 'premium');
  assert.equal(gracePeriodFromTier('enterprise'), 'unlimited');
  assert.equal(gracePeriodFromTier('free'), null);
  assert.equal(gracePeriodFromTier(null), null);
  assert.equal(productIdToPeriod('soundbridge_premium_monthly'), 'monthly');
  assert.equal(productIdToPeriod('unlimited_annual'), 'annual');
  assert.equal(productIdToPeriod('premium_yearly'), 'annual');
  assert.equal(productIdToPeriod('premium'), null);
});
