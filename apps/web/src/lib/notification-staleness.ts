/**
 * A queued push notification (event announcement, track-release nudge, etc.)
 * that's sat unsent past this cutoff is no longer accurate to send -- the
 * event may have passed, "just dropped" is no longer true. Cancel it
 * instead of sending it late.
 */
export const NOTIFICATION_STALE_CUTOFF_HOURS = 72;

export function isNotificationStale(
  scheduledForIso: string,
  now: Date = new Date(),
  cutoffHours: number = NOTIFICATION_STALE_CUTOFF_HOURS,
): boolean {
  const scheduledMs = new Date(scheduledForIso).getTime();
  if (!Number.isFinite(scheduledMs)) return false; // malformed date -- don't block sending over a parse issue
  const ageMs = now.getTime() - scheduledMs;
  return ageMs > cutoffHours * 60 * 60 * 1000;
}
