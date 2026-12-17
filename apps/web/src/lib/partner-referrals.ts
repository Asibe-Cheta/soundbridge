import type { SupabaseClient, User } from '@supabase/supabase-js';

export const SOUND_ACADEMY_SOURCE = 'sound_academy';
export const ABBEY_ROAD_INSTITUTE_SOURCE = 'abbey_road_institute';
export const LOGIC_CHURCH_SOURCE = 'logic_church';
export const GATEWAY_INTERNATIONAL_SOURCE = 'gateway_international';
export const ACCESS_CREATIVE_LONDON_SOURCE = 'access_creative_london';
export const UNIVERSITY_OF_BEDFORDSHIRE_SOURCE = 'university_of_bedfordshire';
export const PREMIER_GOSPEL_UK_SOURCE = 'premier_gospel_uk';

const INSTITUTIONAL_SOURCES = new Set([
  SOUND_ACADEMY_SOURCE,
  ABBEY_ROAD_INSTITUTE_SOURCE,
  LOGIC_CHURCH_SOURCE,
  GATEWAY_INTERNATIONAL_SOURCE,
  ACCESS_CREATIVE_LONDON_SOURCE,
  UNIVERSITY_OF_BEDFORDSHIRE_SOURCE,
  PREMIER_GOSPEL_UK_SOURCE,
]);

/**
 * Partners whose members get a personal 10% referral link in addition to the
 * standard 1yr institutional Premium grant (unlike Sound Academy / Abbey Road,
 * which only grant Premium). Drives both applyPendingPartnerRegistrations()
 * below and the welcome-email copy.
 */
const REFERRAL_LINK_PARTNER_IDS = new Set([LOGIC_CHURCH_SOURCE, GATEWAY_INTERNATIONAL_SOURCE]);

function isInstitutionalSource(source: string | null | undefined): source is string {
  return !!source && INSTITUTIONAL_SOURCES.has(source);
}

export const PARTNER_REFERRAL_COOKIE = 'soundbridge_referral_code';
export const PARTNER_SOURCE_COOKIE = 'soundbridge_signup_source';
export const PARTNER_REFERRAL_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/** Share cookies across soundbridge.live and www.soundbridge.live in production. */
function getPartnerCookieDomainAttribute(): string {
  if (typeof window === 'undefined') return '';
  const host = window.location.hostname.toLowerCase();
  if (host === 'soundbridge.live' || host.endsWith('.soundbridge.live')) {
    return '; domain=.soundbridge.live';
  }
  return '';
}

export function getPartnerCookieDomainForServer(): string | undefined {
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_APP_URL || '';
  if (siteUrl.includes('soundbridge.live')) return '.soundbridge.live';
  return undefined;
}

/** Persist partner `ref` (and optional source) for the full signup flow. */
export function persistPartnerReferralClient(
  referralCode: string | null | undefined,
  source?: string | null,
) {
  if (typeof window === 'undefined') return;

  const domain = getPartnerCookieDomainAttribute();
  const code = typeof referralCode === 'string' ? referralCode.trim().toLowerCase() : '';
  if (code) {
    localStorage.setItem(PARTNER_REFERRAL_COOKIE, code);
    document.cookie = `${PARTNER_REFERRAL_COOKIE}=${encodeURIComponent(code)}; max-age=${PARTNER_REFERRAL_MAX_AGE_SECONDS}; path=/; samesite=lax${domain}`;
  }

  const normalizedSource = typeof source === 'string' ? source.trim().toLowerCase() : '';
  if (normalizedSource) {
    localStorage.setItem(PARTNER_SOURCE_COOKIE, normalizedSource);
    document.cookie = `${PARTNER_SOURCE_COOKIE}=${encodeURIComponent(normalizedSource)}; max-age=${PARTNER_REFERRAL_MAX_AGE_SECONDS}; path=/; samesite=lax${domain}`;
  }
}

