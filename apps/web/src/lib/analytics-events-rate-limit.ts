import type { SupabaseClient } from '@supabase/supabase-js';

const DEFAULT_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const DEFAULT_MAX = 300; // a single request already caps at 200 events; this bounds repeated requests

export type RateLimitResult = { allowed: true } | { allowed: false };

/**
 * Counts this user's own analytics_events rows inserted in the last window,
 * using the row's own created_at (server-set at insert time, not the
 * client-supplied client_timestamp, which a client could set to anything)
 * so the window can't be gamed. Reuses the existing table rather than
 * adding a dedicated one -- there's no anon/IP axis here the way
 * survey-rate-limit.ts needs, just one authenticated user id.
 */
export async function checkAnalyticsEventsRateLimit(
  service: SupabaseClient<any>,
  userId: string,
  limits: { windowMs?: number; max?: number } = {},
): Promise<RateLimitResult> {
  const windowMs = limits.windowMs ?? DEFAULT_WINDOW_MS;
  const max = limits.max ?? DEFAULT_MAX;
  const since = new Date(Date.now() - windowMs).toISOString();

  const { count, error } = await service
    .from('analytics_events')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', since);

  if (error) {
    console.error('[analytics-events-rate-limit] check failed:', error.message);
    return { allowed: true }; // fail open -- a rate-limit check failure must never block real events
  }

  return (count ?? 0) >= max ? { allowed: false } : { allowed: true };
}
