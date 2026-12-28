/**
 * GET /api/admin/financial-statements: the Income Statement for a period.
 * Same period parameters and same admin check as /api/admin/platform-revenue.
 * Read-only.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { resolvePlatformRevenueDateRange } from '@/src/lib/platform-revenue-admin';
import { loadIncomeStatement } from '@/src/lib/financial-statements-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { searchParams } = new URL(request.url);
  const range = resolvePlatformRevenueDateRange(
    searchParams.get('period') ?? searchParams.get('preset'),
    searchParams.get('from'),
    searchParams.get('to'),
    searchParams.get('year'),
  );

  try {
    const income_statement = await loadIncomeStatement(admin.serviceClient, range);
    return NextResponse.json({
      period: { preset: range.preset, from: range.from.toISOString(), to: range.to.toISOString(), label: range.label },
      income_statement,
    });
  } catch (error) {
    console.error('[admin/financial-statements]', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to load the income statement' }, { status: 500 });
  }
}