export function readPartnerReferralFromClient(): {
  referralCode: string | null;
  source: string | null;
} {
  if (typeof window === 'undefined') {
    return { referralCode: null, source: null };
  }

  const cookieValue = (name: string) =>
    document.cookie
      .split('; ')
      .find((row) => row.startsWith(`${name}=`))
      ?.split('=')[1];

  const storedRef = localStorage.getItem(PARTNER_REFERRAL_COOKIE)?.trim().toLowerCase() || null;
  const storedSource = localStorage.getItem(PARTNER_SOURCE_COOKIE)?.trim().toLowerCase() || null;
  const cookieRef = cookieValue(PARTNER_REFERRAL_COOKIE);
  const cookieSource = cookieValue(PARTNER_SOURCE_COOKIE);

  return {
    referralCode: storedRef || (cookieRef ? decodeURIComponent(cookieRef).trim().toLowerCase() : null),
    source: storedSource || (cookieSource ? decodeURIComponent(cookieSource).trim().toLowerCase() : null),
  };
}

type PartnerAttributionInput = {
  userId: string;
  email?: string | null;
  metadata?: Record<string, unknown> | null;
  referralCode?: string | null;
  source?: string | null;
  /**
   * Last-visited-fan-page signal (UNIFY_FAN_PAGE_AND_REF.MD) — the creator id from the
   * existing community-entry cookie (see src/lib/community-entry.ts), read at the same
   * signup chokepoints as `referralCode`. Only used when no explicit `referralCode` is
   * present; the RPC resolves whether that creator is a designated Partner and applies
   * the same commission-attribution logic as the ?ref= flow, or does nothing if not.
   */
  fanPageCreatorId?: string | null;
  /**
   * The auth user's created_at (ISO string). Required to grant an
   * institutional source (Sound Academy / Abbey Road Institute) — see
   * isEligibleForFirstInstitutionalGrant below.
   */
  createdAt?: string | null;
};

const INSTITUTIONAL_GRANT_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Sound Academy / Abbey Road Institute attribution runs off
 * user_metadata.source, which the client can set on itself at any time
 * (supabase.auth.updateUser — only app_metadata is protected), and this
 * function can be reached from more than one chokepoint. Restrict the
 * ORIGINAL grant so repeated or out-of-band calls can't self-grant more
 * than once, ever:
 *  1. Only within 24h of account creation (the real signup moment, not
 *     some later point where the client might have edited its own
 *     metadata to claim an institutional source after the fact).
 *  2. Only when no institutional_access row exists yet for this
 *     (user, institution) pair — active, expired or otherwise. Once one
 *     exists, this function never grants again; re-activating a lapsed
 *     grant is handled separately by ensure-partner-benefits, which only
 *     re-asserts an institution/tier already recorded in an existing row,
 *     nothing supplied by the caller.
 */
export async function isEligibleForFirstInstitutionalGrant(
  supabase: SupabaseClient,
  userId: string,
  institution: string,
  createdAt?: string | null,
): Promise<boolean> {
  if (!createdAt) return false;
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs) || Date.now() - createdMs > INSTITUTIONAL_GRANT_WINDOW_MS) {
    return false;
  }

  const { data, error } = await supabase
    .from('institutional_access')
    .select('id')
    .eq('user_id', userId)
    .eq('institution', institution)
    .maybeSingle();

  if (error) {
    console.error('[partner-referrals] institutional_access eligibility lookup failed:', error.message);
    return false;
  }

  return !data;
}

function normalizeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed || null;
}

export function getReferralCodeFromMetadata(metadata?: Record<string, unknown> | null): string | null {
  return (
    normalizeText(metadata?.referred_by_code) ||
    normalizeText(metadata?.referral_code) ||
    normalizeText(metadata?.ref)
  );
}

export function getSignupSourceFromMetadata(metadata?: Record<string, unknown> | null): string | null {
  return normalizeText(metadata?.source);
}

export function monthlyValueForSubscriptionTier(tier?: string | null): number {
  switch (normalizeText(tier)) {
    case 'premium':
      return 6.99;
    case 'unlimited':
      return 12.99;
    case 'pro':
      return 9.99;
    default:
      return 0;
  }
}

