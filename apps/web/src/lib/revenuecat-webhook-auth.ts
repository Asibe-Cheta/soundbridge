import { timingSafeEqual } from 'node:crypto';

/**
 * RevenueCat webhook authorization, fail-closed.
 *
 * RevenueCat sends the exact "Authorization header value" configured in its
 * dashboard. We accept it with or without a "Bearer " prefix on either side
 * (the dashboard value and the env value have both been stored both ways).
 *
 * Returns false when the secret is not configured: an unconfigured secret
 * must never mean "accept everything".
 */
export function isRevenueCatWebhookAuthorized(
  authorizationHeader: string | null | undefined,
  configuredSecret: string | null | undefined,
): boolean {
  const secret = stripBearer(configuredSecret);
  const provided = stripBearer(authorizationHeader);
  if (!secret || !provided) return false;

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * The one RevenueCat webhook secret, used by BOTH /api/webhooks/revenuecat and the
 * legacy RevenueCat branch of /api/webhooks/subscription, so the two can't disagree.
 * REVENUECAT_WEBHOOK_SECRET is deliberately no longer read.
 */
export function getRevenueCatWebhookSecret(): string | null {
  return process.env.REVENUECAT_WEBHOOK_AUTHORIZATION?.trim() || null;
}

function stripBearer(value: string | null | undefined): string {
  const v = String(value ?? '').trim();
  return v.toLowerCase().startsWith('bearer ') ? v.slice(7).trim() : v;
}
