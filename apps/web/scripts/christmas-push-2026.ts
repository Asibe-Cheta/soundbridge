/**
 * Christmas 2026 push runner. Run from apps/web:
 *
 *   Dry run (sends nothing):
 *     node --env-file=<path>/.env.local --import tsx scripts/christmas-push-2026.ts
 *   Test to one account (no send record, so they still get the real one):
 *     node --env-file=... --import tsx scripts/christmas-push-2026.ts --test-user=<uuid>
 *   Real send to everyone whose 10:00 has come (safe to repeat; --loop repeats every 10 min
 *   until the last time zone is done):
 *     node --env-file=... --import tsx scripts/christmas-push-2026.ts --send --confirm=christmas-2026 [--loop]
 *
 * Needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, EXPO_ACCESS_TOKEN.
 * Prints ids and counts only, never tokens or personal details.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Expo, type ExpoPushMessage, type ExpoPushTicket } from 'expo-server-sdk';
import {
  CHRISTMAS_PUSH, dueNow, planSends, pushMessage, type Candidate, type PlannedSend,
} from '../src/lib/christmas-push-2026';

const PAGE = 1000;
const CHUNK = 300;
const SEND_BATCH = 100;

const args = new Map(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'] as const;
}));

function db(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

async function pageAll<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await fetchPage(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

async function inChunks<T>(ids: string[], fetchChunk: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await fetchChunk(ids.slice(i, i + CHUNK));
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
  }
  return out;
}

async function loadCandidates(supabase: SupabaseClient): Promise<{ candidates: Candidate[]; totalProfiles: number }> {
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

const lagos = (d: Date) => d.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', dateStyle: 'medium', timeStyle: 'short' }) + ' Lagos';

function printPlan(planned: PlannedSend[], excluded: Record<string, number>, totalProfiles: number, withToken: number, now: Date) {
  console.log(`\nChristmas push — ${now.toISOString()}`);
  console.log(`Accounts: ${totalProfiles}  ·  with a push token: ${withToken}`);
  console.log(`ELIGIBLE (still to send): ${planned.length}`);
  console.log(`Excluded:`);
  console.log(`  no push token ........ ${totalProfiles - withToken}`);
  for (const [k, v] of Object.entries(excluded)) if (k !== 'no_push_token') console.log(`  ${k.replace(/_/g, ' ').padEnd(20, '.')} ${v}`);
  const byZone = new Map<string, { n: number; at: Date; last: Date; unmapped: number }>();
  for (const p of planned) {
    const z = byZone.get(p.zone) ?? { n: 0, at: p.sendAtUtc, last: p.lastAtUtc, unmapped: 0 };
    z.n++;
    if (!p.countryMapped) z.unmapped++;
    byZone.set(p.zone, z);
  }
  console.log(`\nPlanned send times (10:00 local, 25 Dec):`);
  for (const [zone, z] of [...byZone].sort((a, b) => a[1].at.getTime() - b[1].at.getTime())) {
    const late = z.at.getTime() < now.getTime() ? '  (10:00 already passed: goes on the first run)' : '';
    const fb = z.unmapped ? `  [${z.unmapped} with no/unknown country → Lagos]` : '';
    console.log(`  ${zone.padEnd(32)} ${String(z.n).padStart(4)} users  at ${z.at.toISOString().slice(11, 16)} UTC = ${lagos(z.at)}${late}${fb}`);
  }
  console.log(`\nDue right now: ${dueNow(planned, now).length}`);
}

async function sendTickets(expo: Expo, messages: ExpoPushMessage[]) {
  const result = { ok: 0, failed: 0, errors: {} as Record<string, number> };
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

function expoClient(): Expo {
  const accessToken = process.env.EXPO_ACCESS_TOKEN?.trim();
  if (!accessToken) throw new Error('EXPO_ACCESS_TOKEN missing');
  return new Expo({ accessToken, useFcmV1: true });
}

async function sendDue(supabase: SupabaseClient, expo: Expo): Promise<{ remaining: number }> {
  const now = new Date();
  const { candidates } = await loadCandidates(supabase);
  const { planned } = planSends(candidates, (t) => Expo.isExpoPushToken(t));
  const due = dueNow(planned, now);
  let recorded = 0;
  const totals = { ok: 0, failed: 0, errors: {} as Record<string, number> };

  for (let i = 0; i < due.length; i += SEND_BATCH) {
    const batch = due.slice(i, i + SEND_BATCH);
    // Record first. The unique (user_id, dedupe_key) index means only rows inserted NOW come
    // back, so a user recorded by an earlier or parallel run is never sent twice.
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
      console.error(`batch ${i / SEND_BATCH + 1}: could not record sends, skipped this batch: ${error.message}`);
      continue;
    }
    const ok = new Set((inserted ?? []).map((r: { user_id: string }) => r.user_id));
    recorded += ok.size;
    const r = await sendTickets(expo, batch.filter((p) => ok.has(p.userId)).map((p) => pushMessage(p.token)));
    totals.ok += r.ok;
    totals.failed += r.failed;
    for (const [k, v] of Object.entries(r.errors)) totals.errors[k] = (totals.errors[k] ?? 0) + v;
  }

  const remaining = planned.filter((p) => now.getTime() < p.lastAtUtc.getTime()).length - due.length;
  console.log(`${now.toISOString()}  due ${due.length} · recorded ${recorded} · delivered to Expo ${totals.ok} · failed ${totals.failed} ${JSON.stringify(totals.errors)} · still waiting for their 10:00: ${remaining}`);
  return { remaining };
}

async function main() {
  const supabase = db();

  if (args.has('test-user')) {
    const userId = args.get('test-user')!;
    const { data, error } = await supabase.from('profile_private').select('expo_push_token').eq('user_id', userId).maybeSingle();
    if (error || !data?.expo_push_token) throw new Error(`No push token for ${userId}`);
    if (!Expo.isExpoPushToken(data.expo_push_token)) throw new Error('Token is not a valid Expo token');
    const r = await sendTickets(expoClient(), [pushMessage(data.expo_push_token)]);
    console.log(`TEST to ${userId}: ${r.ok ? 'accepted by Expo' : 'FAILED'} ${JSON.stringify(r.errors)} (no send record written)`);
    return;
  }

  if (args.has('send')) {
    if (args.get('confirm') !== CHRISTMAS_PUSH.campaignId) throw new Error(`Add --confirm=${CHRISTMAS_PUSH.campaignId} to really send`);
    const expo = expoClient();
    for (;;) {
      const { remaining } = await sendDue(supabase, expo);
      if (!args.has('loop') || remaining <= 0) break;
      await new Promise((r) => setTimeout(r, 10 * 60 * 1000));
    }
    return;
  }

  const now = new Date();
  const { candidates, totalProfiles } = await loadCandidates(supabase);
  const { planned, excluded } = planSends(candidates, (t) => Expo.isExpoPushToken(t));
  printPlan(planned, excluded, totalProfiles, candidates.length, now);
  console.log('\nDRY RUN: nothing was sent or written.');
}

main().catch((e) => {
  console.error('ERROR:', e instanceof Error ? e.message : e);
  process.exit(1);
});