async function sendInstitutionalWelcomeEmail(
  institution: string,
  email: string | null | undefined,
  expiresAt?: string | null,
  referralLink?: string | null,
) {
  const apiKey = process.env.SENDGRID_API_KEY;
  if (!apiKey || !email) return;

  const fromEmail = process.env.SENDGRID_FROM_EMAIL || 'contact@soundbridge.live';
  const fromName = process.env.SENDGRID_FROM_NAME || 'SoundBridge Team';
  const expiryText = expiresAt
    ? new Date(expiresAt).toLocaleDateString('en-GB', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : 'one year from signup';

  const partnerLabel =
    institution === ABBEY_ROAD_INSTITUTE_SOURCE
      ? 'Abbey Road Institute'
      : institution === LOGIC_CHURCH_SOURCE
        ? 'Logic Church'
        : institution === GATEWAY_INTERNATIONAL_SOURCE
          ? 'Gateway International Church'
          : institution === ACCESS_CREATIVE_LONDON_SOURCE
            ? 'Access Creative London'
            : institution === UNIVERSITY_OF_BEDFORDSHIRE_SOURCE
              ? 'University of Bedfordshire'
              : institution === PREMIER_GOSPEL_UK_SOURCE
                ? 'Premier Gospel UK'
                : 'Sound Academy';

  const referralParagraph = referralLink
    ? `<p>You also have your own personal referral link, earning you 10% commission on every subscriber who joins through it: <a href="${referralLink}">${referralLink}</a></p>
       <p>Your fan page link, found in Settings on your profile in the app, works exactly the same way for tracking referrals.</p>`
    : '';

  const html = `
    <p>Welcome to SoundBridge.</p>
    <p>Your one year Premium access has been activated as part of the ${partnerLabel} partnership with SoundBridge.</p>
    ${referralParagraph}
    <p>Here is what to do next:</p>
    <ul>
      <li>Complete your profile with your bio, photo and genre</li>
      <li>List your audio engineering services so clients can find and book you</li>
      <li>Upload a sample of your work</li>
    </ul>
    <p>Your Premium access is active until <strong>${expiryText}</strong>.</p>
    <p>Any questions, reach out anytime.</p>
    <p>Justice | SoundBridge</p>
  `;

  try {
    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: { email: fromEmail, name: fromName },
        personalizations: [{ to: [{ email }] }],
        subject: 'Your SoundBridge Premium Access is Active',
        content: [{ type: 'text/html', value: html }],
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      console.error(
        '[partner-referrals] institutional welcome email failed:',
        response.status,
        body.slice(0, 500),
      );
    }
  } catch (error) {
    console.error('[partner-referrals] institutional welcome email failed:', error);
  }
}

/**
 * Generates a unique partners.referral_code for a user from their username,
 * falling back to appending part of their user id if the plain username is
 * already taken (mirrors the manual per-user setup scripts under
 * scripts/partner-referral-setup-*.sql, which use lower(username) as-is).
 */
