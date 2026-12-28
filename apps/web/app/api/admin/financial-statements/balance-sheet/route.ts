/**
 * GET /api/admin/financial-statements/balance-sheet: a right-now snapshot of
 * what SoundBridge holds (Stripe balance, manually entered Fincra balance) and
 * owes creators (wallet balances). Not tied to a period. Read-only.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { stripe } from '@/src/lib/stripe';
import { loadBalanceSheet } from '@/src/lib/financial-statements-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  try {
    const balance_sheet = await loadBalanceSheet(admin.serviceClient, stripe);
    return NextResponse.json({ balance_sheet });
  } catch (error) {
    console.error('[admin/financial-statements/balance-sheet]', error instanceof Error ? error.message : error);
    return NextResponse.json({ error: 'Failed to load the balance sheet' }, { status: 500 });
  }
}
