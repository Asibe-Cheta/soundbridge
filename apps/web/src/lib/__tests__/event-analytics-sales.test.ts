import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

test('event performance counts real, unrefunded tickets and keeps currencies apart', async () => {
  const { GET } = await import('../../../app/api/events/[id]/analytics/route');
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({ id: 'organiser', aud: 'authenticated' });
    if (url.pathname.endsWith('/events')) return Response.json({ id: 'e1', creator_id: 'organiser' });
    if (url.pathname.endsWith('/event_analytics')) return Response.json({ event_id: 'e1', ticket_sales_count: 9, ticket_sales_revenue: 99, event_page_views: 10 });
    assert.equal(url.searchParams.get('status'), 'in.(active,used)');
    return Response.json([
      { quantity: 1, amount_paid: 1, organizer_amount: 0.85, currency: 'GBP' },
      { quantity: 1, amount_paid: 1.1, organizer_amount: 0.94, currency: 'GBP' },
      { quantity: 1, amount_paid: 100, organizer_amount: 85, currency: 'GHS' },
    ]);
  }) as typeof fetch;

  const r = await GET(new NextRequest('https://x.test', { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id: 'e1' }) });
  const { data } = await r.json();
  assert.equal(data.ticket_sales_count, 3);
  assert.equal(data.page_to_purchase_rate_percent, 30);
  assert.deepEqual(data.ticket_sales_by_currency, [
    { currency: 'GBP', paid: 2.1, organiser: 1.79 }, { currency: 'GHS', paid: 100, organiser: 85 },
  ]);
});
