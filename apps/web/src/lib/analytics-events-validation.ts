/**
 * Server-side validation/sanitisation for POST /api/analytics/events.
 * Pure and framework-free so it's directly unit-testable; the route only
 * wires this to the authenticated user id and the DB insert.
 */

/** category -> allowed actions. Vote campaign events are documented in WEB_TEAM_VOTE_CAMPAIGN.MD. */
const ALLOWED_EVENTS: Record<string, Set<string>> = {
  'User Action': new Set(['vote_notification_tapped', 'vote_now_tapped', 'vote_link_copied', 'vote_link_shared']),
  'Screen View': new Set(['view']),
  Upload: new Set(['started']),
};

/** Every other properties key is dropped, not just unknown top-level fields. */
const ALLOWED_PROPERTY_KEYS = new Set(['pushNumber', 'source']);

const MAX_LABEL_LENGTH = 64;

// Deliberately simple heuristics -- this is a best-effort filter on an
// analytics label/property value, not a validator for a form field. False
// negatives are expected; a false positive just drops one optional string,
// never the whole event.
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_RE = /(\+?\d[\d\s\-().]{6,}\d)/;

export function looksLikeEmailOrPhone(value: string): boolean {
  return EMAIL_RE.test(value) || PHONE_RE.test(value);
}

export function isAllowedEvent(category: unknown, action: unknown): boolean {
  if (typeof category !== 'string' || typeof action !== 'string') return false;
  return ALLOWED_EVENTS[category]?.has(action) ?? false;
}

/** Truncates to MAX_LABEL_LENGTH, then strips (returns null) if it looks like an email or phone number. */
export function sanitizeLabel(label: unknown): string | null {
  if (typeof label !== 'string') return null;
  const trimmed = label.slice(0, MAX_LABEL_LENGTH);
  return looksLikeEmailOrPhone(trimmed) ? null : trimmed;
}

/** Keeps only known keys, and only string values that don't look like an email or phone number. */
export function sanitizeProperties(properties: unknown): Record<string, unknown> {
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return {};
  const out: Record<string, unknown> = {};
  for (const key of ALLOWED_PROPERTY_KEYS) {
    const value = (properties as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (typeof value === 'string' && looksLikeEmailOrPhone(value)) continue;
    out[key] = value;
  }
  return out;
}

export type SanitizedAnalyticsEvent = {
  category: string;
  action: string;
  label: string | null;
  value: number | null;
  properties: Record<string, unknown>;
  client_timestamp: string | null;
};

/**
 * Validates and sanitises one client-supplied event. Returns null if the
 * event should be dropped entirely (not shaped like an event, or its
 * category/action isn't on the allow-list) -- callers filter nulls out of
 * a batch rather than failing the whole request over one bad/unknown event.
 */
export function sanitizeAnalyticsEvent(raw: unknown): SanitizedAnalyticsEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Record<string, unknown>;
  if (!isAllowedEvent(e.category, e.action)) return null;

  return {
    category: e.category as string,
    action: e.action as string,
    label: sanitizeLabel(e.label),
    value: typeof e.value === 'number' ? e.value : null,
    properties: sanitizeProperties(e.properties),
    client_timestamp: typeof e.timestamp === 'string' ? e.timestamp : null,
  };
}
