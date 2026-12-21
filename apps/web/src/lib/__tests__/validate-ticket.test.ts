import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

// Columns the live profiles table really has. Asking for any other fails, as it does live.
const PROFILE_COLUMNS = ['id', 'display_name', 'username'];

test('door scan lets each ticket in once, and never calls a real ticket invalid because of a fault', async () => {
  const { POST } = await import('../../../app/api/events/validate-ticket/route');
  const row: any = { id: 't1', event_id: 'e1', user_id: 'fan', ticket_code: 'EVT-ABC123', quantity: 1, status: 'active', used_at: null };
  let caller = 'organiser';
  let savesWork = true;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({ id: caller, aud: 'authenticated' });
    if (url.pathname.endsWith('/events')) return Response.json({ creator_id: 'organiser' });
    if (init?.method === 'PATCH') {
      if (!savesWork) return Response.json({ message: 'down' }, { status: 500 });
      assert.equal(url.searchParams.get('status'), 'eq.active');
      // What the real database API sends when one row was asked for and none matched.
      if (row.status !== 'active') return Response.json({ code: 'PGRST116', details: 'The result contains 0 rows', message: 'none' }, { status: 406 });
      Object.assign(row, JSON.parse(String(init.body)));
      return Response.json(row);
    }
    const asked = /user:profiles![^(]*\(([^)]*)\)/.exec(url.searchParams.get('select') ?? '')?.[1].split(',') ?? [];
    const missing = asked.find((column) => !PROFILE_COLUMNS.includes(column));
    if (missing) return Response.json({ code: '42703', message: `column profiles.${missing} does not exist` }, { status: 400 });
    if (url.searchParams.get('id')) return Response.json(row);
    if (url.searchParams.get('ticket_code') !== `eq.${row.ticket_code}`) return Response.json([]);
    return Response.json([{ ...row, user: { id: 'fan', display_name: 'Fan', username: 'fan' }, event: { id: 'e1', title: 'Show' } }]);
  }) as typeof fetch;

  const scan = async (ticketCode = 'EVT-ABC123') => {
    const response = await POST(new NextRequest('https://x.test', {
      method: 'POST', body: JSON.stringify({ ticketCode }), headers: { authorization: 'Bearer token' },
    }));
    return { status: response.status, ...(await response.json()) };
  };

  assert.equal((await scan('EVT-NOPE')).message, 'Invalid ticket code');
  caller = 'someone-else';
  assert.equal((await scan()).status, 403);
  caller = 'organiser';
  savesWork = false;
  assert.equal((await scan()).status, 500);
  savesWork = true;
  assert.equal(row.status, 'active');

  // Two doors scanning the same ticket together: exactly one lets the person in.
  const together = await Promise.all([scan(' EVT-ABC123 '), scan()]);
  assert.deepEqual(together.map((r) => r.valid).sort(), [false, true]);
  const again = await scan();
  assert.deepEqual([again.valid, again.already_used], [false, true]);
  assert.match(again.message, /^Ticket already used at .* UTC$/);
  assert.equal('email' in again.ticket.user, false);

  row.status = 'refunded';
  assert.deepEqual([(await scan()).valid, (await scan()).message], [false, 'Ticket is refunded']);
});
