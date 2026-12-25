/**
 * One-off Christmas 2026 push. Pure planning logic (who, when, why excluded); the runner is
 * scripts/christmas-push-2026.ts. Recipients: valid Expo token AND not opted out of
 * notifications (notification_preferences.enabled === false). There is no marketing or
 * announcement category, so the general "Notifications" switch is the one that applies,
 * the same as the existing one-off campaigns.
 *
 * Timing: we store a country for most users but no time zone, so each user is sent at
 * 10:00 on 25 Dec 2026 in their country's main time zone. No country, or one not listed,
 * falls back to 10:00 Africa/Lagos.
 */

export const CHRISTMAS_PUSH = {
  campaignId: 'christmas-2026',
  /** notifications.dedupe_key: unique per user, so a second insert (and send) is impossible. */
  dedupeKey: 'christmas-2026-push',
  title: 'The bells are ringing',
  body: "The choirs are singing. Merry Christmas! In 2027 we're on the road to 100,000 users, and you're on it. Justice",
  localDate: '2026-12-25',
  localHour: 10,
  fallbackZone: 'Africa/Lagos',
} as const;

/** Countries we have users in (as stored in profiles.country) → main time zone. */
export const COUNTRY_ZONES: Record<string, string> = {
  nigeria: 'Africa/Lagos',
  cameroon: 'Africa/Lagos',
  ghana: 'Africa/Accra',
  'south africa': 'Africa/Johannesburg',
  'united kingdom': 'Europe/London',
  uk: 'Europe/London',
  portugal: 'Europe/Lisbon',
  spain: 'Europe/Madrid',
  france: 'Europe/Paris',
  croatia: 'Europe/Zagreb',
  poland: 'Europe/Warsaw',
  denmark: 'Europe/Copenhagen',
  'united states': 'America/New_York',
  canada: 'America/Toronto',
  mexico: 'America/Mexico_City',
  ecuador: 'America/Guayaquil',
  argentina: 'America/Argentina/Buenos_Aires',
  japan: 'Asia/Tokyo',
  australia: 'Australia/Sydney',
};

export function zoneForCountry(country: string | null | undefined): { zone: string; mapped: boolean } {
  const key = (country ?? '').trim().toLowerCase();
  const zone = key ? COUNTRY_ZONES[key] : undefined;
  return zone ? { zone, mapped: true } : { zone: CHRISTMAS_PUSH.fallbackZone, mapped: false };
}

/** Offset (ms) of `zone` from UTC at instant `at`. */
function zoneOffsetMs(zone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The UTC instant of `hour`:00 on `date` (YYYY-MM-DD) in `zone`. */
export function localTimeToUtc(date: string, hour: number, zone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, 0, 0);
  const first = guess - zoneOffsetMs(zone, new Date(guess));
  // Second pass settles DST edges.
  return new Date(guess - zoneOffsetMs(zone, new Date(first)));
}

/** End of 25 Dec in `zone`: never send a Christmas greeting on the 26th. */
export function lastSendTimeUtc(zone: string): Date {
  return new Date(localTimeToUtc(CHRISTMAS_PUSH.localDate, 0, zone).getTime() + 24 * 3600 * 1000);
}

export type Candidate = {
  userId: string;
  token: string | null;
  country: string | null;
  deleted: boolean;
  optedOut: boolean;
  alreadySent: boolean;
};

export type ExclusionReason =
  | 'no_push_token'
  | 'invalid_push_token'
  | 'deleted_account'
  | 'opted_out'
  | 'duplicate_device'
  | 'already_sent';

export type PlannedSend = { userId: string; token: string; zone: string; sendAtUtc: Date; lastAtUtc: Date; countryMapped: boolean };

export function planSends(
  candidates: Candidate[],
  isValidToken: (t: string) => boolean,
): { planned: PlannedSend[]; excluded: Record<ExclusionReason, number> } {
  const excluded: Record<ExclusionReason, number> = {
    no_push_token: 0, invalid_push_token: 0, deleted_account: 0, opted_out: 0, duplicate_device: 0, already_sent: 0,
  };
  // A device already greeted through any account stays greeted (one phone, two accounts).
  const seenTokens = new Set(candidates.filter((c) => c.alreadySent && c.token).map((c) => c.token as string));
  const planned: PlannedSend[] = [];
  for (const c of candidates) {
    if (c.alreadySent) { excluded.already_sent++; continue; }
    if (!c.token) { excluded.no_push_token++; continue; }
    if (!isValidToken(c.token)) { excluded.invalid_push_token++; continue; }
    if (c.deleted) { excluded.deleted_account++; continue; }
    if (c.optedOut) { excluded.opted_out++; continue; }
    if (seenTokens.has(c.token)) { excluded.duplicate_device++; continue; }
    seenTokens.add(c.token);
    const { zone, mapped } = zoneForCountry(c.country);
    planned.push({
      userId: c.userId, token: c.token, zone, countryMapped: mapped,
      sendAtUtc: localTimeToUtc(CHRISTMAS_PUSH.localDate, CHRISTMAS_PUSH.localHour, zone),
      lastAtUtc: lastSendTimeUtc(zone),
    });
  }
  return { planned, excluded };
}

/** Due now: their 10:00 has passed and it's still 25 Dec for them. */
export function dueNow(planned: PlannedSend[], now: Date): PlannedSend[] {
  return planned.filter((p) => p.sendAtUtc.getTime() <= now.getTime() && now.getTime() < p.lastAtUtc.getTime());
}

export function pushMessage(token: string) {
  const deepLink = `soundbridge://campaigns/${CHRISTMAS_PUSH.campaignId}`;
  return {
    to: token,
    sound: 'default' as const,
    title: CHRISTMAS_PUSH.title,
    body: CHRISTMAS_PUSH.body,
    // Unknown campaign ids open the Feed in the app (DeepLinkingService 'campaign' → Feed).
    data: { type: 'campaign', campaignId: CHRISTMAS_PUSH.campaignId, deepLink, url: deepLink },
  };
}
