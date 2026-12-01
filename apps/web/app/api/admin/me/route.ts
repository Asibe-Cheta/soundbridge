/**
 * GET /api/admin/me
 * Role flags only -- isAdmin, isProductViewerOnly -- no personal data
 * (no email, name, id). Used by AdminSidebar and the /admin landing page
 * to decide what to show; the real enforcement stays on each data route's
 * own requireAdmin/requireAdminOrProductViewer call, same as always.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdminOrProductViewer, isAdminAccessDenied } from '@/src/lib/admin-auth';

export async function GET(request: NextRequest) {
  const adminCheck = await requireAdminOrProductViewer(request, 'me');
  if (isAdminAccessDenied(adminCheck)) {
    return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status });
  }

  return NextResponse.json({
    isAdmin: !adminCheck.isProductViewerOnly,
    isProductViewerOnly: adminCheck.isProductViewerOnly,
  });
}
