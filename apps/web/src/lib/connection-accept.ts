import type { SupabaseClient } from '@supabase/supabase-js';

export type LinkResult =
  | { ok: true; connection: { id: string; connected_at: string | null } }
  | { ok: false; reason: 'blocked' | 'failed'; error?: unknown };

/**
 * Writes for an accepted connection request. Call ONLY after the route has checked, with the
 * signed-in user's own client, that this user is the request's recipient and it is still pending.
 *
 * Uses the service client because:
 *  - `connections` has no insert rule for signed-in users (row security blocks it), and
 *  - the requester → recipient follow is the other person's follow, which their own rule blocks.
 *
 * Both writes are safe to repeat: an existing connection row is reused (never un-blocked) and
 * existing follows are left as they are. So if anything fails, the request stays pending and
 * accepting again finishes the job.
 */
export async function linkAcceptedConnection(
  service: SupabaseClient<any>,
  requesterId: string,
  recipientId: string,
): Promise<LinkResult> {
  const [userId1, userId2] = requesterId < recipientId ? [requesterId, recipientId] : [recipientId, requesterId];

  const { data: existing, error: existingError } = await service
    .from('connections')
    .select('id, status, connected_at')
    .eq('user_id', userId1)
    .eq('connected_user_id', userId2)
    .maybeSingle();
  if (existingError) return { ok: false, reason: 'failed', error: existingError };
  if (existing?.status === 'blocked') return { ok: false, reason: 'blocked' };

  let connection = existing as { id: string; connected_at: string | null } | null;
  if (!connection) {
    const { data: inserted, error: insertError } = await service
      .from('connections')
      .insert({ user_id: userId1, connected_user_id: userId2, status: 'connected', connected_at: new Date().toISOString() })
      .select('id, connected_at')
      .single();
    if (insertError || !inserted) return { ok: false, reason: 'failed', error: insertError };
    connection = inserted;
  }

  // Being connected means following each other.
  const { error: followError } = await service
    .from('follows')
    .upsert(
      [
        { follower_id: requesterId, following_id: recipientId },
        { follower_id: recipientId, following_id: requesterId },
      ],
      { onConflict: 'follower_id,following_id', ignoreDuplicates: true },
    );
  if (followError) return { ok: false, reason: 'failed', error: followError };

  return { ok: true, connection };
}

type FollowRow = { follower_id: string; following_id: string; created_at: string };

/**
 * People who follow `userId` AND whom `userId` follows. `connected_at` is when the second of
 * the two follows happened (when they became mutual).
 */
export function mutualFollows(userId: string, rows: FollowRow[]): Map<string, { connected_at: string }> {
  const iFollow = new Map<string, string>();
  const followsMe = new Map<string, string>();
  for (const row of rows) {
    if (row.follower_id === userId && row.following_id !== userId) iFollow.set(row.following_id, row.created_at);
    else if (row.following_id === userId && row.follower_id !== userId) followsMe.set(row.follower_id, row.created_at);
  }
  const mutual: Array<[string, { connected_at: string }]> = [];
  for (const [otherId, mine] of iFollow) {
    const theirs = followsMe.get(otherId);
    if (!theirs) continue;
    const later = new Date(mine).getTime() >= new Date(theirs).getTime() ? mine : theirs;
    mutual.push([otherId, { connected_at: later }]);
  }
  // Newest connections first, as before.
  mutual.sort((a, b) => new Date(b[1].connected_at).getTime() - new Date(a[1].connected_at).getTime());
  return new Map(mutual);
}
