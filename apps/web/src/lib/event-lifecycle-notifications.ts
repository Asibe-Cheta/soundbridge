/**
 * Event cancellation / postponement notifications -- in-app row (notifications
 * table) + best-effort push, for every current ticket holder. Built from day
 * one on the corrected token lookup (profiles.expo_push_token first, then
 * user_push_tokens) -- never the old user_push_tokens-only path.
 *
 * The in-app row is the reliable half: it's inserted for every recipient
 * regardless of whether they have a push token. Push is additive on top.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ExpoPushMessage } from 'expo-server-sdk';
import { getPushTokensForUsers } from '@/src/lib/push-notifications';
import { getExpoPushClient } from '@/src/lib/expo-push-client';

export type EventLifecycleNotificationType = 'event_cancelled' | 'event_postponed';

export interface NotifyEventLifecycleResult {
  success: boolean;
  notified_count: number;
}

export interface EventLifecycleDeps {
  getPushTokensForUsersFn?: typeof getPushTokensForUsers;
  sendPushFn?: (messages: ExpoPushMessage[]) => Promise<unknown>;
}

/** Distinct, non-null ticket holders for an event -- same filter as the existing email cancellation flow. */
async function getTicketHolderIds(supabase: SupabaseClient, eventId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('purchased_event_tickets')
    .select('user_id')
    .eq('event_id', eventId)
    .in('status', ['active', 'used']);

  if (error || !data) return [];
  const ids = new Set<string>();
  for (const row of data as { user_id: string | null }[]) {
    if (row.user_id) ids.add(row.user_id);
  }
  return Array.from(ids);
}

async function sendLifecycleNotification(
  supabase: SupabaseClient,
  params: { eventId: string; type: EventLifecycleNotificationType; title: string; body: string },
  deps: EventLifecycleDeps = {},
): Promise<NotifyEventLifecycleResult> {
  const resolveTokens = deps.getPushTokensForUsersFn ?? getPushTokensForUsers;
  const sendPush =
    deps.sendPushFn ?? ((messages: ExpoPushMessage[]) => getExpoPushClient().sendPushNotificationsAsync(messages));

  const userIds = await getTicketHolderIds(supabase, params.eventId);
  if (userIds.length === 0) {
    return { success: true, notified_count: 0 };
  }

  const notificationRows = userIds.map((userId) => ({
    user_id: userId,
    type: params.type,
    title: params.title,
    body: params.body,
    related_id: params.eventId,
    related_type: 'event',
    action_url: `/events/${params.eventId}`,
    data: { eventId: params.eventId },
    read: false,
  }));

  const { error: notifError } = await supabase.from('notifications').insert(notificationRows);
  if (notifError) {
    console.error(`[event-lifecycle-notifications] in-app insert failed for ${params.type}:`, notifError);
  }

  const tokenMap = await resolveTokens(supabase, userIds);
  const messages: ExpoPushMessage[] = [];
  for (const userId of userIds) {
    const token = tokenMap.get(userId);
    if (!token) continue;
    messages.push({
      to: token,
      sound: 'default',
      title: params.title,
      body: params.body,
      data: {
        type: params.type,
        eventId: params.eventId,
        action: 'VIEW_EVENT',
      },
      channelId: 'events',
      priority: 'high',
    });
  }

  if (messages.length > 0) {
    try {
      await sendPush(messages);
    } catch (error) {
      // In-app row is already recorded -- a push failure here is a secondary concern, not a reason to report failure.
      console.error(`[event-lifecycle-notifications] push send failed for ${params.type}:`, error);
    }
  }

  return { success: true, notified_count: userIds.length };
}

export async function notifyEventCancelled(
  supabase: SupabaseClient,
  params: { eventId: string; eventTitle: string },
  deps?: EventLifecycleDeps,
): Promise<NotifyEventLifecycleResult> {
  return sendLifecycleNotification(
    supabase,
    {
      eventId: params.eventId,
      type: 'event_cancelled',
      title: `${params.eventTitle} has been cancelled`,
      body: 'The organizer cancelled this event. Any payment will be refunded.',
    },
    deps,
  );
}

function formatAbsoluteDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  } catch {
    return iso;
  }
}

export async function notifyEventPostponed(
  supabase: SupabaseClient,
  params: { eventId: string; eventTitle: string; newEventDate: string },
  deps?: EventLifecycleDeps,
): Promise<NotifyEventLifecycleResult> {
  return sendLifecycleNotification(
    supabase,
    {
      eventId: params.eventId,
      type: 'event_postponed',
      title: `${params.eventTitle} has been rescheduled`,
      body: `New date: ${formatAbsoluteDate(params.newEventDate)}.`,
    },
    deps,
  );
}

/** True only when the event_date actually changed -- a no-op re-save of the same date is not a postponement. */
export function didEventDateChange(previousIso: string, nextIso: string): boolean {
  const prev = new Date(previousIso).getTime();
  const next = new Date(nextIso).getTime();
  if (!Number.isFinite(prev) || !Number.isFinite(next)) return false;
  return prev !== next;
}
