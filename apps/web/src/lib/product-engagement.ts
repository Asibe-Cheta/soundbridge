import type { SupabaseClient } from '@supabase/supabase-js';

export type DayCount = { date: string; count: number };

export type EngagementSummary = {
  uploadsPerDay: DayCount[];
  creatorsUploaded: number;
  totalCreators: number;
  followsPerDay: DayCount[];
  listensPerDay: DayCount[];
  ticketCheckInsPerDay: DayCount[];
  completedTipsPerDay: DayCount[];
  activeUsersLast28Days: number;
};

/** Groups a list of timestamps into per-day counts. No identifying fields ever pass through this. */
export function bucketByDay(dates: (string | null | undefined)[]): DayCount[] {
  const counts = new Map<string, number>();
  for (const raw of dates) {
    if (!raw) continue;
    const day = raw.slice(0, 10);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Aggregate-only product engagement counts for /admin/product/engagement.
 * Every query below selects a timestamp (or nothing) and nothing else --
 * no user_id/creator_id/email/name/amount ever leaves this function, by
 * construction, so there is nothing to redact for product_viewer.
 */
export async function buildEngagementSummary(
  service: SupabaseClient<any>,
  options: { sinceDays?: number } = {},
): Promise<EngagementSummary> {
  const sinceDays = options.sinceDays ?? 30;
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000).toISOString();
  const twentyEightDaysAgo = new Date(Date.now() - 28 * 24 * 60 * 60 * 1000).toISOString();

  const [
    uploadsRes,
    uploadedCreatorsRes,
    totalCreatorsRes,
    followsRes,
    listensRes,
    ticketCheckInsRes,
    completedTipsRes,
    activeUsersRes,
  ] = await Promise.all([
    service.from('audio_tracks').select('created_at').is('deleted_at', null).gte('created_at', since),
    service.from('audio_tracks').select('creator_id').is('deleted_at', null),
    service.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'creator'),
    service.from('follows').select('created_at').gte('created_at', since),
    service.from('play_sessions').select('played_at').gte('played_at', since),
    service
      .from('ticket_purchases')
      .select('checked_in_at')
      .eq('checked_in', true)
      .gte('checked_in_at', since),
    service.from('tips').select('created_at').eq('status', 'completed').gte('created_at', since),
    service.from('app_session_log').select('user_id').gte('opened_at', twentyEightDaysAgo),
  ]);

  const uploadedCreatorIds = new Set(
    (uploadedCreatorsRes.data ?? [])
      .map((r: { creator_id: string | null }) => r.creator_id)
      .filter((id: string | null): id is string => Boolean(id)),
  );
  const activeUserIds = new Set((activeUsersRes.data ?? []).map((r: { user_id: string }) => r.user_id));

  return {
    uploadsPerDay: bucketByDay((uploadsRes.data ?? []).map((r: { created_at: string | null }) => r.created_at)),
    creatorsUploaded: uploadedCreatorIds.size,
    totalCreators: totalCreatorsRes.count ?? 0,
    followsPerDay: bucketByDay((followsRes.data ?? []).map((r: { created_at: string | null }) => r.created_at)),
    listensPerDay: bucketByDay((listensRes.data ?? []).map((r: { played_at: string | null }) => r.played_at)),
    ticketCheckInsPerDay: bucketByDay(
      (ticketCheckInsRes.data ?? []).map((r: { checked_in_at: string | null }) => r.checked_in_at),
    ),
    completedTipsPerDay: bucketByDay(
      (completedTipsRes.data ?? []).map((r: { created_at: string | null }) => r.created_at),
    ),
    activeUsersLast28Days: activeUserIds.size,
  };
}
