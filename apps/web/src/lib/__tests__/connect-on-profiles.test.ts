import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { JSDOM } from 'jsdom';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

type Call = { as: 'service' | 'user'; method: string; path: string; query: URLSearchParams; body: any; prefer: string };

function fakeSupabase(userId: string, respond: (c: Call, wantsObject: boolean) => unknown) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    if (url.pathname.endsWith('/auth/v1/user')) return Response.json({ id: userId, aud: 'authenticated' });
    const as = headers.get('authorization') === 'Bearer service' ? 'service' : 'user';
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const call: Call = { as, method, path: url.pathname.replace('/rest/v1/', ''), query: url.searchParams, body, prefer: headers.get('prefer') ?? '' };
    calls.push(call);
    const wantsObject = (headers.get('accept') ?? '').includes('vnd.pgrst.object');
    const out = respond(call, wantsObject);
    if (out instanceof Response) return out;
    return Response.json(out ?? (wantsObject ? null : []));
  }) as typeof fetch;
  return calls;
}

const req = (url: string, method = 'GET', body?: object) =>
  new NextRequest(url, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

const ME = '11111111-1111-1111-1111-111111111111';
const THEM = '22222222-2222-2222-2222-222222222222';

// ---------- status ----------

async function statusFor(follows: object[], pending: object[]) {
  const { GET } = await import('../../../app/api/connections/status/[userId]/route');
  fakeSupabase(ME, (c) => (c.path === 'follows' ? follows : c.path === 'connection_requests' ? pending : []));
  const r = await GET(req(`https://x.test/api/connections/status/${THEM}`), { params: Promise.resolve({ userId: THEM }) });
  return { status: r.status, json: await r.json() };
}

test('status: none, pending sent, pending received, connected', async () => {
  assert.deepEqual((await statusFor([], [])).json.data, { state: 'none' });
  assert.deepEqual((await statusFor([], [{ id: 'r1', requester_id: ME, recipient_id: THEM }])).json.data, { state: 'pending_sent', request_id: 'r1' });
  assert.deepEqual((await statusFor([], [{ id: 'r2', requester_id: THEM, recipient_id: ME }])).json.data, { state: 'pending_received', request_id: 'r2' });
  const both = [{ follower_id: ME, following_id: THEM }, { follower_id: THEM, following_id: ME }];
  assert.deepEqual((await statusFor(both, [])).json.data, { state: 'connected' });
  // Following one way only is not connected.
  assert.deepEqual((await statusFor([{ follower_id: ME, following_id: THEM }], [])).json.data, { state: 'none' });
});

test('status: bad id is refused, logged-out is refused', async () => {
  const { GET } = await import('../../../app/api/connections/status/[userId]/route');
  fakeSupabase(ME, () => []);
  const bad = await GET(req('https://x.test/x'), { params: Promise.resolve({ userId: 'x),or(1.eq.1' }) });
  assert.equal(bad.status, 400);
  globalThis.fetch = (async () => Response.json({ message: 'bad jwt' }, { status: 401 })) as typeof fetch;
  const r = await GET(req('https://x.test/x'), { params: Promise.resolve({ userId: THEM }) });
  assert.ok(r.status === 401 || r.status === 500);
  assert.notEqual(r.status, 200);
});

test('badgeLabel: nothing at 0, exact up to 20, then 20+', async () => {
  const { badgeLabel } = await import('../connection-status');
  assert.equal(badgeLabel(0), null);
  assert.equal(badgeLabel(3), '3');
  assert.equal(badgeLabel(20), '20');
  assert.equal(badgeLabel(21), '20+');
});

// ---------- sending follows the person ----------

test('send request: also follows the person (own follow, existing follow left alone)', async () => {
  const { POST } = await import('../../../app/api/connections/request/route');
  const calls = fakeSupabase(ME, (c, wantsObject) => {
    if (c.path === 'connection_requests' && c.method === 'POST') return { id: 'req-1', recipient_id: THEM, status: 'pending', created_at: 'now' };
    if (c.path === 'profiles') return wantsObject ? { display_name: 'Me', username: 'me' } : [];
    return wantsObject ? null : [];
  });
  const r = await POST(req('https://x.test/api/connections/request', 'POST', { recipient_id: THEM }));
  assert.equal(r.status, 200);
  const follow = calls.find((c) => c.path === 'follows' && c.method === 'POST');
  assert.equal(follow?.as, 'user');
  assert.deepEqual(follow?.body, { follower_id: ME, following_id: THEM });
  assert.match(follow!.prefer, /resolution=ignore-duplicates/);
});

test('send request: a failed follow does not undo the request', async () => {
  const { POST } = await import('../../../app/api/connections/request/route');
  fakeSupabase(ME, (c, wantsObject) => {
    if (c.path === 'connection_requests' && c.method === 'POST') return { id: 'req-1', recipient_id: THEM, status: 'pending', created_at: 'now' };
    if (c.path === 'follows' && c.method === 'POST') return Response.json({ message: 'nope' }, { status: 403 });
    return wantsObject ? null : [];
  });
  const r = await POST(req('https://x.test/api/connections/request', 'POST', { recipient_id: THEM }));
  assert.equal(r.status, 200);
});

// ---------- withdraw ----------

function cancelResponder(row: object | null) {
  return (c: Call) => (c.path === 'connection_requests' && c.method === 'GET' ? (row ? [row] : []) : []);
}

test('withdraw: the sender can withdraw a pending request (only that row, only while pending)', async () => {
  const { POST } = await import('../../../app/api/connections/requests/[id]/cancel/route');
  const calls = fakeSupabase(ME, cancelResponder({ id: 'r1', requester_id: ME, recipient_id: THEM, status: 'pending' }));
  const r = await POST(req('https://x.test/x', 'POST'), { params: Promise.resolve({ id: 'r1' }) });
  assert.equal(r.status, 200);
  const upd = calls.find((c) => c.method === 'PATCH');
  assert.equal(upd?.as, 'service');
  assert.equal(upd?.body.status, 'cancelled');
  assert.equal(upd?.query.get('id'), 'eq.r1');
  assert.equal(upd?.query.get('requester_id'), `eq.${ME}`);
  assert.equal(upd?.query.get('status'), 'eq.pending');
  // The follow made when sending is kept.
  assert.equal(calls.filter((c) => c.path === 'follows').length, 0);
  // The recipient's notification for this request is removed, nothing else.
  const del = calls.find((c) => c.path === 'notifications' && c.method === 'DELETE');
  assert.equal(del?.as, 'service');
  assert.equal(del?.query.get('user_id'), `eq.${THEM}`);
  assert.equal(del?.query.get('type'), 'eq.connection_request');
  assert.equal(del?.query.get('related_id'), 'eq.r1');
});

test('withdraw: still succeeds if removing the notification fails', async () => {
  const { POST } = await import('../../../app/api/connections/requests/[id]/cancel/route');
  fakeSupabase(ME, (c) => {
    if (c.path === 'connection_requests' && c.method === 'GET') return [{ id: 'r1', requester_id: ME, recipient_id: THEM, status: 'pending' }];
    if (c.path === 'notifications') return Response.json({ message: 'boom' }, { status: 500 });
    return [];
  });
  const r = await POST(req('https://x.test/x', 'POST'), { params: Promise.resolve({ id: 'r1' }) });
  assert.equal(r.status, 200);
});

test('withdraw: nobody else can, and a finished request cannot be withdrawn', async () => {
  const { POST } = await import('../../../app/api/connections/requests/[id]/cancel/route');
  let calls = fakeSupabase(ME, cancelResponder({ id: 'r1', requester_id: THEM, status: 'pending' }));
  assert.equal((await POST(req('https://x.test/x', 'POST'), { params: Promise.resolve({ id: 'r1' }) })).status, 403);
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0); // no update, no notification deleted

  calls = fakeSupabase(ME, cancelResponder({ id: 'r1', requester_id: ME, status: 'accepted' }));
  assert.equal((await POST(req('https://x.test/x', 'POST'), { params: Promise.resolve({ id: 'r1' }) })).status, 400);
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);

  calls = fakeSupabase(ME, cancelResponder(null));
  assert.equal((await POST(req('https://x.test/x', 'POST'), { params: Promise.resolve({ id: 'r1' }) })).status, 404);
});

