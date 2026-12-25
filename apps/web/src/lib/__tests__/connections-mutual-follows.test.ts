import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'service', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon',
});

type Call = { as: 'service' | 'user'; method: string; path: string; query: URLSearchParams; body: any; prefer: string };

/** Fake Supabase. Calls made with the service key are marked `service`, the rest `user`. */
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

const req = (url: string, method = 'GET') =>
  new NextRequest(url, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' } });

// ---------- "Your connections" = mutual follows ----------

test('mutualFollows: only people who follow each other, dated when the second follow happened, newest first', async () => {
  const { mutualFollows } = await import('../connection-accept');
  const m = mutualFollows('me', [
    { follower_id: 'me', following_id: 'a', created_at: '2026-01-01T00:00:00Z' },
    { follower_id: 'a', following_id: 'me', created_at: '2026-03-01T00:00:00Z' }, // mutual, became mutual in March
    { follower_id: 'me', following_id: 'b', created_at: '2026-02-01T00:00:00Z' }, // I follow b only
    { follower_id: 'c', following_id: 'me', created_at: '2026-02-01T00:00:00Z' }, // c follows me only
    { follower_id: 'd', following_id: 'me', created_at: '2026-04-01T00:00:00Z' },
    { follower_id: 'me', following_id: 'd', created_at: '2026-04-02T00:00:00Z' }, // mutual, April
  ]);
  assert.deepEqual([...m.keys()], ['d', 'a']);
  assert.equal(m.get('a')?.connected_at, '2026-03-01T00:00:00Z');
});

test('GET /api/connections lists mutual follows only (one-way follows are left out)', async () => {
  const { GET } = await import('../../../app/api/connections/route');
  fakeSupabase('me', (c) => {
    if (c.path === 'follows') return [
      { follower_id: 'me', following_id: 'friend', created_at: '2026-12-01T00:00:00Z' },
      { follower_id: 'friend', following_id: 'me', created_at: '2026-12-02T00:00:00Z' },
      { follower_id: 'me', following_id: 'star', created_at: '2026-12-03T00:00:00Z' },
      { follower_id: 'fan', following_id: 'me', created_at: '2026-12-04T00:00:00Z' },
    ];
    if (c.path === 'profiles') return [
      { id: 'friend', username: 'friend', display_name: 'Friend' },
      { id: 'star', username: 'star', display_name: 'Star' },
      { id: 'fan', username: 'fan', display_name: 'Fan' },
    ];
    return [];
  });
  const r = await GET(req('https://x.test/api/connections'));
  const json = await r.json();
  assert.equal(r.status, 200, JSON.stringify(json));
  assert.deepEqual(json.data.connections.map((c: any) => c.id), ['friend']);
  assert.equal(json.data.connections[0].connected_at, '2026-12-02T00:00:00Z');
  assert.equal(json.data.pagination.total, 1);
});

// ---------- Accepting a request ----------

const pending = { id: 'req-1', requester_id: 'asker', recipient_id: 'me', status: 'pending' };

function acceptResponder(opts: { existingConnection?: object | null; followError?: boolean } = {}) {
  return (c: Call, wantsObject: boolean) => {
    if (c.path === 'connection_requests' && c.method === 'GET') return wantsObject ? pending : [pending];
    if (c.path === 'connections' && c.method === 'GET') {
      // maybeSingle() asks for a list and takes the first row.
      const row = opts.existingConnection ?? null;
      return wantsObject ? row : row ? [row] : [];
    }
    if (c.path === 'connections' && c.method === 'POST') return { id: 'conn-1', connected_at: '2026-12-25T00:00:00Z' };
    if (c.path === 'follows' && c.method === 'POST' && opts.followError) {
      return Response.json({ message: 'boom', code: 'XX000' }, { status: 500 });
    }
    if (c.path === 'profiles') return wantsObject ? { display_name: 'Me', username: 'me' } : [{ display_name: 'Me', username: 'me' }];
    return wantsObject ? null : [];
  };
}

for (const [label, modPath, params] of [
  ['mobile path /requests/:id/accept', '../../../app/api/connections/requests/[id]/accept/route', () => ({ params: Promise.resolve({ id: 'req-1' }) })],
  ['web path /:requestId/accept', '../../../app/api/connections/[requestId]/accept/route', () => ({ params: { requestId: 'req-1' } })],
] as const) {
  test(`accept (${label}): saves the connection, both people follow each other, request marked accepted`, async () => {
    const { POST } = await import(modPath);
    const calls = fakeSupabase('me', acceptResponder());
    const r = await POST(req('https://x.test/accept', 'POST'), params() as any);
    assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));

    const conn = calls.find((c) => c.path === 'connections' && c.method === 'POST');
    assert.equal(conn?.as, 'service');
    assert.deepEqual({ a: conn?.body.user_id, b: conn?.body.connected_user_id, s: conn?.body.status }, { a: 'asker', b: 'me', s: 'connected' });

    const follows = calls.find((c) => c.path === 'follows' && c.method === 'POST');
    assert.equal(follows?.as, 'service');
    assert.deepEqual(follows?.body, [
      { follower_id: 'asker', following_id: 'me' },
      { follower_id: 'me', following_id: 'asker' },
    ]);
    // Existing follows are left alone, never duplicated or changed.
    assert.match(follows!.prefer, /resolution=ignore-duplicates/);
    assert.equal(follows?.query.get('on_conflict'), 'follower_id,following_id');

    const mark = calls.find((c) => c.path === 'connection_requests' && c.method === 'PATCH');
    assert.equal(mark?.as, 'user');
    assert.equal(mark?.body.status, 'accepted');
  });

  test(`accept (${label}): only the recipient can accept; nobody else causes any write`, async () => {
    const { POST } = await import(modPath);
    const calls = fakeSupabase('stranger', acceptResponder());
    const r = await POST(req('https://x.test/accept', 'POST'), params() as any);
    assert.equal(r.status, 403);
    assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
    assert.equal(calls.filter((c) => c.as === 'service').length, 0);
  });

  test(`accept (${label}): a blocked connection stays blocked, no follows are made`, async () => {
    const { POST } = await import(modPath);
    const calls = fakeSupabase('me', acceptResponder({ existingConnection: { id: 'conn-0', status: 'blocked', connected_at: null } }));
    const r = await POST(req('https://x.test/accept', 'POST'), params() as any);
    assert.equal(r.status, 403);
    assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
  });

  test(`accept (${label}): if the follows fail, the request stays pending so accepting again finishes it`, async () => {
    const { POST } = await import(modPath);
    const calls = fakeSupabase('me', acceptResponder({ followError: true }));
    const r = await POST(req('https://x.test/accept', 'POST'), params() as any);
    assert.equal(r.status, 500);
    assert.equal(calls.filter((c) => c.path === 'connection_requests' && c.method === 'PATCH').length, 0);
  });

  test(`accept (${label}): an existing connection row is reused, not duplicated`, async () => {
    const { POST } = await import(modPath);
    const calls = fakeSupabase('me', acceptResponder({ existingConnection: { id: 'conn-0', status: 'connected', connected_at: '2026-01-01T00:00:00Z' } }));
    const r = await POST(req('https://x.test/accept', 'POST'), params() as any);
    assert.equal(r.status, 200);
    assert.equal(calls.filter((c) => c.path === 'connections' && c.method === 'POST').length, 0);
    assert.ok(calls.some((c) => c.path === 'follows' && c.method === 'POST'));
  });
}

// ---------- Sent requests say who they went to ----------

test('GET /api/connections/requests?type=sent includes recipient_id on each request', async () => {
  const { GET } = await import('../../../app/api/connections/requests/route');
  fakeSupabase('me', (c) => {
    if (c.path === 'connection_requests') {
      assert.equal(c.query.get('requester_id'), 'eq.me');
      return [{ id: 'req-9', requester_id: 'me', recipient_id: 'them', status: 'pending', message: null, created_at: '2026-12-25T00:00:00Z' }];
    }
    if (c.path === 'profiles') return [{ id: 'me', username: 'me', display_name: 'Me' }, { id: 'them', username: 'them', display_name: 'Them' }];
    return [];
  });
  const r = await GET(req('https://x.test/api/connections/requests?type=sent'));
  const json = await r.json();
  assert.equal(r.status, 200, JSON.stringify(json));
  assert.equal(json.data.requests[0].recipient_id, 'them');
  assert.equal(json.data.requests[0].id, 'req-9');
});
