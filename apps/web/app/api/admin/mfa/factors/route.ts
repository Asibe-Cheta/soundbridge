/**
 * The signed-in admin's own authenticators (Supabase built-in TOTP). Rules: src/lib/admin-mfa-actions.ts.
 * GET     list them, plus whether the switch is on and whether this sign-in has entered a code
 * POST    start adding one: returns the QR code and key; confirm with /api/admin/mfa/verify
 * DELETE  ?id=  remove one (needs a fresh code; the last one cannot be removed while the switch is on)
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied, PRODUCT_VIEWER_ROLES } from '@/src/lib/admin-auth';
import { listAdminFactors, removeAdminFactor, startAdminEnrolment } from '@/src/lib/admin-mfa-actions';
import { authAsUser } from '@/src/lib/supabase-auth-as-user';

// These must work before a code is entered: that is how an admin sees and sets up their codes.
// Adding a second one, and removing any, still need a fresh code (checked inside).
const gate = (request: NextRequest) => requireAdmin(request, PRODUCT_VIEWER_ROLES, { allowWithoutCode: true });

export async function GET(request: NextRequest) {
  const admin = await gate(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });
  const result = await listAdminFactors(admin);
  return NextResponse.json(result.body, { status: result.status });
}

export async function POST(request: NextRequest) {
  const admin = await gate(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });
  const body = await request.json().catch(() => ({}));
  const result = await startAdminEnrolment(admin, body ?? {}, authAsUser);
  return NextResponse.json(result.body, { status: result.status });
}

export async function DELETE(request: NextRequest) {
  const admin = await gate(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });
  const result = await removeAdminFactor(admin, request.nextUrl.searchParams.get('id') ?? '', authAsUser);
  return NextResponse.json(result.body, { status: result.status });
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
