import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon',
  NEXT_PUBLIC_SITE_URL: 'https://soundbridge.live',
});

const PARTNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PARTNER_ID = '22222222-2222-4222-8222-222222222222';
const NON_PARTNER_ID = '99999999-9999-4999-8999-999999999999';

// Auth accounts by id. NON_PARTNER has an account but no partner record.
const ACCOUNTS: Record<string, string> = {
  [OTHER_PARTNER_ID]: 'other.partner@example.test',
  [PARTNER_ID]: 'Partner@Example.test',
  [NON_PARTNER_ID]: 'listener@example.test',
};
const PARTNERS = [
  { user_id: OTHER_PARTNER_ID, referral_code: 'otherpartner', referral_link: null },
  { user_id: PARTNER_ID, referral_code: 'Matilda', referral_link: null },
];

type Call = { method: string; path: string };

async function setup(opts: { authDown?: boolean } = {}) {
  const { POST } = await import('../../../app/api/partners/qr-lookup/route');
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ method: init?.method ?? 'GET', path: url.pathname });
    if (url.pathname === '/rest/v1/partners') return Response.json(PARTNERS);
    const m = url.pathname.match(/^\/auth\/v1\/admin\/users\/([0-9a-f-]+)$/);
    if (m) {
      if (opts.authDown) return Response.json({ msg: 'unavailable' }, { status: 503 });
      const email = ACCOUNTS[m[1]];
      if (!email) return Response.json({ msg: 'User not found' }, { status: 404 });
      return Response.json({ id: m[1], aud: 'authenticated', email, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' });
    }
    // Unfiltered user list: the old code took the first entry (somebody else).
    if (url.pathname === '/auth/v1/admin/users') {
      return Response.json({ users: [{ id: NON_PARTNER_ID, email: 'listener@example.test', app_metadata: {} }] });
    }
    if (url.pathname === '/rest/v1/profiles') {
      const id = (url.searchParams.get('id') ?? '').replace('eq.', '');
      return Response.json(id === PARTNER_ID ? { display_name: 'Matilda A', username: 'matilda' } : null);
    }
    return Response.json(null);
  }) as typeof fetch;

  const lookup = async (email: string) => {
    calls.length = 0;
    const logged: string[] = [];
    const saved = { log: console.log, warn: console.warn, error: console.error };
    const capture = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ')); };
    console.log = capture; console.warn = capture; console.error = capture;
    try {
      const r = await POST(new NextRequest('https://x.test/api/partners/qr-lookup', {
        method: 'POST', body: JSON.stringify({ email }), headers: { 'content-type': 'application/json' },
      }));
      return { status: r.status, json: await r.json(), logged: logged.join('\n'), calls: [...calls] };
    } finally {
      Object.assign(console, saved);
    }
  };
  return { lookup };
}

const NOT_A_PARTNER = { success: false, error: 'This email is not registered as a SoundBridge partner.' };

function assertNoOtherIdsLoggedOrListed(r: { logged: string; calls: Call[] }) {
  for (const id of [PARTNER_ID, OTHER_PARTNER_ID, NON_PARTNER_ID]) assert.ok(!r.logged.includes(id), `logs no user id (${id})`);
  assert.ok(!r.calls.some((c) => c.path === '/auth/v1/admin/users'), 'never lists all users');
}

test('a partner gets their own QR code (email case and spaces ignored)', async () => {
  const { lookup } = await setup();
  const r = await lookup('  partner@example.TEST ');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, {
    success: true,
    data: { displayName: 'Matilda A', referralCode: 'matilda', qrUrl: 'https://soundbridge.live/join?ref=matilda' },
  });
  assertNoOtherIdsLoggedOrListed(r);
});

test('an unknown email and a non-partner account get exactly the same answer', async () => {
  const { lookup } = await setup();
  const unknown = await lookup('nobody@example.test');
  const nonPartner = await lookup('listener@example.test');
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.json, NOT_A_PARTNER);
  assert.equal(nonPartner.status, unknown.status);
  assert.deepEqual(nonPartner.json, unknown.json);
  assertNoOtherIdsLoggedOrListed(unknown);
  assertNoOtherIdsLoggedOrListed(nonPartner);
});

test('if accounts cannot be read, it says so instead of "not a partner"', async () => {
  const { lookup } = await setup({ authDown: true });
  const r = await lookup('partner@example.test');
  assert.equal(r.status, 500);
  assert.deepEqual(r.json, { success: false, error: 'Could not verify partner account.' });
  assertNoOtherIdsLoggedOrListed(r);
});
