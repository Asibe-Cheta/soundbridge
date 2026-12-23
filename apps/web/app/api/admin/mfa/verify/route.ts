/**
 * POST /api/admin/mfa/verify  { code, action?, factorId? }
 *
 * Checks an authenticator code with Supabase for the signed-in admin, records the result, and
 * returns the upgraded (code-checked, aal2) session for the browser to use. Every admin code goes
 * through here, so the server knows exactly when this session last entered one.
 * Rules: src/lib/admin-mfa-actions.ts. Codes are never logged or stored.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied, PRODUCT_VIEWER_ROLES } from '@/src/lib/admin-auth';
import { verifyAdminCode } from '@/src/lib/admin-mfa-actions';
import { authAsUser } from '@/src/lib/supabase-auth-as-user';

export async function POST(request: NextRequest) {
  // Reachable before a code is entered (that is its job). Product viewers enter codes too.
  const admin = await requireAdmin(request, PRODUCT_VIEWER_ROLES, { allowWithoutCode: true });
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }
  const body = await request.json().catch(() => ({}));
  const result = await verifyAdminCode(admin, body ?? {}, authAsUser);
  return NextResponse.json(result.body, { status: result.status });
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
