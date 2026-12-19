/**
 * Push notifications via Expo Push API — WEB_TEAM_PUSH_NOTIFICATIONS_REQUIRED.MD
 * Single helper: get token from profiles.expo_push_token (then user_push_tokens), send one message.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { getExpoPushClient, isValidExpoPushToken } from '@/src/lib/expo-push-client';

function getExpo() {
  return getExpoPushClient();
}

function logPush(scope: string, payload: Record<string, unknown>) {
  console.log(`[push:${scope}]`, JSON.stringify(payload));
}

/**
 * Get recipient's Expo push token. Prefer profiles.expo_push_token, then user_push_tokens (active).
 * Only returns if token is valid (Expo static isExpoPushToken via isValidExpoPushToken).
 */
export async function getPushToken(
  supabase: SupabaseClient,
  userId: string
): Promise<string | null> {
  const { data: profile } = await supabase
    .from('profiles')
    .select('expo_push_token:private_push_token')
    .eq('id', userId)
    .maybeSingle();
  const profileToken = (profile as { expo_push_token?: string } | null)?.expo_push_token ?? null;
  if (profileToken && isValidExpoPushToken(profileToken)) return profileToken;

  const { data: tokenRow } = await supabase
    .from('user_push_tokens')
    .select('push_token')
    .eq('user_id', userId)
    .eq('active', true)
    .order('last_used_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const token = (tokenRow as { push_token?: string } | null)?.push_token ?? null;
  if (token && isValidExpoPushToken(token)) return token;
  return null;
}

/**
 * Bulk variant of getPushToken for up to ~100 users in one pass (2 queries
 * total instead of N). Same precedence per user: profiles.expo_push_token
 * first, then user_push_tokens (active) for whoever's left unmatched.
 */
export async function getPushTokensForUsers(
  supabase: SupabaseClient,
  userIds: string[],
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (userIds.length === 0) return result;

  const { data: profiles } = await supabase
    .from('profiles')
    .select('id, expo_push_token:private_push_token')
    .in('id', userIds);

  const profileTokenById = new Map<string, string | null>(
    ((profiles as { id: string; expo_push_token: string | null }[] | null) ?? []).map((p) => [
      p.id,
      p.expo_push_token,
    ]),
  );

  const remaining: string[] = [];
  for (const id of userIds) {
    const token = profileTokenById.get(id) ?? null;
    if (token && isValidExpoPushToken(token)) {
      result.set(id, token);
    } else {
      remaining.push(id);
    }
  }

  if (remaining.length > 0) {
    const { data: tokenRows } = await supabase
      .from('user_push_tokens')
      .select('user_id, push_token')
      .in('user_id', remaining)
      .eq('active', true);

    for (const row of (tokenRows as { user_id: string; push_token: string | null }[] | null) ?? []) {
      if (result.has(row.user_id)) continue; // already matched via profiles
      if (row.push_token && isValidExpoPushToken(row.push_token)) {
        result.set(row.user_id, row.push_token);
      }
    }
  }

  return result;
}

export interface SendExpoPushOptions {
  title: string;
  body: string;
  data: Record<string, unknown> & { type: string };
  channelId: string;
  priority?: 'default' | 'normal' | 'high';
  sound?: 'default' | null;
}

/**
 * Send one push notification to recipient. Uses getPushToken (profiles then user_push_tokens).
 * Only sends if token is present and valid. Does not throw; logs errors.
 */
export async function sendExpoPush(
  supabase: SupabaseClient,
  recipientUserId: string,
  options: SendExpoPushOptions
): Promise<boolean> {
  if (!process.env.EXPO_ACCESS_TOKEN?.trim()) {
    logPush('sendExpoPush', {
      recipientUserId,
      dataType: options.data?.type,
      warn: 'EXPO_ACCESS_TOKEN unset; Expo FCM v1 sends may fail',
    });
  }

  const token = await getPushToken(supabase, recipientUserId);
  if (!token) {
    logPush('sendExpoPush', {
      recipientUserId,
      dataType: options.data?.type,
      result: 'skipped',
      reason: 'no_valid_expo_token',
    });
    return false;
  }

  try {
    const tickets = await getExpo().sendPushNotificationsAsync([
      {
        to: token,
        title: options.title,
        body: options.body,
        data: options.data,
        channelId: options.channelId,
        priority: options.priority ?? 'high',
        sound: options.sound ?? 'default',
      },
    ]);
    const ticket = tickets[0];
    if (!ticket) {
      logPush('sendExpoPush', { recipientUserId, dataType: options.data?.type, result: 'error', reason: 'empty_ticket' });
      return false;
    }
    if (ticket.status === 'error') {
      logPush('sendExpoPush', {
        recipientUserId,
        dataType: options.data?.type,
        result: 'expo_ticket_error',
        message: ticket.message,
        details: ticket.details,
      });
      return false;
    }
    logPush('sendExpoPush', {
      recipientUserId,
      dataType: options.data?.type,
      result: 'ok',
      ticketId: ticket.id,
    });
    return true;
  } catch (e) {
    console.error('[push:sendExpoPush] exception', recipientUserId, options.data?.type, e);
    return false;
  }
}
