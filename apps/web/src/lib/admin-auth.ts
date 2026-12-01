import type { NextRequest } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseRouteAuth } from '@/src/lib/api-auth';
import { logAdminAccess } from '@/src/lib/admin-access-log';

// Type-only imports above on purpose: api-auth.ts pulls in @supabase/ssr +
// next/headers, and src/lib/supabase.ts pulls in @supabase/auth-helpers-nextjs
// -- both hang when imported standalone outside a real Next.js server (same
// issue as grace-period-service.ts / tip-room-stats.ts elsewhere in this
// codebase). The real functions are lazily imported below, only when a test
// hasn't injected a replacement, so this module stays importable (and its
// pure logic testable) on its own.
type GetSupabaseRouteClientFn = (request: NextRequest, requireAuth?: boolean) => Promise<SupabaseRouteAuth>;
type CreateServiceClientFn = () => SupabaseClient<any>;

const DEFAULT_ADMIN_ROLES = ['admin', 'super_admin', 'moderator'] as const;

export type AdminCheckResult =
  | { ok: true; userId: string; serviceClient: SupabaseClient<any>; isProductViewerOnly: boolean }
  | { ok: false; status: number; error: string };

/** Narrows failed admin checks (use instead of `if (!r.ok)` — negation often does not narrow). */
export function isAdminAccessDenied(
  r: AdminCheckResult
): r is { ok: false; status: number; error: string } {
  return r.ok === false;
}

export type RequireAdminDeps = {
  getSupabaseRouteClientFn?: GetSupabaseRouteClientFn;
  createServiceClientFn?: CreateServiceClientFn;
};

export async function requireAdmin(
  request: NextRequest,
  allowedRoles: readonly string[] = DEFAULT_ADMIN_ROLES,
  deps: RequireAdminDeps = {}
): Promise<AdminCheckResult> {
  const resolveRouteClient =
    deps.getSupabaseRouteClientFn ?? (await import('@/src/lib/api-auth')).getSupabaseRouteClient;
  const resolveServiceClient =
    deps.createServiceClientFn ?? (await import('@/src/lib/supabase')).createServiceClient;

  const { user, error: authError } = await resolveRouteClient(request, true);

  if (authError || !user) {
    return { ok: false as const, status: 401, error: 'Unauthorized' };
  }

  const serviceClient = resolveServiceClient();

  const { data: profile } = await serviceClient
    .from('profiles')
    .select('role, is_admin')
    .eq('id', user.id)
    .maybeSingle();

  if (profile?.is_admin === true) {
    return { ok: true as const, userId: user.id, serviceClient, isProductViewerOnly: false };
  }

  if (profile?.role && allowedRoles.includes(profile.role)) {
    return {
      ok: true as const,
      userId: user.id,
      serviceClient,
      isProductViewerOnly: profile.role === 'product_viewer',
    };
  }

  const { data: userRole } = await serviceClient
    .from('user_roles')
    .select('role')
    .eq('user_id', user.id)
    .maybeSingle();

  if (userRole?.role && allowedRoles.includes(userRole.role)) {
    return {
      ok: true as const,
      userId: user.id,
      serviceClient,
      isProductViewerOnly: userRole.role === 'product_viewer',
    };
  }

  return { ok: false as const, status: 403, error: 'Forbidden - Admin access required' };
}

/**
 * product_viewer v1. A SEPARATE, explicitly opt-in function -- never added
 * to DEFAULT_ADMIN_ROLES or requireAdmin's own default allow-list, so
 * every existing admin route (which all call requireAdmin() with no
 * arguments) is completely unaffected by this role's existence and stays
 * closed to it with zero changes. Only call this from the specific routes
 * approved for product_viewer access.
 *
 * Logs every successful access (who, page, when) to admin_access_log --
 * baked into the gate itself, not left to each route to remember to call
 * separately. A logging failure never blocks the page.
 */
export const PRODUCT_VIEWER_ROLES = [...DEFAULT_ADMIN_ROLES, 'product_viewer'] as const;

export async function requireAdminOrProductViewer(
  request: NextRequest,
  page: string,
  deps: RequireAdminDeps = {}
): Promise<AdminCheckResult> {
  const result = await requireAdmin(request, PRODUCT_VIEWER_ROLES, deps);
  if (result.ok) {
    await logAdminAccess(result.serviceClient, result.userId, page).catch((error) => {
      console.error('[requireAdminOrProductViewer] access log failed:', error);
    });
  }
  return result;
}
