/**
 * F-2: admin actions the mobile app used to do straight against the database. Now they go through the
 * web admin API (requireAdmin, and the admin code when ADMIN_MFA_ENFORCED is on), so the database rules
 * that let an admin account write directly can be removed later.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type ActionReply = { status: number; body: Record<string, unknown> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DELETE /api/admin/curated-opportunities?id= */
export async function deleteCuratedOpportunity(service: SupabaseClient<any>, id: string | null): Promise<ActionReply> {
  if (!id || !UUID.test(id)) return { status: 400, body: { error: 'A valid opportunity id is required.' } };
  const { data, error } = await service.from('curated_opportunities').delete().eq('id', id).select('id');
  if (error) return { status: 500, body: { error: 'Could not delete the opportunity. Please try again.' } };
  if (!data || data.length === 0) return { status: 404, body: { error: 'Opportunity not found.' } };
  return { status: 200, body: { success: true } };
}

/**
 * POST /api/admin/live-sessions/[id]/end. Same effect as the app's old adminEndLiveSession: status 'ended',
 * end_time now, and every participant still in the session marked as left.
 */
export async function endLiveSessionAsAdmin(
  service: SupabaseClient<any>,
  id: string | null,
  now: Date = new Date(),
): Promise<ActionReply> {
  if (!id || !UUID.test(id)) return { status: 400, body: { error: 'A valid session id is required.' } };
  const { data: session, error: findError } = await service.from('live_sessions').select('id, status').eq('id', id).maybeSingle();
  if (findError) return { status: 500, body: { error: 'Could not load the session. Please try again.' } };
  if (!session) return { status: 404, body: { error: 'Session not found.' } };
  if (session.status === 'ended' || session.status === 'cancelled') {
    return { status: 200, body: { success: true, alreadyEnded: true } };
  }

  const at = now.toISOString();
  const { error: updateError } = await service
    .from('live_sessions')
    .update({ status: 'ended', end_time: at })
    .eq('id', id)
    .in('status', ['scheduled', 'live']);
  if (updateError) return { status: 500, body: { error: 'Could not end the session. Please try again.' } };

  const { error: participantsError } = await service
    .from('live_session_participants')
    .update({ left_at: at })
    .eq('session_id', id)
    .is('left_at', null);
  if (participantsError) console.warn('[admin] live session ended, but participants not updated:', id, participantsError.message);

  return { status: 200, body: { success: true } };
}
