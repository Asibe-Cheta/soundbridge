/**
 * PATCH  /api/admin/operating-expenses/:id: edit one entry (all fields sent again).
 * DELETE /api/admin/operating-expenses/:id: delete one entry.
 * Admin only (requireAdmin).
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { parseExpenseInput } from '@/src/lib/financial-statements';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const COLUMNS = 'id, category, description, amount, currency, incurred_on, created_by, created_at';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, ctx: Ctx) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const parsed = parseExpenseInput(await request.json().catch(() => null));
  if (parsed.ok === false) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { data, error } = await admin.serviceClient
    .from('operating_expenses')
    .update(parsed.value)
    .eq('id', id)
    .select(COLUMNS)
    .maybeSingle();
  if (error) {
    console.error('[admin/operating-expenses] update:', error.message);
    return NextResponse.json({ error: 'Failed to save the expense' }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ expense: data });
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }
  const { id } = await ctx.params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const { data, error } = await admin.serviceClient
    .from('operating_expenses')
    .delete()
    .eq('id', id)
    .select('id')
    .maybeSingle();
  if (error) {
    console.error('[admin/operating-expenses] delete:', error.message);
    return NextResponse.json({ error: 'Failed to delete the expense' }, { status: 500 });
  }
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ deleted: true });
}
