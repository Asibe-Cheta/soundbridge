/**
 * RevenueCat REST API v2 — active paid entitlements (new secret keys are incompatible with v1).
 * Used by webhooks to avoid forcing profiles.subscription_tier to free while promotional/store access remains.
 *
 * Env: REVENUECAT_SECRET_API_KEY (needs customer_information:customers:read)
 * Optional: REVENUECAT_PROJECT_ID, REVENUECAT_PAID_ENTITLEMENT_LOOKUP_KEYS (comma-separated lookup_keys)
 */

import type { SupabaseClient } from '@supabase/supabase-js';

const RC_V2 = 'https://api.revenuecat.com/v2';

function getRevenueCatSecretKey(): string | null {
  const k =
    process.env.REVENUECAT_SECRET_API_KEY?.trim() ||
    process.env.REVENUECAT_API_SECRET_KEY?.trim() ||
    process.env.RC_SECRET_KEY?.trim();
  return k || null;
}

const DEFAULT_PAID_LOOKUP_KEYS = [
  'premium_features',
  'premium',
  'unlimited_features',
  'unlimited',
  'pro',
];

let cachedProjectId: string | undefined;
let cachedPaidEntitlementIds: Set<string> | undefined;

function paidLookupKeysFromEnv(): string[] {
  const raw = process.env.REVENUECAT_PAID_ENTITLEMENT_LOOKUP_KEYS?.trim();
  if (!raw) return DEFAULT_PAID_LOOKUP_KEYS;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function rcV2Get(secret: string, path: string): Promise<Response> {
  return fetch(`${RC_V2}${path}`, {
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
    },
  });
}

async function resolveProjectId(secret: string): Promise<string | null> {
  const envId = process.env.REVENUECAT_PROJECT_ID?.trim();
  if (envId) return envId;
  if (cachedProjectId) return cachedProjectId;
  const res = await rcV2Get(secret, '/projects');
  if (!res.ok) return null;
  const data = (await res.json()) as { items?: { id: string }[] };
  const id = data.items?.[0]?.id;
  if (id) cachedProjectId = id;
  return id ?? null;
}

async function resolvePaidEntitlementIds(secret: string, projectId: string): Promise<Set<string> | null> {
  if (cachedPaidEntitlementIds) return cachedPaidEntitlementIds;
  const res = await rcV2Get(secret, `/projects/${encodeURIComponent(projectId)}/entitlements?limit=50`);
  if (!res.ok) return null;
  const data = (await res.json()) as { items?: { id: string; lookup_key: string }[] };
  const wanted = new Set(paidLookupKeysFromEnv());
  const ids = new Set<string>();
  for (const e of data.items ?? []) {
    if (wanted.has(e.lookup_key)) ids.add(e.id);
  }
  cachedPaidEntitlementIds = ids;
  return ids;
}

function activeItemStillValid(expiresAt: number | null | undefined): boolean {
  if (expiresAt == null) return true;
  return Number(expiresAt) > Date.now();
}

/**
 * @returns true = paid entitlement still active in RC, false = determined none, null = could not call API
 */
export async function revenueCatSubscriberHasActivePremiumOrUnlimited(
  appUserId: string
): Promise<boolean | null> {
  const secret = getRevenueCatSecretKey();
  if (!secret) return null;

  const projectId = await resolveProjectId(secret);
  if (!projectId) {
    console.warn('[revenuecat-entitlements] Could not resolve project id');
    return null;
  }

  const paidIds = await resolvePaidEntitlementIds(secret, projectId);
  if (!paidIds || paidIds.size === 0) {
    console.warn('[revenuecat-entitlements] No paid entitlement ids resolved for lookup keys');
    return null;
  }

  const url = `/projects/${encodeURIComponent(projectId)}/customers/${encodeURIComponent(
    appUserId
  )}/active_entitlements?limit=20`;
  try {
    const res = await rcV2Get(secret, url);
    if (res.status === 404) return false;
    if (!res.ok) {
      console.warn('[revenuecat-entitlements] active_entitlements failed:', res.status, appUserId);
      return null;
    }
    const data = (await res.json()) as {
      items?: { entitlement_id?: string; expires_at?: number | null }[];
    };
    for (const item of data.items ?? []) {
      const eid = item.entitlement_id;
      if (!eid || !paidIds.has(eid)) continue;
      if (activeItemStillValid(item.expires_at)) return true;
    }
    return false;
  } catch (e) {
    console.warn('[revenuecat-entitlements] active_entitlements error:', appUserId, e);
    return null;
  }
}

