import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

type Call = { method: string; path: string; body: any };

/** Fake Supabase: signed-in user, plus a responder for table calls. Records every call. */
function fakeSupabase(userId: string, respond: (c: Call, wantsObject: boolean) => unknown) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({ id: userId, aud: 'authenticated' });
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const call = { method, path: url.pathname.replace('/rest/v1/', ''), body };
    calls.push(call);
    const accept = new Headers(init?.headers).get('accept') ?? '';
    return Response.json(respond(call, accept.includes('vnd.pgrst.object')) ?? []);
  }) as typeof fetch;
  return calls;
}

const authed = (url: string, method: string, body?: object) =>
  new NextRequest(url, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

test('connection request: a signed-in user can send one (it used to crash before reading the request)', async () => {
  const { POST } = await import('../../../app/api/connections/request/route');
  const calls = fakeSupabase('me', (c, wantsObject) => {
    if (c.path === 'connection_requests' && c.method === 'POST') {
      return { id: 'req-1', recipient_id: 'them', status: 'pending', created_at: '2026-12-24T00:00:00Z' };
    }
    if (c.path === 'profiles') return wantsObject ? { display_name: 'Me', username: 'me' } : [{ display_name: 'Me', username: 'me' }];
    return wantsObject ? null : [];
  });
  const r = await POST(authed('https://x.test/api/connections/request', 'POST', { recipient_id: 'them', message: 'hi' }));
  const json = await r.json();
  assert.equal(r.status, 200, JSON.stringify(json));
  assert.deepEqual(json.data.request, { id: 'req-1', recipient_id: 'them', status: 'pending', created_at: '2026-12-24T00:00:00Z' });
  const insert = calls.find((c) => c.path === 'connection_requests' && c.method === 'POST');
  assert.equal(insert?.body.requester_id, 'me');
  assert.equal(insert?.body.recipient_id, 'them');
});

test('connection request: still refuses yourself and a missing recipient', async () => {
  const { POST } = await import('../../../app/api/connections/request/route');
  fakeSupabase('me', () => []);
  assert.equal((await POST(authed('https://x.test/x', 'POST', {}))).status, 400);
  assert.equal((await POST(authed('https://x.test/x', 'POST', { recipient_id: 'me' }))).status, 400);
});

test('location: a successful save returns success (it used to return 500 after saving)', async () => {
  const { PUT } = await import('../../../app/api/user/location/route');
  const calls = fakeSupabase('me', () => []);
  const r = await PUT(authed('https://x.test/api/user/location', 'PUT', { latitude: 6.5, longitude: 3.4, source: 'gps' }));
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  assert.equal((await r.json()).success, true);
  assert.ok(calls.some((c) => c.path === 'profiles' && c.method === 'PATCH' && c.body.latitude === 6.5));
});

test('location: a database error is still reported as an error', async () => {
  const { PUT } = await import('../../../app/api/user/location/route');
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input).includes('/auth/v1/user')) return Response.json({ id: 'me', aud: 'authenticated' });
    return Response.json({ message: 'db down', code: 'XX000' }, { status: 500 });
  }) as typeof fetch;
  const r = await PUT(authed('https://x.test/api/user/location', 'PUT', { latitude: 1, longitude: 2 }));
  assert.equal(r.status, 500);
});

test('upload limits: the class the route calls is imported and returns the tier limits and rules', async () => {
  const { UploadValidationService } = await import('../upload-validation');
  const limits = UploadValidationService.getTierLimits('free');
  assert.ok(limits && typeof limits === 'object');
  assert.ok(UploadValidationService.getValidationRules().tierBased.free);
  const src = readFileSync(path.resolve(__dirname, '../../../app/api/upload/validate/route.ts'), 'utf8');
  assert.match(src, /import \{ UploadValidationService, uploadValidationService \} from/);
});

const WEB = path.resolve(__dirname, '../../..');
test('admin-notify helpers have their own database client and only read columns that exist', () => {
  for (const f of ['app/api/copyright/flag/route.ts', 'app/api/copyright/report/route.ts', 'app/api/dmca/takedown/route.ts', 'app/api/reports/content/route.ts']) {
    const src = readFileSync(path.join(WEB, f), 'utf8');
    const helper = src.slice(src.indexOf('async function sendAdminNotification('));
    const body = helper.slice(0, helper.indexOf('\n}\n'));
    assert.match(body, /const supabase = getSupabase\(\);/, f);
    assert.match(body, /\.select\('display_name'\)/, f);
    assert.match(body, /\.in\('role', \['admin', 'legal_admin', 'moderator'\]/, `${f}: same recipients`);
    assert.match(body, /catch \(error\)/, `${f}: a failed notification must not fail the report`);
  }
});
