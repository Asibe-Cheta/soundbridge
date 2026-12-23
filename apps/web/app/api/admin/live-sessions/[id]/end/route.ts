/**
 * POST /api/admin/live-sessions/[id]/end: an admin ends someone's live session (used by the mobile app).
 * Logic: src/lib/admin-mobile-actions.ts.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { endLiveSessionAsAdmin } from '@/src/lib/admin-mobile-actions';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return NextResponse.json({}, { headers: CORS });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status, headers: CORS });
  }
  const { id } = await params;
  const result = await endLiveSessionAsAdmin(admin.serviceClient, id);
  return NextResponse.json(result.body, { status: result.status, headers: CORS });
}

export const dynamic = 'force-dynamic';