function normalizeTier(value: string | null | undefined): 'free' | 'premium' | 'unlimited' {
  const s = String(value || 'free').toLowerCase();
  if (s === 'unlimited') return 'unlimited';
  if (s === 'premium') return 'premium';
  return 'free';
}

/**
 * A free grant that was deliberately recorded somewhere other than the
 * profile's own tier columns, so RevenueCat/Stripe events must not erase it:
 *  - an active, unexpired institutional_access row (Sound Academy, partners…)
 *  - an early adopter whose grant end date is still in the future
 *  - a partner (partners table) whose grant has no end date or a future one
 *
 * "status active + no end date" on its own is NOT a recorded grant: any
 * account could produce that shape by editing its own profile, and treating
 * it as permanent made those accounts impossible to downgrade.
 */
export type RecordedGrantInput = {
  tier: string | null | undefined;
  periodEnd: string | null | undefined;
  earlyAdopter: boolean | null | undefined;
  isPartner: boolean;
  activeInstitutionalExpiries: (string | null | undefined)[];
};

export function isRecordedManualGrant(input: RecordedGrantInput, now: Date = new Date()): boolean {
  const tier = normalizeTier(input.tier);
  if (tier !== 'premium' && tier !== 'unlimited') return false;

  const nowMs = now.getTime();
  const inFuture = (v: string | null | undefined) => {
    if (!v) return false;
    const t = new Date(v).getTime();
    return Number.isFinite(t) && t > nowMs;
  };

  if (input.activeInstitutionalExpiries.some(inFuture)) return true;
  if (input.earlyAdopter === true && inFuture(input.periodEnd)) return true;
  if (input.isPartner && (!input.periodEnd || inFuture(input.periodEnd))) return true;
  return false;
}

export async function hasRecordedManualGrant(
  supabase: SupabaseClient,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [{ data: profile }, { data: partner }, { data: institutional }] = await Promise.all([
    supabase
      .from('profiles')
      .select('subscription_tier, subscription_period_end, early_adopter')
      .eq('id', userId)
      .maybeSingle(),
    supabase.from('partners').select('id').eq('user_id', userId).maybeSingle(),
    supabase
      .from('institutional_access')
      .select('expires_at')
      .eq('user_id', userId)
      .eq('is_active', true),
  ]);
  if (!profile) return false;
  return isRecordedManualGrant(
    {
      tier: profile.subscription_tier as string | null,
      periodEnd: profile.subscription_period_end as string | null,
      earlyAdopter: profile.early_adopter as boolean | null,
      isPartner: Boolean(partner),
      activeInstitutionalExpiries: (institutional ?? []).map((r) => r.expires_at as string | null),
    },
    now,
  );
}

/**
 * Pure decision for a verified RevenueCat expiry: should we leave the tier alone?
 *  - RevenueCat still shows a paid entitlement            -> skip (keep access)
 *  - a recorded manual grant is still running             -> skip (keep the grant)
 *  - RevenueCat says nothing is active                    -> downgrade
 *  - RevenueCat unreachable: keep access only while a known
 *    end date is still in the future; no end date at all  -> downgrade
 */
export function decideSkipRevenueCatDowngrade(
  input: {
    revenueCatActive: boolean | null;
    recordedGrant: boolean;
    periodEnd: string | null | undefined;
  },
  now: Date = new Date(),
): boolean {
  if (input.revenueCatActive === true) return true;
  if (input.recordedGrant) return true;
  if (input.revenueCatActive === false) return false;
  if (!input.periodEnd) return false;
  const t = new Date(input.periodEnd).getTime();
  return Number.isFinite(t) && t > now.getTime();
}

