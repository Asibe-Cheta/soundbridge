/**
 * New Year 2027 push, automatic. Vercel cron every 15 minutes (vercel.json). Each run sends
 * to whoever has reached 10:00 on 1 Jan 2027 in their country's time zone and hasn't had it
 * yet (see src/lib/new-year-push-2027.ts). Outside that day it does nothing, so no later
 * release is needed. Safe to run any number of times: a user is recorded before their push
 * is sent, and the record is unique per user.
 *
 * GET /api/cron/new-year-push   Authorization: Bearer {CRON_SECRET}
 */
import { NextRequest, NextResponse } from 'next/server';
import { isCronOrServiceRoleAuthorized } from '@/src/lib/cron-auth';
import { createServiceClient } from '@/src/lib/supabase';
import { CRON_ACTIVE_FROM, CRON_ACTIVE_UNTIL, newYearExpoClient, sendDue } from '@/src/lib/new-year-push-2027-send';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  if (!isCronOrServiceRoleAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const now = new Date();
  if (now < CRON_ACTIVE_FROM || now >= CRON_ACTIVE_UNTIL) {
    return NextResponse.json({ success: true, skipped: 'outside 1 January' });
  }
  try {
    const result = await sendDue(createServiceClient(), newYearExpoClient(), now);
    console.log('[new-year-push]', JSON.stringify(result));
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[new-year-push] run failed:', error);
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
