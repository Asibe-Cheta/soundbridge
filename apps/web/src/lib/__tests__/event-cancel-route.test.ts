import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
  STRIPE_SECRET_KEY: 'sk_test_fake',
});

test('only the organiser can cancel, only before the event, and nothing changes when refused', async () => {
  const { POST } = await import('../../../app/api/events/[id]/cancel/route');
  const event = { id: 'e1', creator_id: 'organiser', title: 'Show', status: 'active', event_date: '2020-01-01T10:00:00Z', cancellation_reason: null };
  let caller = 'organiser';
  let writes = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({ id: caller, aud: 'authenticated' });
    if (init?.method && init.method !== 'GET' && init.method !== 'HEAD') writes += 1;
    return Response.json(event);
  }) as typeof fetch;
  const cancel = async (body: object) => {
    const r = await POST(new NextRequest('https://x.test', { method: 'POST', body: JSON.stringify(body), headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id: 'e1' }) });
    return { status: r.status, ...(await r.json()) };
  };

  assert.match((await cancel({})).error, /choose why/);
  const past = await cancel({ cancellationReason: 'venue_issues' });
  assert.deepEqual([past.status, /already taken place/.test(past.error)], [400, true]);
  caller = 'someone-else';
  event.event_date = '2099-01-01T10:00:00Z';
  assert.equal((await cancel({ cancellationReason: 'venue_issues' })).status, 403);
  assert.equal(writes, 0);
});
