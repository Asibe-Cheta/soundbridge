import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon',
});

const FAN_ID = '11111111-1111-4111-8111-111111111111';
// Someone else entirely. They must never appear in a response or a log line.
const OTHER_ID = '99999999-9999-4999-8999-999999999999';

// What Supabase's password sign-in does: only an account with this exact password signs in.
// Google-only and password-not-set accounts (google-only@, no-password@ below) have no password
// here, so they get the same "invalid_credentials" as a wrong password, as on real Supabase.
const PASSWORDS: Record<string, string> = { 'fan@example.test': 'right-pass' };

type Call = { method: string; path: string; scope: string | null; token: string | null };

async function setup() {
  const { POST } = await import('../../../app/api/auth/login-initiate/route');
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const token = (new Headers(init?.headers).get('authorization') ?? '').replace('Bearer ', '') || null;
    calls.push({ method, path: url.pathname, scope: url.searchParams.get('scope'), token });
    if (method === 'POST' && url.pathname === '/auth/v1/token') {
      const { email, password } = JSON.parse(String(init?.body));
      if (PASSWORDS[email] !== password) {
        return Response.json(
          { code: 'invalid_credentials', error_code: 'invalid_credentials', msg: 'Invalid login credentials' },
          { status: 400 },
        );
      }
      return Response.json({
        access_token: 'access-token-fan', token_type: 'bearer', expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'refresh-token-fan',
        user: { id: FAN_ID, aud: 'authenticated', email, app_metadata: { providers: ['email'] }, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
      });
    }
    if (method === 'POST' && url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 });
    // An unfiltered user list whose first entry is somebody else (what the old lookup picked).
    if (method === 'GET' && url.pathname === '/auth/v1/admin/users') {
      return Response.json({ users: [{ id: OTHER_ID, email: 'other@example.test', app_metadata: { providers: ['google'] } }] });
    }
    // No 2FA secret on file.
    if (url.pathname === '/rest/v1/two_factor_secrets') return Response.json(null);
    return Response.json(null);
  }) as typeof fetch;

  const login = async (email: string, password: string) => {
    calls.length = 0;
    const logged: string[] = [];
    const saved = { log: console.log, warn: console.warn, error: console.error };
    const capture = (...args: unknown[]) => { logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
    console.log = capture; console.warn = capture; console.error = capture;
    try {
      const r = await POST(new NextRequest('https://x.test/api/auth/login-initiate', {
        method: 'POST', body: JSON.stringify({ email, password }), headers: { 'content-type': 'application/json' },
      }));
      return { status: r.status, json: await r.json(), logged: logged.join('\n'), calls: [...calls] };
    } finally {
      Object.assign(console, saved);
    }
  };
  return { login };
}

const GENERIC = { success: false, error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' };

function assertGenericRejection(r: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['login']>>, typedEmail: string) {
  assert.equal(r.status, 401);
  assert.deepEqual(r.json, GENERIC);
  assert.ok(!r.calls.some((c) => c.path.startsWith('/auth/v1/admin/users')), 'no account lookup');
  assert.ok(!r.logged.includes(OTHER_ID), 'never logs another user id');
  assert.ok(!r.logged.includes(typedEmail), 'does not log the typed email');
}

test('right email and password: signs in that account and returns its tokens', async () => {
  const { login } = await setup();
  const r = await login('Fan@Example.test ', 'right-pass');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.success, true);
  assert.equal(r.json.requires2FA, false);
  assert.equal(r.json.data.user.id, FAN_ID);
  assert.equal(r.json.data.accessToken, 'access-token-fan');
  assert.ok(!r.logged.includes(OTHER_ID));
});

test('right email, wrong password: generic answer', async () => {
  const { login } = await setup();
  assertGenericRejection(await login('fan@example.test', 'wrong-pass'), 'fan@example.test');
});

test('unknown email: exactly the same answer as a wrong password', async () => {
  const { login } = await setup();
  const unknown = await login('nobody@example.test', 'whatever');
  const wrong = await login('fan@example.test', 'wrong-pass');
  assertGenericRejection(unknown, 'nobody@example.test');
  assert.deepEqual(unknown.json, wrong.json);
  assert.equal(unknown.status, wrong.status);
});

test('Google-only account: same answer, does not reveal the account exists', async () => {
  const { login } = await setup();
  assertGenericRejection(await login('google-only@example.test', 'anything'), 'google-only@example.test');
});

test('password-not-set account: same answer, does not reveal the account exists', async () => {
  const { login } = await setup();
  assertGenericRejection(await login('no-password@example.test', 'anything'), 'no-password@example.test');
});

test('a login does not end the person\'s other sessions: only the credential-check session is signed out', async () => {
  const { login } = await setup();
  const r = await login('fan@example.test', 'right-pass');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const logouts = r.calls.filter((c) => c.path === '/auth/v1/logout');
  // Exactly one sign-out, of the temporary session (its own token), with scope local.
  assert.deepEqual(logouts.map((c) => ({ scope: c.scope, token: c.token })), [{ scope: 'local', token: 'access-token-fan' }]);
  assert.ok(!r.calls.some((c) => c.scope === 'global' || c.scope === 'others'), 'never a global sign-out');
  assert.ok(!r.calls.some((c) => c.path.startsWith('/auth/v1/admin/')), 'no admin sign-out');
});
