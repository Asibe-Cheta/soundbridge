import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { Expo, type ExpoPushMessage } from 'expo-server-sdk';
import { createClient } from '@supabase/supabase-js';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
  CRON_SECRET: 'cron-secret', EXPO_ACCESS_TOKEN: 'expo',
});

type Person = { id: string; token: string; country: string | null; deleted?: boolean; optedOut?: boolean };

/** A tiny in-memory database behind a fake PostgREST, including the unique (user_id, dedupe_key) rule. */
function fakeDb(people: Person[], already: Array<{ user_id: string; dedupe_key: string }> = []) {
  const inbox: Array<{ user_id: string; dedupe_key: string }> = [...already];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const table = url.pathname.replace('/rest/v1/', '');
    const method = init?.method ?? 'GET';
    if (method === 'HEAD' && table === 'profiles') {
      return new Response(null, { status: 200, headers: { 'content-range': `*/${people.length + 10}` } });
    }
    const inList = (col: string) => (url.searchParams.get(col) ?? '').replace(/^in\.\(|\)$/g, '').split(',').map((s) => s.replace(/"/g, ''));
    if (table === 'profile_private') return Response.json(people.map((p) => ({ user_id: p.id, expo_push_token: p.token })));
    if (table === 'profiles') {
      const ids = inList('id');
      return Response.json(people.filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, country: p.country, deleted_at: p.deleted ? '2026-01-01' : null })));
    }
    if (table === 'notification_preferences') {
      const ids = inList('user_id');
      return Response.json(people.filter((p) => ids.includes(p.id) && p.optedOut).map((p) => ({ user_id: p.id, enabled: false })));
    }
    if (table === 'notifications' && method === 'GET') {
      const key = (url.searchParams.get('dedupe_key') ?? '').replace(/^eq\./, '');
      return Response.json(inbox.filter((r) => r.dedupe_key === key).map((r) => ({ user_id: r.user_id })));
    }
    if (table === 'notifications' && method === 'POST') {
      const rows = JSON.parse(String(init?.body)) as Array<{ user_id: string; dedupe_key: string }>;
      const added = rows.filter((r) => !inbox.some((x) => x.user_id === r.user_id && x.dedupe_key === r.dedupe_key));
      inbox.push(...added);
      return Response.json(added.map((r) => ({ user_id: r.user_id })), { status: 201 });
    }
    return Response.json([]);
  }) as typeof fetch;
  return { inbox };
}

function fakeExpo() {
  const sent: ExpoPushMessage[] = [];
  const expo = new Expo();
  expo.sendPushNotificationsAsync = async (msgs: ExpoPushMessage[]) => {
    sent.push(...msgs);
    return msgs.map((m) => (String(m.to).includes('dead')
      ? { status: 'error' as const, message: 'gone', details: { error: 'DeviceNotRegistered' as const } }
      : { status: 'ok' as const, id: 'ticket' }));
  };
  return { expo, sent };
}

const db = () => createClient('http://127.0.0.1:1', 'service', { auth: { persistSession: false } });
const people: Person[] = [
  { id: 'ng', token: 'ExponentPushToken[ng]', country: 'Nigeria' },
  { id: 'uk', token: 'ExponentPushToken[uk]', country: 'United Kingdom' },
  { id: 'us', token: 'ExponentPushToken[us]', country: 'United States' },
  { id: 'off', token: 'ExponentPushToken[off]', country: 'Nigeria', optedOut: true },
  { id: 'twin', token: 'ExponentPushToken[ng]', country: 'Nigeria' }, // same phone as 'ng'
  { id: 'dead', token: 'ExponentPushToken[dead]', country: 'Nigeria' },
];

