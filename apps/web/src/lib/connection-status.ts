import type { SupabaseClient } from '@supabase/supabase-js';

export type ConnectionState =
  | { state: 'self' }
  | { state: 'connected' }
  | { state: 'pending_sent'; request_id: string }
  | { state: 'pending_received'; request_id: string }
  | { state: 'none' };

/**
 * Where `me` stands with `otherId`, for the Connect button.
 * Connected = following each other (the same rule as "Your connections").
 * A pending request either way wins over everything except connected.
 */
export async function getConnectionState(
  supabase: SupabaseClient<any>,
  me: string,
  otherId: string,
): Promise<ConnectionState> {
  if (me === otherId) return { state: 'self' };

  const [followsRes, requestRes] = await Promise.all([
    supabase
      .from('follows')
      .select('follower_id, following_id')
      .or(`and(follower_id.eq.${me},following_id.eq.${otherId}),and(follower_id.eq.${otherId},following_id.eq.${me})`),
    supabase
      .from('connection_requests')
      .select('id, requester_id, recipient_id')
      .eq('status', 'pending')
      .or(`and(requester_id.eq.${me},recipient_id.eq.${otherId}),and(requester_id.eq.${otherId},recipient_id.eq.${me})`)
      .order('created_at', { ascending: false })
      .limit(1),
  ]);
  if (followsRes.error) throw followsRes.error;
  if (requestRes.error) throw requestRes.error;

  const rows = followsRes.data ?? [];
  const iFollow = rows.some((r) => r.follower_id === me && r.following_id === otherId);
  const theyFollow = rows.some((r) => r.follower_id === otherId && r.following_id === me);
  if (iFollow && theyFollow) return { state: 'connected' };

  const pending = requestRes.data?.[0];
  if (pending) {
    return pending.requester_id === me
      ? { state: 'pending_sent', request_id: pending.id }
      : { state: 'pending_received', request_id: pending.id };
  }
  return { state: 'none' };
}

/** Badge text: exact up to 20, then "20+". Nothing when zero. */
export function badgeLabel(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return count > 20 ? '20+' : String(Math.floor(count));
}
