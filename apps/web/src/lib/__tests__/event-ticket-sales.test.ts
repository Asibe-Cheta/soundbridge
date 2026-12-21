import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

test('ticket sales list loads for the organiser only, in real amounts and separate currencies', async () => {
  const { GET } = await import('../../../app/api/events/[id]/tickets/route');
  let caller = 'organiser';
  const row = (id: string, currency: string, amount_paid: number, organizer_amount: number, status = 'active') => ({
    id, currency, amount_paid, organizer_amount, status, quantity: 1, profiles: { display_name: 'Fan', username: 'fan' },
  });
  let rows = [row('1', 'GBP', 10.1, 8.59), row('2', 'GBP', 10.2, 8.67, 'used'), row('3', 'GHS', 100, 85), row('4', 'GBP', 5, 4.25, 'refunded')];

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({ id: caller, aud: 'authenticated' });
    if (url.pathname.endsWith('/events')) return Response.json({ id: 'e1', title: 'Show', creator_id: 'organiser', price_gbp: 10 });
    // The live profiles table has neither of these, so asking for one fails, as it does live.
    if (/full_name|email/.test(url.searchParams.get('select') ?? '')) return Response.json({ code: '42703', message: 'column does not exist' }, { status: 400 });
    return Response.json(rows);
  }) as typeof fetch;

  const load = async () => {
    const response = await GET(new NextRequest('https://x.test', { headers: { authorization: 'Bearer token' } }), { params: Promise.resolve({ id: 'e1' }) });
    return { status: response.status, body: await response.json() };
  };

  const { status, body } = await load();
  assert.equal(status, 200);
  assert.deepEqual(body.statistics.revenue, [{ currency: 'GBP', amount: 17.26 }, { currency: 'GHS', amount: 85 }]);
  assert.deepEqual(body.statistics.refunded, [{ currency: 'GBP', amount: 5 }]);
  assert.deepEqual([body.statistics.total_tickets_sold, body.tickets[0].buyer_name, 'buyer_email' in body.tickets[0]], [3, 'Fan', false]);

  rows = [];
  assert.deepEqual((await load()).body.statistics.revenue, [{ currency: 'GBP', amount: 0 }]);
  caller = 'someone-else';
  assert.equal((await load()).status, 403);
});