export async function shouldSkipRevenueCatDowngradeToFree(
  supabase: SupabaseClient,
  appUserId: string
): Promise<boolean> {
  const rc = await revenueCatSubscriberHasActivePremiumOrUnlimited(appUserId);
  if (rc === true) return true;

  const recordedGrant = await hasRecordedManualGrant(supabase, appUserId);

  const { data: profile } = await supabase
    .from('profiles')
    .select('subscription_period_end, subscription_renewal_date')
    .eq('id', appUserId)
    .maybeSingle();

  return decideSkipRevenueCatDowngrade({
    revenueCatActive: rc,
    recordedGrant,
    periodEnd: (profile?.subscription_period_end ?? profile?.subscription_renewal_date ?? null) as string | null,
  });
}

const PREMIUM_LOOKUP_KEYS = new Set(['premium_features', 'premium', 'pro']);
const UNLIMITED_LOOKUP_KEYS = new Set(['unlimited_features', 'unlimited']);

export type ResolvedRevenueCatSubscription = {
  tier: 'free' | 'premium' | 'unlimited';
  /** ISO timestamp, or null for 'free' / a lifetime entitlement with no expiry. */
  periodEnd: string | null;
};

/**
 * Pure: picks the highest active tier (unlimited > premium > free) and the
 * latest expiry among the items that back it, from already-fetched RevenueCat
 * data. Split out from resolveRevenueCatSubscriptionTier so the actual
 * decision logic is unit-testable without mocking fetch.
 */
export function resolveTierFromEntitlements(
  lookupKeyByEntitlementId: Map<string, string>,
  activeItems: { entitlement_id?: string; expires_at?: number | null }[],
): ResolvedRevenueCatSubscription {
  let bestTier: 'free' | 'premium' | 'unlimited' = 'free';
  let bestExpiresAt: number | null = null;

  for (const item of activeItems) {
    if (!item.entitlement_id || !activeItemStillValid(item.expires_at)) continue;
    const lookupKey = lookupKeyByEntitlementId.get(item.entitlement_id);
    if (!lookupKey) continue;

    let itemTier: 'premium' | 'unlimited' | null = null;
    if (UNLIMITED_LOOKUP_KEYS.has(lookupKey)) itemTier = 'unlimited';
    else if (PREMIUM_LOOKUP_KEYS.has(lookupKey)) itemTier = 'premium';
    if (!itemTier) continue;

    if (itemTier === 'unlimited') bestTier = 'unlimited';
    else if (itemTier === 'premium' && bestTier !== 'unlimited') bestTier = 'premium';

    if (item.expires_at != null) {
      bestExpiresAt = bestExpiresAt == null ? item.expires_at : Math.max(bestExpiresAt, item.expires_at);
    }
  }

  return {
    tier: bestTier,
    periodEnd: bestTier !== 'free' && bestExpiresAt != null ? new Date(bestExpiresAt).toISOString() : null,
  };
}

async function fetchEntitlementLookupMap(secret: string, projectId: string): Promise<Map<string, string> | null> {
  const res = await rcV2Get(secret, `/projects/${encodeURIComponent(projectId)}/entitlements?limit=50`);
  if (!res.ok) return null;
  const data = (await res.json()) as { items?: { id: string; lookup_key: string }[] };
  const map = new Map<string, string>();
  for (const e of data.items ?? []) map.set(e.id, e.lookup_key);
  return map;
}

/**
 * The server's only source of truth for a user's subscription tier --
 * never trust a tier reported by the client. Returns null when the API
 * couldn't be reached/configured (caller must then leave the existing
 * tier untouched, never guess free or paid).
 */
