import { NextRequest, NextResponse } from 'next/server';
import { processDueDeletionRequests } from '@/src/lib/account-deletion';
import { isCronOrServiceRoleAuthorized } from '@/src/lib/cron-auth';
import { createServiceClient } from '@/src/lib/supabase';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Daily (see vercel.json): finishes account deletions once the 14-day window is over. */
export async function GET(request: NextRequest) {
  if (!isCronOrServiceRoleAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const summary = await processDueDeletionRequests(createServiceClient());
    return NextResponse.json({ success: summary.failed === 0, ...summary }, { status: summary.failed ? 500 : 200 });
  } catch (error) {
    console.error('[account-deletion] job failed', error);
    return NextResponse.json({ error: 'Failed to process deletions' }, { status: 500 });
  }
}
