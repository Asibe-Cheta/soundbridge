import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { onePerDevice, pickOnePerDevice } from '../push-device-dedupe';

const rows = [
  { id: 'old', expo_push_token: 'ExponentPushToken[phone1]' },
  { id: 'solo', expo_push_token: 'ExponentPushToken[phone2]' },
  { id: 'current', expo_push_token: 'ExponentPushToken[phone1]' },
];

test('one row per phone, the most recently signed-in account wins, order kept', () => {
  const picked = pickOnePerDevice(rows, new Map([['old', Date.parse('2026-07-21')], ['current', Date.parse('2026-12-15')]]));
  assert.deepEqual(picked.map((r) => r.id), ['solo', 'current']);
});

test('unknown sign-in times lose to known ones; all unknown keeps the first', () => {
  assert.deepEqual(pickOnePerDevice(rows, new Map([['current', 1]])).map((r) => r.id), ['solo', 'current']);
  assert.deepEqual(pickOnePerDevice(rows, new Map()).map((r) => r.id), ['old', 'solo']);
});

// Real-format ids: the login system rejects anything else.
test('looks up sign-in only for accounts sharing a phone; a failed lookup does not break it', async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const id = new URL(String(input)).pathname.split('/').pop()!;
    asked.push(id);
    if (id === '00000000-0000-4000-8000-000000000001') return Response.json({ id, last_sign_in_at: '2026-07-21T12:00:00Z' });
    if (id === '00000000-0000-4000-8000-000000000003') return Response.json({ id, last_sign_in_at: '2026-12-15T19:00:00Z' });
    return Response.json({ message: 'boom' }, { status: 500 });
  }) as typeof fetch;
  const supabase = createClient('http://127.0.0.1:1', 'service', { auth: { persistSession: false, autoRefreshToken: false } });

  const uuidRows = rows.map((r) => ({ ...r, id: ({ old: '00000000-0000-4000-8000-000000000001', solo: '00000000-0000-4000-8000-000000000002', current: '00000000-0000-4000-8000-000000000003' } as Record<string, string>)[r.id] }));
  const picked = await onePerDevice(supabase, uuidRows);
  assert.deepEqual(picked.map((r) => r.id), ['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']);
  assert.deepEqual(asked.sort(), ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003']); // the account with its own phone is never looked up

  const withBroken = await onePerDevice(supabase, [
    { id: '00000000-0000-4000-8000-000000000004', expo_push_token: 'ExponentPushToken[p]' },
    { id: '00000000-0000-4000-8000-000000000003', expo_push_token: 'ExponentPushToken[p]' },
  ]);
  assert.deepEqual(withBroken.map((r) => r.id), ['00000000-0000-4000-8000-000000000003']);
});
