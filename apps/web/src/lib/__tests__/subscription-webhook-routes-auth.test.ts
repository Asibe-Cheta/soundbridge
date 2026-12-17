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
  process.env.REVENUECAT_WEBHOOK_AUTHORIZATION = 'rc-secret';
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
  process.env.REVENUECAT_WEBHOOK_AUTHORIZATION = 'rc-secret';
  const { POST } = await import('../../../app/api/webhooks/subscription/route');
  const res = await POST(req('https://x.test/api/webhooks/subscription', { authorization: 'Bearer wrong' }));
  assert.equal(res.status, 401);
});

test('/api/webhooks/subscription: REVENUECAT_WEBHOOK_SECRET is no longer read', async () => {
  delete process.env.REVENUECAT_WEBHOOK_AUTHORIZATION;
  process.env.REVENUECAT_WEBHOOK_SECRET = 'old-secret';
  const { POST } = await import('../../../app/api/webhooks/subscription/route');
  const res = await POST(req('https://x.test/api/webhooks/subscription', { authorization: 'Bearer old-secret' }));
  assert.equal(res.status, 401);
  delete process.env.REVENUECAT_WEBHOOK_SECRET;
});

test('both endpoints accept the same REVENUECAT_WEBHOOK_AUTHORIZATION value', async () => {
  process.env.REVENUECAT_WEBHOOK_AUTHORIZATION = 'shared-secret';
  process.env.REVENUECAT_WEBHOOK_SECRET = 'a-different-old-value';
  // A TEST event is ignored by both handlers before any database access.
  const testEvent = JSON.stringify({ event: { type: 'TEST', app_user_id: '00000000-0000-0000-0000-000000000000' } });
  const mk = (url: string, auth: string) =>
    new NextRequest(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: auth }, body: testEvent });
  const rc = await import('../../../app/api/webhooks/revenuecat/route');
  const legacy = await import('../../../app/api/webhooks/subscription/route');
  for (const auth of ['shared-secret', 'Bearer shared-secret']) {
    assert.equal((await rc.POST(mk('https://x.test/api/webhooks/revenuecat', auth))).status, 200);
    assert.equal((await legacy.POST(mk('https://x.test/api/webhooks/subscription', auth))).status, 200);
  }
  assert.equal((await legacy.POST(mk('https://x.test/api/webhooks/subscription', 'Bearer a-different-old-value'))).status, 401);
  delete process.env.REVENUECAT_WEBHOOK_SECRET;
});
