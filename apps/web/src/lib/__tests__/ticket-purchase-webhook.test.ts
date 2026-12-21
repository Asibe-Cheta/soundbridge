import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

// Set before the route loads: it reads the Stripe key once, at import.
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: 'whsec_test',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test',
});
delete process.env.STRIPE_WEBHOOK_SECRET_MAIN;
delete process.env.STRIPE_WEBHOOK_SECRET_CONTENT_PURCHASES;

test('Stripe webhook saves tickets the phone never confirmed, and asks for a resend when it cannot', async () => {
  let signature = '';
  const path = require.resolve('next/headers'); // only works inside a running Next server
  require.cache[path] = { id: path, filename: path, loaded: true,
    exports: { headers: async () => new Headers({ 'stripe-signature': signature }) } } as unknown as NodeJS.Module;
  const { stripe } = await import('@/src/lib/stripe');
  let refunded = false;
  Object.assign(stripe!.charges, { retrieve: async () => ({ refunded }) });
  Object.assign(stripe!.paymentMethods, { retrieve: async () => ({ type: 'card' }) });
  const { POST } = await import('../../../app/api/stripe/webhook/route');

  const saved: any[] = [];
  let databaseWorks = true;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes('/rpc/finalize_ticket_purchase')) return Response.json([]);
    if (!databaseWorks) return Response.json({ message: 'down' }, { status: 500 });
    saved.push(JSON.parse(String(init?.body)));
    return Response.json({ created: false, tickets: [] });
  }) as typeof fetch;
  const send = async (metadata: object) => {
    const object = { id: 'pi_1', object: 'payment_intent', status: 'succeeded', amount: 2000, currency: 'gbp', latest_charge: 'ch_1', payment_method: 'pm_1', transfer_data: { destination: 'acct' }, metadata };
    const body = JSON.stringify({ id: 'evt', object: 'event', type: 'payment_intent.succeeded', data: { object } });
    signature = stripe!.webhooks.generateTestHeaderString({ payload: body, secret: 'whsec_test' });
    return (await POST(new NextRequest('https://x.test', { method: 'POST', body, headers: { 'stripe-signature': signature } }))).status;
  };
  const ticket = { charge_type: 'event_ticket', eventId: 'e1', userId: 'u1', quantity: '2' };

  assert.equal(await send(ticket), 200);
  assert.deepEqual([saved.length, saved[0].p_quantity, saved[0].p_credit_wallet, saved[0].p_ticket_total_minor], [1, 2, false, 2000]);
  assert.equal(await send({ charge_type: 'event_ticket', is_bundle: 'true', event_id: 'e1' }), 200);
  refunded = true;
  assert.equal(await send(ticket), 200);
  assert.equal(saved.length, 1);
  refunded = false;
  databaseWorks = false;
  assert.equal(await send(ticket), 500);
});