async function createPartnerReferralLink(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ referralCode: string; referralLink: string } | null> {
  const { data: existing } = await supabase
    .from('partners')
    .select('referral_code, referral_link')
    .eq('user_id', userId)
    .maybeSingle();
  if (existing?.referral_code && existing?.referral_link) {
    return { referralCode: existing.referral_code, referralLink: existing.referral_link };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('username')
    .eq('id', userId)
    .maybeSingle();
  const baseUsername = normalizeText(profile?.username);
  if (!baseUsername) return null;

  const candidates = [baseUsername, `${baseUsername}-${userId.slice(0, 6)}`];
  for (const code of candidates) {
    const referralLink = `https://soundbridge.live/join?ref=${code}`;
    const { error } = await supabase.from('partners').insert({
      user_id: userId,
      referral_code: code,
      referral_link: referralLink,
      commission_rate: 0.10,
    });
    if (!error) return { referralCode: code, referralLink };
    // 23505 = unique_violation on referral_code; try the next candidate.
    if ((error as { code?: string }).code !== '23505') {
      console.error('[partner-referrals] createPartnerReferralLink insert failed:', error.message);
      return null;
    }
  }
  return null;
}

/**
 * Matches the signed-up user's email against pending partner_registrations
 * rows (see supabase/migrations/20260816120000_logic_church_partner_registrations.sql)
 * and, for each match, applies institutional Premium (+ a referral link, for
 * partners in REFERRAL_LINK_PARTNER_IDS) exactly as if they'd signed up
 * through the ?source= flow — then marks the registration provisioned.
 * Safe to call on every signup/session-load; no-ops when there's no pending row.
 */
export async function applyPendingPartnerRegistrations(
  supabase: SupabaseClient,
  userId: string,
  email: string | null | undefined,
) {
  const normalizedEmail = normalizeText(email);
  if (!normalizedEmail) return;

  const { data: pending, error } = await supabase
    .from('partner_registrations')
    .select('id, partner_id')
    .ilike('email', normalizedEmail)
    .eq('status', 'pending');

  if (error) {
    console.error('[partner-referrals] applyPendingPartnerRegistrations lookup failed:', error.message);
    return;
  }
  if (!pending || pending.length === 0) return;

  for (const registration of pending) {
    const partnerId = String(registration.partner_id);

    const { error: grantError } = await supabase.rpc('grant_institutional_access', {
      p_user_id: userId,
      p_institution: partnerId,
      p_access_tier: 'premium',
    });
    if (grantError) {
      console.error('[partner-referrals] grant_institutional_access (registration) failed:', grantError.message);
      continue;
    }

    let referralLink: string | null = null;
    if (REFERRAL_LINK_PARTNER_IDS.has(partnerId)) {
      const referral = await createPartnerReferralLink(supabase, userId);
      referralLink = referral?.referralLink ?? null;
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('institution_badge')
      .eq('id', userId)
      .maybeSingle();
    if (!profile?.institution_badge) {
      const { error: badgeError } = await supabase
        .from('profiles')
        .update({ institution_badge: partnerId, updated_at: new Date().toISOString() })
        .eq('id', userId);
      if (badgeError) {
        console.error('[partner-referrals] institution_badge update failed:', badgeError.message);
      }
    }

    await supabase
      .from('partner_registrations')
      .update({ status: 'provisioned', provisioned_user_id: userId, provisioned_at: new Date().toISOString() })
      .eq('id', registration.id);

    const { data: accessRow } = await supabase
      .from('institutional_access')
      .select('expires_at')
      .eq('user_id', userId)
      .eq('institution', partnerId)
      .maybeSingle();

    await sendInstitutionalWelcomeEmail(partnerId, normalizedEmail, accessRow?.expires_at ?? null, referralLink);
  }
}

export async function processPartnerAttribution(
  supabase: SupabaseClient,
  input: PartnerAttributionInput,
) {
  const metadata = input.metadata ?? {};
  const referralCode = normalizeText(input.referralCode) || getReferralCodeFromMetadata(metadata);
  const source = normalizeText(input.source) || getSignupSourceFromMetadata(metadata);
  const fanPageCreatorId = input.fanPageCreatorId?.trim() || null;

  // Email-matched partner pre-registrations (e.g. Logic Church) — independent
  // of the ?source=/?ref= cookie flow used by Sound Academy / Abbey Road.
  await applyPendingPartnerRegistrations(supabase, input.userId, input.email);

  if (referralCode || fanPageCreatorId) {
    // Prefer RPC (stamps profiles.referred_by_code + referral_signups when partner exists).
    // Explicit referralCode always takes priority — the RPC only falls back to
    // fanPageCreatorId (and only credits it if that creator is a designated Partner)
    // when referralCode is absent, so a signup is never double-attributed.
    const { error } = await supabase.rpc('record_referral_signup', {
      p_referred_user_id: input.userId,
      p_referral_code: referralCode,
      p_fan_page_creator_id: fanPageCreatorId,
    });
    if (error) {
      console.error('[partner-referrals] record_referral_signup failed:', error.message);
      // Fallback: still stamp the profile so attribution is not lost if RPC is outdated.
      const { error: profileError } = await supabase
        .from('profiles')
        .update({
          referred_by_code: referralCode,
          updated_at: new Date().toISOString(),
        })
        .eq('id', input.userId)
        .is('referred_by_code', null);
      if (profileError) {
        console.error('[partner-referrals] profiles.referred_by_code fallback failed:', profileError.message);
      }
    }
  }

  if (isInstitutionalSource(source)) {
    const eligible = await isEligibleForFirstInstitutionalGrant(supabase, input.userId, source, input.createdAt);
    if (!eligible) {
      return;
    }

    const { error } = await supabase.rpc('grant_institutional_access', {
      p_user_id: input.userId,
      p_institution: source,
      p_access_tier: 'premium',
    });
    if (error) {
      console.error('[partner-referrals] grant_institutional_access failed:', error.message);
      return;
    }

    const { data } = await supabase
      .from('institutional_access')
      .select('expires_at')
      .eq('user_id', input.userId)
      .eq('institution', source)
      .maybeSingle();

    await sendInstitutionalWelcomeEmail(source, input.email, data?.expires_at ?? null);
  }
}

export async function processPartnerAttributionForAuthUser(
  supabase: SupabaseClient,
  user: Pick<User, 'id' | 'email' | 'user_metadata' | 'created_at'>,
  fallback?: { referralCode?: string | null; source?: string | null; fanPageCreatorId?: string | null },
) {
  await processPartnerAttribution(supabase, {
    userId: user.id,
    email: user.email,
    metadata: user.user_metadata as Record<string, unknown>,
    createdAt: user.created_at,
    referralCode: fallback?.referralCode,
    source: fallback?.source,
    fanPageCreatorId: fallback?.fanPageCreatorId,
  });
}

/**
 * Server-side only. Validates an institutional Premium claim:
 *  - the institution must be on the INSTITUTIONAL_SOURCES allowlist
 *  - it must be the source recorded on the user's own auth metadata at signup
 *  - if the client names an institution, it must match that source
 * Returns the institution to grant, or a reason it was refused.
 */
export function resolveInstitutionalClaim(input: {
  metadataSource: string | null | undefined;
  requestedInstitution?: string | null;
}): { institution: string } | { refused: 'not_allowlisted' | 'institution_mismatch' } {
  const source = normalizeText(input.metadataSource);
  const requested = normalizeText(input.requestedInstitution ?? null);
  if (!isInstitutionalSource(source)) return { refused: 'not_allowlisted' };
  if (requested && requested !== source) return { refused: 'institution_mismatch' };
  return { institution: source };
}

/**
 * First institutional Premium grant for a just-signed-up user, performed with
 * the SERVICE client (grant_institutional_access is service_role only).
 * Replaces the old browser-side ensureInstitutionalPremiumAccess(), which
 * called the RPC with the user's own client and re-granted a fresh year on
 * every login with no time window.
 */
export async function claimFirstInstitutionalGrant(
  service: SupabaseClient,
  user: Pick<User, 'id' | 'email' | 'user_metadata' | 'created_at'>,
  requestedInstitution?: string | null,
): Promise<{ granted: boolean; reason?: string }> {
  const claim = resolveInstitutionalClaim({
    metadataSource: getSignupSourceFromMetadata(user.user_metadata as Record<string, unknown>),
    requestedInstitution,
  });
  if ('refused' in claim) return { granted: false, reason: claim.refused };

  const eligible = await isEligibleForFirstInstitutionalGrant(service, user.id, claim.institution, user.created_at);
  if (!eligible) return { granted: false, reason: 'not_eligible' };

  const { error } = await service.rpc('grant_institutional_access', {
    p_user_id: user.id,
    p_institution: claim.institution,
    p_access_tier: 'premium',
  });
  if (error) {
    console.error('[partner-referrals] claimFirstInstitutionalGrant failed:', error.message);
    return { granted: false, reason: 'grant_failed' };
  }

  const { data } = await service
    .from('institutional_access')
    .select('expires_at')
    .eq('user_id', user.id)
    .eq('institution', claim.institution)
    .maybeSingle();
  await sendInstitutionalWelcomeEmail(claim.institution, user.email, data?.expires_at ?? null);
  return { granted: true };
}

export async function recordReferralConversion(
  supabase: SupabaseClient,
  userId: string,
  subscriptionTier: string,
  monthlyValue = monthlyValueForSubscriptionTier(subscriptionTier),
) {
  if (!userId || !monthlyValue) return;

  const { error } = await supabase.rpc('record_referral_conversion', {
    p_referred_user_id: userId,
    p_subscription_tier: subscriptionTier,
    p_monthly_value: monthlyValue,
  });

  if (error) {
    console.error('[partner-referrals] record_referral_conversion failed:', error.message);
  }
}
