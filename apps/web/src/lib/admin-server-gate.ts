import { requireAdmin, PRODUCT_VIEWER_ROLES, type RequireAdminDeps } from '@/src/lib/admin-auth';

export type AdminGateResult =
  | { ok: true; isProductViewerOnly: boolean }
  | { ok: false; reason: 'unauthenticated' | 'forbidden' };

/**
 * Server-side role gate for the /admin/* layout -- NOT a replacement for
 * each data route's own requireAdmin/requireAdminOrProductViewer call,
 * which stay exactly as they are. ProtectedRoute (client-side) only checks
 * "is logged in", so without this, any logged-in user could render the
 * full admin page shell before its data fetches 403. This runs once per
 * admin page render and redirects non-admin, non-product_viewer users away
 * before the shell renders at all.
 *
 * Deliberately does not write to admin_access_log -- that log exists for
 * specific product_viewer-gated data pages (one entry per page visited),
 * and this gate runs identically on every /admin/* page regardless of
 * which one, so logging here would add a duplicate, less specific entry
 * alongside each route's own.
 *
 * getSupabaseServerComponentAuth (api-auth.ts) is lazily imported below,
 * only when a test hasn't injected deps.getSupabaseRouteClientFn -- that
 * module pulls in @supabase/ssr + next/headers, which hangs when imported
 * standalone outside a real Next.js server (the same issue requireAdmin's
 * own comment in admin-auth.ts documents and avoids the same way).
 */
export async function checkAdminServerGate(deps: RequireAdminDeps = {}): Promise<AdminGateResult> {
  const getSupabaseRouteClientFn =
    deps.getSupabaseRouteClientFn ??
    (async () => (await import('@/src/lib/api-auth')).getSupabaseServerComponentAuth());

  const result = await requireAdmin({} as never, PRODUCT_VIEWER_ROLES, {
    ...deps,
    getSupabaseRouteClientFn,
  });

  if (!result.ok) {
    return { ok: false, reason: result.status === 401 ? 'unauthenticated' : 'forbidden' };
  }
  return { ok: true, isProductViewerOnly: result.isProductViewerOnly };
}
