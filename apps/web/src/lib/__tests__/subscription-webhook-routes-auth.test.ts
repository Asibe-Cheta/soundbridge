import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

/**
 * Route-level checks that a forged RevenueCat event is rejected BEFORE any
 * database access. Supabase env points at an unroutable host so an accidental
 * DB call would fail loudly rather than touch anything real.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key';

const forgedPurchase = JSON.stringify({
  event: {
    type: 'INITIAL_PURCHASE',
    app_user_id: '00000000-0000-0000-0000-000000000000',
    product_id: 'unlimited_annual',
  },
});

function req(url: string, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: forgedPurchase,
  });
}

test('/api/webhooks/revenuecat: 401 when REVENUECAT_WEBHOOK_AUTHORIZATION is not set', async () => {
  delete process.env.REVENUECAT_WEBHOOK_AUTHORIZATION;
  const { POST } = await import('../../../app/api/webhooks/revenuecat/route');
  const res = await POST(req('https://x.test/api/webhooks/revenuecat', { authorization: 'Bearer anything' }));
  assert.equal(res.status, 401);
});

test('/api/webhooks/revenuecat: 401 on missing or wrong header when the secret is set', async () => {
  process.env.REVENUECAT_WEBHOOK_AUTHORIZATION = 'rc-secret';
  const { POST } = await import('../../../app/api/webhooks/revenuecat/route');
  assert.equal((await POST(req('https://x.test/api/webhooks/revenuecat'))).status, 401);
  assert.equal(
    (await POST(req('https://x.test/api/webhooks/revenuecat', { authorization: 'Bearer nope' }))).status,
    401,
  );
});

test('/api/webhooks/subscription: a RevenueCat-shaped body with NO Authorization header is rejected', async () => {
  process.env.REVENUECAT_WEBHOOK_SECRET = 'rc-secret';
  const { POST } = await import('../../../app/api/webhooks/subscription/route');
  const res = await POST(req('https://x.test/api/webhooks/subscription'));
  assert.equal(res.status, 401);
});

test('/api/webhooks/subscription: RevenueCat branch fails closed when no secret is configured', async () => {
  delete process.env.REVENUECAT_WEBHOOK_SECRET;
  delete process.env.REVENUECAT_WEBHOOK_AUTHORIZATION;
  const { POST } = await import('../../../app/api/webhooks/subscription/route');
  const res = await POST(req('https://x.test/api/webhooks/subscription', { authorization: 'Bearer anything' }));
  assert.equal(res.status, 401);
});

test('/api/webhooks/subscription: wrong RevenueCat secret is rejected', async () => {
  process.env.REVENUECAT_WEBHOOK_SECRET = 'rc-secret';
  const { POST } = await import('../../../app/api/webhooks/subscription/route');
  const res = await POST(req('https://x.test/api/webhooks/subscription', { authorization: 'Bearer wrong' }));
  assert.equal(res.status, 401);
});