export async function resolveRevenueCatSubscriptionTier(
  appUserId: string,
): Promise<ResolvedRevenueCatSubscription | null> {
  const secret = getRevenueCatSecretKey();
  if (!secret) return null;

  const projectId = await resolveProjectId(secret);
  if (!projectId) {
    console.warn('[revenuecat-entitlements] Could not resolve project id');
    return null;
  }

  const lookupMap = await fetchEntitlementLookupMap(secret, projectId);
  if (!lookupMap) {
    console.warn('[revenuecat-entitlements] Could not resolve entitlement lookup map');
    return null;
  }

  const url = `/projects/${encodeURIComponent(projectId)}/customers/${encodeURIComponent(
    appUserId,
  )}/active_entitlements?limit=20`;
  try {
    const res = await rcV2Get(secret, url);
    if (res.status === 404) return { tier: 'free', periodEnd: null };
    if (!res.ok) {
      console.warn('[revenuecat-entitlements] active_entitlements failed:', res.status, appUserId);
      return null;
    }
    const data = (await res.json()) as {
      items?: { entitlement_id?: string; expires_at?: number | null }[];
    };
    return resolveTierFromEntitlements(lookupMap, data.items ?? []);
  } catch (e) {
    console.warn('[revenuecat-entitlements] resolveRevenueCatSubscriptionTier error:', appUserId, e);
    return null;
  }
}

/**
 * Whether a /sync-revenuecat write should be skipped entirely, leaving the
 * profile's current tier and dates untouched. True only when RevenueCat
 * shows no active premium/unlimited entitlement for this user -- whether
 * because RevenueCat has no customer record at all (a 404) or because a
 * known customer simply has nothing active (an empty/inactive entitlements
 * list; both map to `resolved.tier === 'free'`) -- AND either:
 *
 *  - the profile has a real, currently active/trialing Stripe subscription
 *    (stripe_subscription_id set, subscription_status active|trialing) --
 *    a paying web subscriber has no reason to have a RevenueCat record at
 *    all, so RC reporting "free" here is RC simply not knowing about them,
 *    not evidence their subscription lapsed; or
 *  - the profile holds a non-expired manual grant RevenueCat was never
 *    meant to resolve: no revenuecat_customer_id, and a future
 *    subscription_period_end -- any such grant now, not only
 *    early_adopter = true ones (comped accounts, founding members, staff
 *    get the same protection early adopters already had).
 *
 * A real active entitlement (resolved.tier !== 'free') always proceeds to
 * the write, so a genuine purchase still upgrades or changes the tier; an
 * already-expired grant (Stripe or manual) is also left to proceed, so it
 * still gets downgraded as normal.
 */
export function shouldPreserveGrantOnRevenueCatSync(
  profile:
    | {
        revenuecat_customer_id?: string | null;
        subscription_period_end?: string | null;
        stripe_subscription_id?: string | null;
        subscription_status?: string | null;
      }
    | null
    | undefined,
  resolved: Pick<ResolvedRevenueCatSubscription, 'tier'>,
): boolean {
  if (resolved.tier !== 'free') return false;
  if (!profile) return false;

  const status = (profile.subscription_status ?? '').toLowerCase();
  if (profile.stripe_subscription_id && (status === 'active' || status === 'trialing')) {
    return true;
  }

  if (profile.revenuecat_customer_id) return false;
  if (!profile.subscription_period_end) return false;

  return new Date(profile.subscription_period_end).getTime() > Date.now();
}

export async function hasManualPermanentSubscriptionGrant(
  supabase: SupabaseClient,
  userId: string
): Promise<boolean> {
  const { data: profile } = await supabase
    .from('profiles')
    .select('subscription_tier, subscription_status, subscription_period_end, subscription_renewal_date')
    .eq('id', userId)
    .maybeSingle();

  if (!profile) return false;

  const tier = normalizeTier(profile.subscription_tier as string);
  if (tier !== 'premium' && tier !== 'unlimited') return false;

  const status = String(profile.subscription_status || '').toLowerCase();
  if (status !== 'active') return false;

  return !profile.subscription_period_end && !profile.subscription_renewal_date;
}
