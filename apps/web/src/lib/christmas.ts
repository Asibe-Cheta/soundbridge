/**
 * Christmas 2026 website touch: date window and where it may show.
 * After CHRISTMAS_WINDOW.end nothing renders and the snow code is never downloaded,
 * so no release is needed to switch it off.
 */

export const CHRISTMAS_WINDOW = { start: '2026-12-24', end: '2027-01-02' } as const; // both inclusive

export const CHRISTMAS_GREETING = {
  title: 'The bells are ringing',
  body: "The choirs are singing. Merry Christmas! In 2027 we're on the road to 100,000 users, and you're on it. Justice",
} as const;

export const SNOW_OFF_KEY = 'sb-snow-off';
export const GREETING_SEEN_KEY = 'sb-christmas-2026-greeting-seen';

/** The visitor's own calendar date (YYYY-MM-DD), so the window follows their time zone. */
export function localDateString(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isInChristmasWindow(now: Date): boolean {
  const today = localDateString(now);
  return today >= CHRISTMAS_WINDOW.start && today <= CHRISTMAS_WINDOW.end;
}

/**
 * No snow where people sign in, pay, tip, see money or run admin: any path whose
 * segment matches one of these words.
 */
const EXCLUDED_SEGMENTS = new Set([
  // sign-in / sign-up
  'login', 'signin', 'sign-in', 'signup', 'sign-up', 'auth', 'forgot-password', 'reset-password', 'verify-email', 'update-password',
  // admin
  'admin', 'internal',
  // money: checkout, tipping, payouts, subscriptions
  'checkout', 'payment', 'payments', 'pay', 'tip', 'tip-success', 'tips', 'wallet', 'payout', 'payouts', 'withdraw',
  'subscription', 'subscriptions', 'billing', 'pricing', 'upgrade', 'founding-member', 'dashboard', 'purchase', 'purchases', 'tickets',
]);

export function isSnowExcludedPath(pathname: string | null | undefined): boolean {
  const segments = (pathname ?? '/').toLowerCase().split('?')[0].split('/').filter(Boolean);
  if (segments.some((s) => EXCLUDED_SEGMENTS.has(s))) return true;
  // A single event's page is where tickets are bought (the events list is fine).
  if (segments[0] === 'events' && segments.length >= 2) return true;
  return false;
}

export function shouldShowSnow(o: { now: Date; pathname: string | null | undefined; reducedMotion: boolean; snowOff: boolean }): boolean {
  return isInChristmasWindow(o.now) && !o.reducedMotion && !o.snowOff && !isSnowExcludedPath(o.pathname);
}

/** Greeting: once per browser, on the home or feed page only. */
export function shouldShowGreeting(o: { now: Date; pathname: string | null | undefined; seen: boolean }): boolean {
  const path = (o.pathname ?? '/').split('?')[0].replace(/\/+$/, '') || '/';
  return isInChristmasWindow(o.now) && !o.seen && (path === '/' || path === '/feed');
}

export function flakeCount(viewportWidth: number): number {
  return viewportWidth < 768 ? 20 : 40;
}
