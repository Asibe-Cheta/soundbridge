import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

// Set before the routes load: they read the Stripe key once, at import.
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: 'whsec_test',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test',
});
delete process.env.STRIPE_WEBHOOK_SECRET_MAIN;
delete process.env.STRIPE_WEBHOOK_SECRET_CONTENT_PURCHASES;

/** The two real Stripe webhook routes, given signed events. The money rules are tested against Postgres. */
async function setup(route: 'stripe' | 'payments') {
  let signature = '';
  const headersPath = require.resolve('next/headers'); // only works inside a running Next server
  require.cache[headersPath] = {
    id: headersPath, filename: headersPath, loaded: true,
    exports: { headers: async () => new Headers({ 'stripe-signature': signature }) },
  } as unknown as NodeJS.Module;
  const { stripe } = await import('@/src/lib/stripe');
  const refund = { id: 're_1', amount: 400, currency: 'usd', status: 'succeeded', charge: 'ch_1', payment_intent: 'pi_1', created: 1 };
  Object.assign(stripe!.charges, { retrieve: async () => ({ id: 'ch_1', amount: 1000, payment_intent: 'pi_1', refunded: false }) });
  Object.assign(stripe!.refunds, { list: () => (async function* () { yield refund; })() });
  const { POST } = route === 'stripe'
    ? await import('../../../app/api/stripe/webhook/route')
    : await import('../../../app/api/payments/webhook/route');

  const recorded: Record<string, unknown>[] = [];
  const state = { databaseWorks: true };
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes('/rpc/record_payment_reversal')) {
      if (!state.databaseWorks) return Response.json({ message: 'down' }, { status: 500 });
      recorded.push(JSON.parse(String(init?.body)));
      return Response.json({ needs_attention: [] });
    }
    return Response.json([]);
  }) as typeof fetch;
  const send = async (type: string, object: object) => {
    const body = JSON.stringify({ id: 'evt', object: 'event', type, data: { object } });
    signature = stripe!.webhooks.generateTestHeaderString({ payload: body, secret: 'whsec_test' });
    return (await POST(new NextRequest('https://x.test', { method: 'POST', body, headers: { 'stripe-signature': signature } }))).status;
  };
  return { send, recorded, refund, state };
}

test('/api/stripe/webhook: every refund and dispute event reaches the ledger, and a failure answers 500', async () => {
  const { send, recorded, refund, state } = await setup('stripe');
  for (const type of ['refund.created', 'refund.updated', 'refund.failed']) assert.equal(await send(type, refund), 200);
  assert.equal(await send('charge.refunded', { id: 'ch_1', payment_intent: 'pi_1' }), 200);
  assert.equal(recorded.length, 4);
  assert.ok(recorded.every((r) => r.p_id === 're_1' && r.p_amount_minor === 400 && r.p_gross_minor === 1000 && r.p_state === 'final'));

  const dispute = { id: 'du_1', charge: 'ch_1', amount: 1000, currency: 'usd', balance_transactions: [{ fee: 1500 }] };
  assert.equal(await send('charge.dispute.created', { ...dispute, status: 'needs_response' }), 200);
  assert.equal(await send('charge.dispute.closed', { ...dispute, status: 'lost' }), 200);
  assert.deepEqual(recorded.slice(4).map((r) => [r.p_kind, r.p_state, r.p_provider_fee_minor]), [['dispute', 'open', 1500], ['dispute', 'final', 1500]]);

  state.databaseWorks = false;
  for (const type of ['refund.created', 'charge.refunded']) assert.equal(await send(type, { ...refund, id: type === 'charge.refunded' ? 'ch_1' : 're_1' }), 500);
  assert.equal(await send('charge.dispute.created', { ...dispute, status: 'needs_response' }), 500);
});

test('/api/payments/webhook: charge.refunded reaches the ledger, and a failure answers 500', async () => {
  const { send, recorded, state } = await setup('payments');
  assert.equal(await send('charge.refunded', { id: 'ch_1' }), 200);
  assert.equal(recorded.length, 1);
  state.databaseWorks = false;
  assert.equal(await send('charge.refunded', { id: 'ch_1' }), 500);
});