test('each wave sends only to people whose 10:00 has come; nobody twice, even if run again', async () => {
  const { sendDue } = await import('../new-year-push-2027-send');
  const { inbox } = fakeDb(people);
  const { expo, sent } = fakeExpo();

  const early = await sendDue(db(), expo, new Date('2027-01-01T08:45:00Z'));
  assert.equal(early.due, 0);
  assert.equal(sent.length, 0);

  const lagos = await sendDue(db(), expo, new Date('2027-01-01T09:00:00Z'));
  assert.deepEqual(sent.map((m) => m.to).sort(), ['ExponentPushToken[dead]', 'ExponentPushToken[ng]']);
  assert.equal(lagos.ok, 1);
  assert.deepEqual(lagos.errors, { DeviceNotRegistered: 1 }); // a dead token is counted, the run carries on

  const again = await sendDue(db(), expo, new Date('2027-01-01T09:15:00Z'));
  assert.equal(again.due, 0);
  assert.equal(sent.length, 2);

  await sendDue(db(), expo, new Date('2027-01-01T10:00:00Z'));
  await sendDue(db(), expo, new Date('2027-01-01T15:00:00Z'));
  assert.deepEqual(sent.map((m) => m.to).sort(), ['ExponentPushToken[dead]', 'ExponentPushToken[ng]', 'ExponentPushToken[uk]', 'ExponentPushToken[us]']);
  assert.equal(new Set(inbox.map((r) => r.user_id)).size, inbox.length); // one record per person
  assert.ok(!inbox.some((r) => r.user_id === 'off' || r.user_id === 'twin'));
  assert.equal(sent[0].title, 'We wish you a happy new year, from SoundBridge');
  assert.equal(sent[0].body, "100K users is one of our plans for the year, tap to see what more we've planned");
  assert.deepEqual(sent[0].data, { type: 'campaign', campaignId: 'new-year-2027', deepLink: 'soundbridge://campaigns/new-year-2027', url: 'soundbridge://campaigns/new-year-2027' });
  assert.ok(inbox.every((r) => r.dedupe_key === 'new-year-2027-push'));
});

test('two runs at the same moment still send each person once', async () => {
  const { sendDue } = await import('../new-year-push-2027-send');
  fakeDb(people);
  const { expo, sent } = fakeExpo();
  const now = new Date('2027-01-01T16:00:00Z');
  await Promise.all([sendDue(db(), expo, now), sendDue(db(), expo, now)]);
  const counts = new Map<string, number>();
  for (const m of sent) counts.set(String(m.to), (counts.get(String(m.to)) ?? 0) + 1);
  assert.ok([...counts.values()].every((n) => n === 1), JSON.stringify([...counts]));
  assert.equal(counts.size, 4);
});

test('cron route: refuses calls without the cron secret', async () => {
  const { GET } = await import('../../../app/api/cron/new-year-push/route');
  const r = await GET(new NextRequest('https://x.test/api/cron/new-year-push'));
  assert.equal(r.status, 401);
  const r2 = await GET(new NextRequest('https://x.test/api/cron/new-year-push', { headers: { authorization: 'Bearer wrong' } }));
  assert.equal(r2.status, 401);
});

test('cron is only active around 1 January (UTC 31 Dec 22:00 to 2 Jan 12:00)', async () => {
  const { CRON_ACTIVE_FROM, CRON_ACTIVE_UNTIL } = await import('../new-year-push-2027-send');
  assert.equal(CRON_ACTIVE_FROM.toISOString(), '2026-12-31T22:00:00.000Z');
  assert.equal(CRON_ACTIVE_UNTIL.toISOString(), '2027-01-02T12:00:00.000Z');
});

test('getting the Christmas push does not stop the New Year push', async () => {
  const { sendDue } = await import('../new-year-push-2027-send');
  fakeDb(people, [{ user_id: 'ng', dedupe_key: 'christmas-2026-push' }]);
  const { expo, sent } = fakeExpo();
  await sendDue(db(), expo, new Date('2027-01-01T09:00:00Z'));
  assert.ok(sent.some((m) => m.to === 'ExponentPushToken[ng]'));
});

test('nothing is due after 1 January ends locally', async () => {
  const { sendDue } = await import('../new-year-push-2027-send');
  fakeDb(people);
  const { expo, sent } = fakeExpo();
  const r = await sendDue(db(), expo, new Date('2027-01-02T07:00:00Z'));
  assert.equal(r.due, 0);
  assert.equal(sent.length, 0);
});
