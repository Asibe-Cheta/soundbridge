import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';

const VIEWS = ['attention', 'held', 'all'];
const PAGE_SIZE = 50;

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });

  const params = new URL(request.url).searchParams;
  const view = params.get('view') ?? 'attention';
  const page = Number(params.get('page') ?? 0);
  if (!VIEWS.includes(view) || !Number.isInteger(page) || page < 0) {
    return NextResponse.json({ error: 'Invalid view or page' }, { status: 400 });
  }
  const { data, error } = await admin.serviceClient.rpc('admin_payment_reversals', {
    p_view: view, p_limit: PAGE_SIZE, p_offset: page * PAGE_SIZE,
  });
  if (error) {
    console.error('[admin/payment-reversals]', error.message);
    return NextResponse.json({ error: 'Could not load refunds and disputes' }, { status: 500 });
  }
  return NextResponse.json({ ...(data as object), page_size: PAGE_SIZE });
}

/** Marks a record as dealt with, or not. Never moves money. */
export async function PATCH(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });

  const body = await request.json().catch(() => null);
  if (typeof body?.id !== 'string' || typeof body?.handled !== 'boolean') {
    return NextResponse.json({ error: 'id and handled are required' }, { status: 400 });
  }
  const { data, error } = await admin.serviceClient
    .from('payment_reversals')
    .update({ handled_at: body.handled ? new Date().toISOString() : null, handled_by: body.handled ? admin.userId : null })
    .eq('id', body.id)
    .select('id')
    .maybeSingle();
  if (error) {
    console.error('[admin/payment-reversals]', error.message);
    return NextResponse.json({ error: 'Could not save' }, { status: 500 });
  }
  return data ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
}
