/**
 * Christmas 2026 push, automatic. Vercel cron every 15 minutes (vercel.json). Each run sends
 * to whoever has reached 10:00 on 25 Dec in their country's time zone and hasn't had it yet
 * (see src/lib/christmas-push-2026.ts). Outside 25 Dec it does nothing, so no later release
 * is needed. Safe to run any number of times: a user is recorded before their push is sent,
 * and the record is unique per user.
 *
 * GET /api/cron/christmas-push   Authorization: Bearer {CRON_SECRET}
 */
import { NextRequest, NextResponse } from 'next/server';
import { isCronOrServiceRoleAuthorized } from '@/src/lib/cron-auth';
import { createServiceClient } from '@/src/lib/supabase';
import { CRON_ACTIVE_FROM, CRON_ACTIVE_UNTIL, christmasExpoClient, sendDue } from '@/src/lib/christmas-push-2026-send';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(request: NextRequest) {
  if (!isCronOrServiceRoleAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const now = new Date();
  if (now < CRON_ACTIVE_FROM || now >= CRON_ACTIVE_UNTIL) {
    return NextResponse.json({ success: true, skipped: 'outside 25 December' });
  }
  try {
    const result = await sendDue(createServiceClient(), christmasExpoClient(), now);
    console.log('[christmas-push]', JSON.stringify(result));
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[christmas-push] run failed:', error);
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 });
  }
}
