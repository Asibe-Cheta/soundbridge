/**
 * GET /api/admin/product/web-visits
 * Web page-visit analytics (Google Analytics), split out of
 * /api/admin/analytics so it can be shown to product_viewer without the
 * revenue/subscription-revenue/named-creator data that endpoint also
 * returns. Only topPages/topSources/topCountries/devices/series -- no
 * activeUsers/sessions/engagement totals beyond what's already in series.
 * Query: period=7d|30d|90d|1y (default 30d)
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdminOrProductViewer, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { parsePeriod, fetchGaData, pickWebVisitsFields } from '@/src/lib/ga-analytics';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}

export async function GET(request: NextRequest) {
  const adminCheck = await requireAdminOrProductViewer(request, 'product-web-visits');
  if (isAdminAccessDenied(adminCheck)) {
    return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status, headers: corsHeaders });
  }

  const { searchParams } = new URL(request.url);
  const period = searchParams.get('period') || '30d';
  const { startDate, endDate } = parsePeriod(period);

  try {
    const gaData = await fetchGaData(startDate, endDate);
    return NextResponse.json({ period, webVisits: pickWebVisitsFields(gaData) }, { headers: corsHeaders });
  } catch (error: any) {
    console.error('[admin/product/web-visits]', error);
    return NextResponse.json(
      { webVisits: { enabled: false, reason: error?.message || 'GA fetch failed' } },
      { headers: corsHeaders },
    );
  }
}
