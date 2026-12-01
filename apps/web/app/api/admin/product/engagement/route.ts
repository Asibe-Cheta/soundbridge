/**
 * GET /api/admin/product/engagement
 * Aggregate-only product engagement counts: uploads/day, creators who have
 * uploaded vs total creators, follows/day, listens/day, ticket check-ins/day,
 * completed tips COUNT/day (never amounts, messages or identities), and
 * active users in the last 28 days. See src/lib/product-engagement.ts for
 * the query shapes -- no per-person field is ever selected.
 * Query: days=N (default 30, window for the per-day series)
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdminOrProductViewer, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { buildEngagementSummary } from '@/src/lib/product-engagement';
import { buildOnboardingFunnel, fetchOnboardingProfileTallies } from '@/src/lib/onboarding-funnel';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}

export async function GET(request: NextRequest) {
  const adminCheck = await requireAdminOrProductViewer(request, 'product-engagement');
  if (isAdminAccessDenied(adminCheck)) {
    return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status, headers: corsHeaders });
  }

  const { searchParams } = new URL(request.url);
  const sinceDays = Math.min(90, Math.max(1, parseInt(searchParams.get('days') ?? '30', 10) || 30));

  try {
    const [summary, tallies] = await Promise.all([
      buildEngagementSummary(adminCheck.serviceClient, { sinceDays }),
      fetchOnboardingProfileTallies(adminCheck.serviceClient),
    ]);
    const onboardingFunnel = buildOnboardingFunnel(tallies);
    return NextResponse.json({ success: true, ...summary, onboardingFunnel }, { headers: corsHeaders });
  } catch (error: any) {
    console.error('[admin/product/engagement]', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Internal server error' },
      { status: 500, headers: corsHeaders },
    );
  }
}
