import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

test('an event with sold tickets is never deleted, and the organiser is told why in plain words', async () => {
  const { DELETE } = await import('../../../app/api/events/[id]/route');
  let tickets = 0;
  let eventDate = '2026-01-01T10:00:00Z';
  let raceTicket = false;
  let deleted = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({ id: 'organiser', aud: 'authenticated' });
    if (url.pathname.endsWith('/purchased_event_tickets')) {
      return new Response(init?.method === 'HEAD' ? null : '[]', { headers: { 'content-range': `*/${tickets}` } });
    }
    if (init?.method === 'DELETE') {
      if (raceTicket) return Response.json({ code: 'P0001', message: 'EVENT_HAS_TICKETS: event e1 has sold tickets and cannot be deleted' }, { status: 400 });
      deleted += 1;
      return new Response(null, { status: 204 });
    }
    return Response.json({ creator_id: 'organiser', event_date: eventDate });
  }) as typeof fetch;

  const del = async () => {
    const r = await DELETE(new NextRequest('https://x.test', { method: 'DELETE', headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id: 'e1' }) });
    return { status: r.status, ...(await r.json()) };
  };

  tickets = 2;
  const past = await del();
  assert.deepEqual([past.status, past.code], [409, 'EVENT_HAS_TICKETS']);
  assert.match(past.error, /stays in your past events/);
  assert.doesNotMatch(past.error, /endpoint/i);

  eventDate = '2099-01-01T10:00:00Z';
  assert.match((await del()).error, /use Cancel event instead/);
  assert.equal(deleted, 0);

  tickets = 0;
  raceTicket = true;
  assert.equal((await del()).status, 409);
  raceTicket = false;
  assert.deepEqual([(await del()).success, deleted], [true, 1]);
});

test('the website never deletes events straight from the browser', () => {
  for (const file of ['src/lib/event-service.ts', 'src/lib/dashboard-service.ts']) {
    const source = readFileSync(file, 'utf8');
    const body = source.slice(source.indexOf('async deleteEvent('), source.indexOf('\n  }\n', source.indexOf('async deleteEvent(')));
    assert.match(body, /deleteEventViaApi/, file);
    assert.doesNotMatch(body, /\.delete\(\)/, file);
  }
});
