import type { SupabaseClient } from '@supabase/supabase-js';

export const DELETION_RETENTION_DAYS = 14;

export type DeletionResult =
  | { status: 'processed' }
  | { status: 'needs_review'; reasons: string[] }
  | { status: 'failed'; error: string };

/**
 * Finishes one deletion request: anonymises the account, removes the login and
 * email, then marks the request processed. Safe to repeat, so a request that
 * fails part way stays pending and is retried on the next run.
 */
export async function processDeletionRequest(
  service: SupabaseClient,
  request: { id: string; user_id: string },
): Promise<DeletionResult> {
  const { data: reasons, error: anonymizeError } = await service.rpc('anonymize_deleted_account', {
    p_user_id: request.user_id,
  });
  if (anonymizeError) return { status: 'failed', error: anonymizeError.message };
  if (Array.isArray(reasons) && reasons.length > 0) return { status: 'needs_review', reasons };

  // Soft delete: removes the email and sign-in for good but keeps the row that
  // payment records point to.
  const { error: authError } = await service.auth.admin.deleteUser(request.user_id, true);
  if (authError && authError.status !== 404) return { status: 'failed', error: authError.message };

  const { error: updateError } = await service
    .from('account_deletion_requests')
    .update({
      status: 'processed',
      processed_at: new Date().toISOString(),
      detail: null,
      requested_by_ip: null,
    })
    .eq('id', request.id);
  if (updateError) return { status: 'failed', error: updateError.message };
  return { status: 'processed' };
}

/** Daily job: finishes every pending request whose 14-day window is over. */
export async function processDueDeletionRequests(service: SupabaseClient, now = new Date()) {
  const cutoff = new Date(now.getTime() - DELETION_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await service
    .from('account_deletion_requests')
    .select('id, user_id')
    .eq('status', 'pending')
    .lte('created_at', cutoff)
    .order('created_at')
    .limit(50);
  if (error) throw new Error(error.message);

  const summary = { processed: 0, needs_review: 0, failed: 0 };
  for (const request of (data ?? []) as { id: string; user_id: string }[]) {
    // One bad account must not stop the others
    const result = await processDeletionRequest(service, request).catch(
      (error: unknown): DeletionResult => ({ status: 'failed', error: error instanceof Error ? error.message : String(error) }),
    );
    summary[result.status] += 1;
    if (result.status === 'needs_review') {
      console.warn('[account-deletion] needs review', request.id, result.reasons.join(', '));
    } else if (result.status === 'failed') {
      console.error('[account-deletion] failed', request.id, result.error);
    }
  }
  return summary;
}
