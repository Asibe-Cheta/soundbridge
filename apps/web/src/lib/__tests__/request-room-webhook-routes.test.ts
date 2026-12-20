import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Stripe from 'stripe';
import { NextRequest } from 'next/server';

// Set before the routes load: they read the Stripe key once, at import.
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: 'whsec_test',
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'test',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test',
});
delete process.env.STRIPE_WEBHOOK_SECRET_MAIN;
delete process.env.STRIPE_WEBHOOK_SECRET_CONTENT_PURCHASES;

function makePi(overrides: Record<string, unknown> = {}): Stripe.PaymentIntent {
  return {
    id: 'pi_1',
    object: 'payment_intent',
    status: 'succeeded',
    amount: 1000,
    amount_received: 1000,
    currency: 'usd',
    payment_method: { type: 'card' },
    metadata: {
      charge_type: 'request_room_tip',
      session_id: 'session',
      creator_id: 'creator',
      song_request: 'Song',
      tipper_name: 'Fan',
      lead_email: 'fan@example.test',
      gdpr_consent: 'true',
    },
    ...overrides,
  } as unknown as Stripe.PaymentIntent;
}

// The two real webhook routes, with a signed event and every network call answered by the test.
for (const route of ['stripe', 'payments'] as const) {
  test(`/api/${route}/webhook: 500 when the credit fails so Stripe retries, 200 when saved or held`, async () => {
    const { default: StripeSdk } = await import('stripe');
    const sdk = new StripeSdk('sk_test_fake');
    let signature = '';
    // next/headers only works inside a running Next server.
    const headersPath = require.resolve('next/headers');
    require.cache[headersPath] = {
      id: headersPath, filename: headersPath, loaded: true,
      exports: { headers: async () => new Headers({ 'stripe-signature': signature }) },
    } as unknown as NodeJS.Module;
    const { POST } = route === 'stripe'
      ? await import('../../../app/api/stripe/webhook/route')
      : await import('../../../app/api/payments/webhook/route');

    const realFetch = globalThis.fetch;
    let creditWorks = false;
    const creditCalls: Record<string, unknown>[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url);
      if (path.includes('/rpc/finalize_request_room_payment')) {
        creditCalls.push(JSON.parse(String(init?.body)));
        return creditWorks ? Response.json({}) : Response.json({ message: 'db down' }, { status: 500 });
      }
      if (path.includes('/tip_finalize_failures')) return new Response(null, { status: 201 });
      throw new Error(`unexpected request: ${path}`);
    }) as typeof fetch;
    const send = (pi: Stripe.PaymentIntent) => {
      const body = JSON.stringify({ id: 'evt', object: 'event', type: 'payment_intent.succeeded', data: { object: pi } });
      signature = sdk.webhooks.generateTestHeaderString({ payload: body, secret: 'whsec_test' });
      return POST(new NextRequest('https://x.test/webhook', {
        method: 'POST', body, headers: { 'stripe-signature': signature } }));
    };
    try {
      assert.equal((await send(makePi())).status, 500);
      creditWorks = true;
      assert.equal((await send(makePi())).status, 200);
      assert.deepEqual(creditCalls.map((c) => [c.p_payment_id, c.p_gross_minor, c.p_platform_fee_minor]),
        [['pi_1', 1000, 150], ['pi_1', 1000, 150]]);
      assert.equal((await send(makePi({ currency: 'ngn' }))).status, 200);
      assert.equal(creditCalls.length, 2);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
}
