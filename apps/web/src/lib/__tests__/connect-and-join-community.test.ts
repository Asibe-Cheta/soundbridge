import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { JSDOM } from 'jsdom';
import Module from 'node:module';
import path from 'node:path';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

type Call = { method: string; path: string; body: any };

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

const authed = (body: object) =>
  new NextRequest('https://x.test/api/connections/request', {
    method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

const respondOk = (c: Call, wantsObject: boolean) => {
  if (c.path === 'connection_requests' && c.method === 'POST') {
    return { id: 'req-1', recipient_id: c.body.recipient_id, status: 'pending', created_at: '2026-12-25T00:00:00Z' };
  }
  if (c.path === 'profiles') return wantsObject ? { display_name: 'Me', username: 'me' } : [{ display_name: 'Me', username: 'me' }];
  return wantsObject ? null : [];
};

test('Connect from the phone app: the body the app sends ({ to_user_id, message }) creates a request', async () => {
  const { POST } = await import('../../../app/api/connections/request/route');
  const calls = fakeSupabase('me', respondOk);
  // Exactly what networkService.sendConnectionRequest posts.
  const r = await POST(authed({ to_user_id: 'them', message: 'hi' }));
  const json = await r.json();
  assert.equal(r.status, 200, JSON.stringify(json));
  const insert = calls.find((c) => c.path === 'connection_requests' && c.method === 'POST');
  assert.equal(insert?.body.requester_id, 'me');
  assert.equal(insert?.body.recipient_id, 'them');
});

test('Connect: the website name (recipient_id) still works', async () => {
  const { POST } = await import('../../../app/api/connections/request/route');
  const calls = fakeSupabase('me', respondOk);
  const r = await POST(authed({ recipient_id: 'them' }));
  assert.equal(r.status, 200);
  assert.equal(calls.find((c) => c.path === 'connection_requests' && c.method === 'POST')?.body.recipient_id, 'them');
});

test('Connect: still refuses yourself, a missing person and a non-text id', async () => {
  const { POST } = await import('../../../app/api/connections/request/route');
  const calls = fakeSupabase('me', respondOk);
  assert.equal((await POST(authed({ to_user_id: 'me' }))).status, 400);
  assert.equal((await POST(authed({}))).status, 400);
  assert.equal((await POST(authed({ to_user_id: { not: 'an id' } }))).status, 400);
  assert.equal(calls.filter((c) => c.path === 'connection_requests' && c.method === 'POST').length, 0);
});

test('Join Community: the membership check runs once, even when the page passes a new callback each render', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://x.test/creator/someone' });
  const g = globalThis as any;
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'localStorage']) {
    Object.defineProperty(g, k, { value: (dom.window as any)[k], configurable: true, writable: true });
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;

  let membershipChecks = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = String(input);
    if (u.includes('/api/community/membership')) {
      membershipChecks++;
      return Response.json({ is_member: false, member_count: 3 });
    }
    return Response.json({});
  }) as typeof fetch;

  // Stand-in for the browser Supabase client: no saved session, and no background timers.
  const browserPath = path.resolve(__dirname, '../supabase-browser.ts');
  const fake = new Module(browserPath);
  fake.filename = browserPath;
  fake.loaded = true;
  fake.exports = { createClient: () => ({ auth: { getSession: async () => ({ data: { session: null } }) } }) };
  require.cache[browserPath] = fake;

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { JoinCommunityButton } = await import('../../components/community/JoinCommunityButton');

  // Like CreatorProfileClient: an inline callback that updates the page's member count.
  function Page() {
    const [count, setCount] = React.useState(0);
    return React.createElement('div', null,
      React.createElement('span', { id: 'count' }, String(count)),
      React.createElement(JoinCommunityButton, {
        creatorId: 'creator-1', creatorName: 'Someone',
        onMembershipChange: () => setCount((n) => n + 1),
      }),
    );
  }

  const root = createRoot(dom.window.document.getElementById('root')!);
  await React.act(async () => { root.render(React.createElement(Page)); });
  // Let any repeat checks (the old behaviour) happen.
  for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 20)); });

  assert.equal(membershipChecks, 1);
  assert.equal(dom.window.document.getElementById('count')!.textContent, '1', 'the page is still told the result');
  assert.match(dom.window.document.body.textContent ?? '', /Join Community/);
  await React.act(async () => { root.unmount(); });
  dom.window.close();
  for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'localStorage']) delete g[k];
});
