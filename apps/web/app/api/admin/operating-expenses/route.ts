/**
 * GET  /api/admin/operating-expenses?from=YYYY-MM-DD&to=YYYY-MM-DD: list entries.
 * POST /api/admin/operating-expenses: add one entry.
 * Admin only (requireAdmin). Amounts are returned in minor units.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { parseExpenseInput } from '@/src/lib/financial-statements';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const COLUMNS = 'id, category, description, amount, currency, incurred_on, created_by, created_at';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { searchParams } = new URL(request.url);
  const from = searchParams.get('from');
  const to = searchParams.get('to');

  let query = admin.serviceClient
    .from('operating_expenses')
    .select(COLUMNS)
    .order('incurred_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(500);
  if (from && DAY.test(from)) query = query.gte('incurred_on', from);
  if (to && DAY.test(to)) query = query.lte('incurred_on', to);

  const { data, error } = await query;
  if (error) {
    console.error('[admin/operating-expenses] list:', error.message);
    return NextResponse.json({ error: 'Failed to load operating expenses' }, { status: 500 });
  }
  return NextResponse.json({ expenses: data ?? [] });
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const parsed = parseExpenseInput(await request.json().catch(() => null));
  if (parsed.ok === false) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { data, error } = await admin.serviceClient
    .from('operating_expenses')
    .insert({ ...parsed.value, created_by: admin.userId })
    .select(COLUMNS)
    .single();
  if (error) {
    console.error('[admin/operating-expenses] insert:', error.message);
    return NextResponse.json({ error: 'Failed to save the expense' }, { status: 500 });
  }
  return NextResponse.json({ expense: data }, { status: 201 });
}