// ---------- the button ----------

test('Connect button: Connect → Pending with "Invitation sent", Accept → Connected', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://x.test/creator/them' });
  const g = globalThis as any;
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'localStorage'];
  for (const k of keys) Object.defineProperty(g, k, { value: (dom.window as any)[k], configurable: true, writable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const browserPath = path.resolve(__dirname, '../supabase-browser.ts');
  const fake = new Module(browserPath);
  fake.filename = browserPath;
  fake.loaded = true;
  fake.exports = { createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) };
  require.cache[browserPath] = fake;

  let serverState: any = { state: 'none' };
  const posts: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    if (u.startsWith('/api/connections/status/')) return Response.json({ success: true, data: serverState });
    if (init?.method === 'POST') {
      posts.push(u);
      if (u === '/api/connections/request') return Response.json({ success: true, data: { request: { id: 'req-7' } } });
      return Response.json({ success: true });
    }
    return Response.json({});
  }) as typeof fetch;

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { ConnectButton } = await import('../../components/connections/ConnectButton');
  const settle = async () => { for (let i = 0; i < 3; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
  const click = async (label: RegExp) => {
    const btn = [...dom.window.document.querySelectorAll('button')].find((b) => label.test(b.textContent ?? ''));
    assert.ok(btn, `button ${label} not found in: ${dom.window.document.body.textContent}`);
    await React.act(async () => { btn!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    await settle();
  };

  let followed = 0;
  const root = createRoot(dom.window.document.getElementById('root')!);
  await React.act(async () => { root.render(React.createElement(ConnectButton, { userId: THEM, userName: 'Them', onFollowed: () => { followed++; } })); });
  await settle();

  await click(/^Connect$/);
  assert.deepEqual(posts, ['/api/connections/request']);
  assert.match(dom.window.document.body.textContent ?? '', /Pending/);
  assert.match(dom.window.document.body.textContent ?? '', /Invitation sent to Them/);
  assert.equal(followed, 1);

  // Withdraw asks first, then calls cancel with the request id.
  await click(/Pending/);
  await click(/^Withdraw$/);
  assert.equal(posts[1], '/api/connections/requests/req-7/cancel');
  assert.match(dom.window.document.body.textContent ?? '', /Connect/);

  // Someone who asked you: Accept → Connected.
  await React.act(async () => { root.unmount(); });
  serverState = { state: 'pending_received', request_id: 'req-9' };
  const root2 = createRoot(dom.window.document.getElementById('root')!);
  await React.act(async () => { root2.render(React.createElement(ConnectButton, { userId: THEM, userName: 'Them', onFollowed: () => { followed++; } })); });
  await settle();
  await click(/Accept/);
  assert.equal(posts[2], '/api/connections/requests/req-9/accept');
  assert.match(dom.window.document.body.textContent ?? '', /Connected/);
  assert.equal(followed, 2);

  await React.act(async () => { root2.unmount(); });
  dom.window.close();
  for (const k of keys) delete g[k];
});
