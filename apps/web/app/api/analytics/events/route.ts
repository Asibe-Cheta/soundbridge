import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';
import { sanitizeAnalyticsEvent, type SanitizedAnalyticsEvent } from '@/src/lib/analytics-events-validation';
import { checkAnalyticsEventsRateLimit } from '@/src/lib/analytics-events-rate-limit';

/**
 * POST /api/analytics/events
 *
 * Generic client-side analytics event ingestion. Consumed by the mobile
 * app's event queue (flushEvents), starting with the "Vote for SoundBridge"
 * campaign engagement events. Requires authentication — matches the
 * mobile client's existing behaviour of only flushing queued events once
 * the user is signed in. user_id always comes from this authenticated
 * session, never from the request body.
 *
 * Only category/action pairs on the allow-list in
 * src/lib/analytics-events-validation.ts are accepted -- anything else is
 * dropped from the batch (not a 400 for the whole request, so one
 * unrecognised event in an otherwise-valid flush doesn't lose the rest).
 * label is capped at 64 characters; properties keeps only known keys.
 * Any label or property value that looks like an email or phone number is
 * stripped before it reaches the database.
 *
 * Request body:
 * {
 *   "events": [
 *     { "category": "User Action", "action": "vote_now_tapped", "label"?: string,
 *       "value"?: number, "properties"?: object, "timestamp": "2026-10-22T10:00:00.000Z" }
 *   ]
 * }
 */
export async function POST(request: NextRequest) {
  const { user, error: authError } = await getSupabaseRouteClient(request, true);

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const events = Array.isArray(body?.events) ? body.events : null;
  if (!events || events.length === 0) {
    return NextResponse.json({ error: 'events must be a non-empty array' }, { status: 400 });
  }

  const serviceClient = createServiceClient();

  const rateLimit = await checkAnalyticsEventsRateLimit(serviceClient, user.id);
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: 'Too many events, try again later' }, { status: 429 });
  }

  const rows = (events.slice(0, 200) as unknown[])
    .map(sanitizeAnalyticsEvent)
    .filter((e: SanitizedAnalyticsEvent | null): e is SanitizedAnalyticsEvent => e !== null)
    .map((e) => ({ user_id: user.id, ...e }));

  if (rows.length === 0) {
    return NextResponse.json({ error: 'No valid events in payload' }, { status: 400 });
  }

  const { error } = await serviceClient.from('analytics_events').insert(rows);

  if (error) {
    console.error('Error inserting analytics events:', error);
    return NextResponse.json({ error: 'Failed to record events' }, { status: 500 });
  }

  return NextResponse.json({ success: true, recorded: rows.length });
}
