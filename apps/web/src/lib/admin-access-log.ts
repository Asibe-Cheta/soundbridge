import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Records who viewed a product_viewer-gated admin page, and when.
 * Fire-and-forget by design -- a logging failure must never block the page
 * itself from loading, so callers should not await this on the critical
 * path (requireAdminOrProductViewer already catches and swallows errors).
 */
export async function logAdminAccess(
  serviceClient: SupabaseClient<any>,
  userId: string,
  page: string,
): Promise<void> {
  const { error } = await serviceClient.from('admin_access_log').insert({ user_id: userId, page });
  if (error) {
    console.error('[admin-access-log] failed to record access:', error.message);
  }
}
