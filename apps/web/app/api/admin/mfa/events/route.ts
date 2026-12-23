/** GET /api/admin/mfa/events: the last 50 admin code events. Never contains codes. */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });
  const { data, error } = await admin.serviceClient
    .from('admin_mfa_events')
    .select('id, user_id, action, event, created_at')
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: 'Could not load the log.' }, { status: 500 });
  return NextResponse.json({ events: data ?? [] });
}

export const dynamic = 'force-dynamic';
