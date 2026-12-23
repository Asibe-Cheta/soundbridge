import type { NextRequest } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseRouteAuth } from '@/src/lib/api-auth';
import { logAdminAccess } from '@/src/lib/admin-access-log';
import { ADMIN_MFA_ERRORS, hasVerifiedTotpFactor, isAdminMfaEnforced, readCheckedTokenClaims } from '@/src/lib/admin-mfa';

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
  | {
      ok: true;
      userId: string;
      serviceClient: SupabaseClient<any>;
      isProductViewerOnly: boolean;
      /** From the checked sign-in token. Used by requireRecentAdminCode. */
      sessionId: string | null;
      aal: string | null;
      /** The checked access token itself, for the /api/admin/mfa/* routes that talk to Supabase Auth as this user. */
      accessToken: string | null;
    }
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
  /**
   * Only for the few routes an admin needs BEFORE entering a code: /api/admin/me and the
   * /api/admin/mfa/* routes that list authenticators and check codes. Everything else leaves it unset.
   */
  allowWithoutCode?: boolean;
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

  const { user, error: authError, accessToken } = await resolveRouteClient(request, true);

  if (authError || !user) {
    return { ok: false as const, status: 401, error: 'Unauthorized' };
  }

  const serviceClient = resolveServiceClient();
  const claims = { ...readCheckedTokenClaims(accessToken), accessToken: accessToken ?? null };

  const { data: profile } = await serviceClient
    .from('profiles')
    .select('role, is_admin')
    .eq('id', user.id)
    .maybeSingle();

  if (profile?.is_admin === true) {
    return withAdminCode({ ok: true as const, userId: user.id, serviceClient, isProductViewerOnly: false, ...claims }, deps);
  }

  if (profile?.role && allowedRoles.includes(profile.role)) {
    return withAdminCode({
      ok: true as const,
      userId: user.id,
      serviceClient,
      isProductViewerOnly: profile.role === 'product_viewer',
      ...claims,
    }, deps);
  }

  const { data: userRole } = await serviceClient
    .from('user_roles')
    .select('role')
    .eq('user_id', user.id)
    .maybeSingle();

  if (userRole?.role && allowedRoles.includes(userRole.role)) {
    return withAdminCode({
      ok: true as const,
      userId: user.id,
      serviceClient,
      isProductViewerOnly: userRole.role === 'product_viewer',
      ...claims,
    }, deps);
  }

  return { ok: false as const, status: 403, error: 'Forbidden - Admin access required' };
}

/**
 * SB-5. With ADMIN_MFA_ENFORCED off this returns the admin result unchanged. With it on, an admin
 * session that was not checked with an authenticator code (aal2) is refused, everywhere except the
 * few routes that pass allowWithoutCode.
 */
async function withAdminCode(
  result: Extract<AdminCheckResult, { ok: true }>,
  deps: RequireAdminDeps,
): Promise<AdminCheckResult> {
  if (deps.allowWithoutCode) return result;
  const denied = await checkAdminSessionCode(result);
  return denied ?? result;
}

/**
 * The code requirement on its own, for the few admin routes that keep their own role check
 * (moderation queue/review/stats, content-category-migration). Returns null when the request may go
 * on. With ADMIN_MFA_ENFORCED off it returns null straight away, with no database call.
 */
export async function checkAdminSessionCode(admin: {
  userId: string;
  serviceClient: SupabaseClient<any>;
  aal?: string | null;
  accessToken?: string | null;
}): Promise<{ ok: false; status: number; error: string } | null> {
  if (!isAdminMfaEnforced()) return null;
  const aal = admin.aal ?? readCheckedTokenClaims(admin.accessToken).aal;
  if (aal === 'aal2') return null;
  const enrolled = await hasVerifiedTotpFactor(admin.serviceClient, admin.userId);
  return {
    ok: false as const,
    status: 403,
    error: enrolled === false ? ADMIN_MFA_ERRORS.enrolmentRequired : ADMIN_MFA_ERRORS.required,
  };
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
