/**
 * Christmas 2026 push: loading recipients and sending to whoever is due. Shared by the
 * Vercel cron (app/api/cron/christmas-push) and the manual script (scripts/christmas-push-2026.ts).
 * Logs ids and counts only, never tokens or personal details.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { Expo, type ExpoPushMessage, type ExpoPushTicket } from 'expo-server-sdk';
import { CHRISTMAS_PUSH, dueNow, planSends, pushMessage, type Candidate } from '@/src/lib/christmas-push-2026';

const PAGE = 1000;
const CHUNK = 300;
const SEND_BATCH = 100;

type Res<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

async function pageAll<T>(fetchPage: (from: number, to: number) => Res<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await fetchPage(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

async function inChunks<T>(ids: string[], fetchChunk: (chunk: string[]) => Res<T>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await fetchChunk(ids.slice(i, i + CHUNK));
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
  }
  return out;
}

export async function loadCandidates(supabase: SupabaseClient<any>): Promise<{ candidates: Candidate[]; totalProfiles: number }> {
  const { count: totalProfiles, error: countError } = await supabase.from('profiles').select('id', { count: 'exact', head: true });
  if (countError) throw new Error(countError.message);

  const tokens = await pageAll<{ user_id: string; expo_push_token: string }>((a, b) =>
    supabase.from('profile_private').select('user_id, expo_push_token').not('expo_push_token', 'is', null).order('user_id').range(a, b));
  const ids = tokens.map((t) => t.user_id);

  const profiles = await inChunks<{ id: string; country: string | null; deleted_at: string | null }>(ids, (c) =>
    supabase.from('profiles').select('id, country, deleted_at').in('id', c));
  const prefs = await inChunks<{ user_id: string; enabled: boolean | null }>(ids, (c) =>
    supabase.from('notification_preferences').select('user_id, enabled').in('user_id', c));
  const sent = await pageAll<{ user_id: string }>((a, b) =>
    supabase.from('notifications').select('user_id').eq('dedupe_key', CHRISTMAS_PUSH.dedupeKey).order('user_id').range(a, b));

  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const optedOut = new Set(prefs.filter((p) => p.enabled === false).map((p) => p.user_id));
  const sentIds = new Set(sent.map((s) => s.user_id));

  const candidates: Candidate[] = tokens.map((t) => {
    const p = profileById.get(t.user_id);
    return {
      userId: t.user_id,
      token: t.expo_push_token,
      country: p?.country ?? null,
      deleted: !p || !!p.deleted_at,
      optedOut: optedOut.has(t.user_id),
      alreadySent: sentIds.has(t.user_id),
    };
  });
  return { candidates, totalProfiles: totalProfiles ?? 0 };
}

export type TicketTotals = { ok: number; failed: number; errors: Record<string, number> };

export async function sendTickets(expo: Expo, messages: ExpoPushMessage[]): Promise<TicketTotals> {
  const result: TicketTotals = { ok: 0, failed: 0, errors: {} };
  for (const chunk of expo.chunkPushNotifications(messages)) {
    let tickets: ExpoPushTicket[] = [];
    try {
      tickets = await expo.sendPushNotificationsAsync(chunk);
    } catch (e) {
      result.failed += chunk.length;
      const k = `http: ${e instanceof Error ? e.message.slice(0, 80) : 'unknown'}`;
      result.errors[k] = (result.errors[k] ?? 0) + chunk.length;
      continue;
    }
    for (const t of tickets) {
      if (t.status === 'ok') result.ok++;
      else {
        result.failed++;
        const k = t.details?.error ?? 'error';
        result.errors[k] = (result.errors[k] ?? 0) + 1;
      }
    }
  }
  return result;
}

export function christmasExpoClient(): Expo {
  const accessToken = process.env.EXPO_ACCESS_TOKEN?.trim();
  if (!accessToken) throw new Error('EXPO_ACCESS_TOKEN missing');
  return new Expo({ accessToken, useFcmV1: true });
}

export type SendDueResult = TicketTotals & { due: number; recorded: number; remaining: number; skippedBatches: number };

/**
 * Send to everyone whose 10:00 has come (and it's still 25 Dec for them). Safe to run any
 * number of times, including two runs at once: each send is recorded first as the user's
 * inbox notification with a per-user unique dedupe_key, and only rows inserted by THIS run
 * come back and get a push.
 */
export async function sendDue(supabase: SupabaseClient<any>, expo: Expo, now: Date = new Date()): Promise<SendDueResult> {
  const { candidates } = await loadCandidates(supabase);
  const { planned } = planSends(candidates, (t) => Expo.isExpoPushToken(t));
  const due = dueNow(planned, now);
  const out: SendDueResult = { due: due.length, recorded: 0, remaining: 0, skippedBatches: 0, ok: 0, failed: 0, errors: {} };

  for (let i = 0; i < due.length; i += SEND_BATCH) {
    const batch = due.slice(i, i + SEND_BATCH);
    const { data: inserted, error } = await supabase
      .from('notifications')
      .upsert(
        batch.map((p) => ({
          user_id: p.userId,
          type: 'campaign',
          title: CHRISTMAS_PUSH.title,
          body: CHRISTMAS_PUSH.body,
          data: pushMessage('').data,
          dedupe_key: CHRISTMAS_PUSH.dedupeKey,
          read: false,
        })),
        { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true },
      )
      .select('user_id');
    if (error) {
      console.error(`[christmas-push] batch ${i / SEND_BATCH + 1}: could not record sends, skipped: ${error.message}`);
      out.skippedBatches++;
      continue;
    }
    const recordedNow = new Set((inserted ?? []).map((r: { user_id: string }) => r.user_id));
    out.recorded += recordedNow.size;
    const r = await sendTickets(expo, batch.filter((p) => recordedNow.has(p.userId)).map((p) => pushMessage(p.token)));
    out.ok += r.ok;
    out.failed += r.failed;
    for (const [k, v] of Object.entries(r.errors)) out.errors[k] = (out.errors[k] ?? 0) + v;
  }

  out.remaining = planned.filter((p) => now.getTime() < p.lastAtUtc.getTime()).length - due.length;
  return out;
}

/** The cron only works between these instants (10:00 Tokyo/Sydney already passed by the start; Mexico's day ends at 06:00 UTC on the 26th). */
export const CRON_ACTIVE_FROM = new Date('2026-12-25T00:00:00Z');
export const CRON_ACTIVE_UNTIL = new Date('2026-12-26T12:00:00Z');
