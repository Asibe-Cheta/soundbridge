import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { NextRequest } from 'next/server';

/** Runs the real routes against a local stand-in for Supabase. */
const U1 = '00000001-1111-4111-8111-111111111111';
const U2 = '00000002-1111-4111-8111-111111111111';
type Call = { method: string; path: string; query: URLSearchParams; body: any };
let calls: Call[] = [];
let blockers: Record<string, string[]> = {};
let authStatus = 200;
let firstUser = U1;
let track: Record<string, unknown> = {};
let recent: { user_id: string }[] = [];
let server: Server;
let cron: typeof import('@/app/api/cron/process-account-deletions/route');
let queue: typeof import('@/app/api/tracks/[trackId]/queue-notifications/route');

before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://local');
      const body = raw ? JSON.parse(raw) : null;
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      calls.push({ method: req.method || '', path: url.pathname, query: url.searchParams, body });
      if (url.pathname === '/auth/v1/user') {
        return token === 'user-token' ? send(200, { id: 'creator-1' }) : send(401, { message: 'bad token' });
      }
      if (url.pathname.startsWith('/auth/v1/admin/users/')) {
        return send(authStatus, authStatus === 200 ? {} : { message: 'auth down' });
      }
      if (url.pathname.endsWith('/rpc/anonymize_deleted_account')) return send(200, blockers[body.p_user_id] ?? []);
      if (url.pathname.endsWith('/rpc/get_matching_users_for_track')) {
        return send(200, ['fan-1', 'fan-2'].map((user_id) => ({ user_id, quiet_hours_enabled: false })));
      }
      if (url.pathname.endsWith('/account_deletion_requests') && req.method === 'GET') {
        return send(200, [{ id: 'r1', user_id: firstUser }, { id: 'r2', user_id: U2 }]);
      }
      if (url.pathname.endsWith('/audio_tracks')) return send(200, track);
      if (url.pathname.endsWith('/track_notifications') && req.method === 'GET') return send(200, recent);
      return send(200, []);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  process.env.CRON_SECRET = 'cron-secret';
  cron = await import('@/app/api/cron/process-account-deletions/route');
  queue = await import('@/app/api/tracks/[trackId]/queue-notifications/route');
});
after(() => server.close());
beforeEach(() => {
  calls = [];
  blockers = {};
  authStatus = 200;
  firstUser = U1;
  recent = [];
  track = { id: 't1', title: 'Song', genre: 'Gospel', creator_id: 'creator-1', is_public: true, deleted_at: null, creator: { display_name: 'Ada' } };
});

const runCron = (secret = 'cron-secret') =>
  cron.GET(new NextRequest('http://local/api/cron/process-account-deletions', { headers: { authorization: `Bearer ${secret}` } }));
const marked = () => calls.filter((c) => c.method === 'PATCH' && c.path.endsWith('/account_deletion_requests'));
const logins = () => calls.filter((c) => c.path.startsWith('/auth/v1/admin/users/'));
const runQueue = (token = 'user-token') =>
  queue.POST(
    new NextRequest('http://local/api/tracks/t1/queue-notifications', { method: 'POST', headers: { authorization: `Bearer ${token}` } }),
    { params: Promise.resolve({ trackId: 't1' }) },
  );
const queued = () => calls.find((c) => c.method === 'POST' && c.path.endsWith('/track_notifications'));

test('deletion job refuses callers without the secret', async () => {
  assert.equal((await runCron('wrong')).status, 401);
  assert.equal(calls.length, 0);
});

test('deletion job removes the login softly, then marks the request processed and wipes its details', async () => {
  const body = await (await runCron()).json();
  assert.deepEqual([body.processed, body.needs_review, body.failed], [2, 0, 0]);
  assert.deepEqual(logins().map((c) => c.body), [{ should_soft_delete: true }, { should_soft_delete: true }]);
  assert.equal(marked()[0].body.status, 'processed');
  assert.equal(marked()[0].body.requested_by_ip, null);
});

test('deletion job only picks up requests past the 14-day window', async () => {
  await runCron();
  const list = calls.find((c) => c.method === 'GET' && c.path.endsWith('/account_deletion_requests'))!;
  const cutoff = Date.parse(list.query.get('created_at')!.replace('lte.', ''));
  assert.ok(Math.abs(Date.now() - 14 * 86400_000 - cutoff) < 60_000);
  assert.equal(list.query.get('status'), 'eq.pending');
});

test('an account with money left is not touched, and the others still finish', async () => {
  blockers = { [U1]: ['wallet_balance'] };
  const body = await (await runCron()).json();
  assert.deepEqual([body.processed, body.needs_review], [1, 1]);
  assert.equal(logins().length, 1);
  assert.ok(logins()[0].path.endsWith(`/${U2}`));
});

test('a request stays pending when the login could not be removed', async () => {
  authStatus = 500;
  assert.equal((await runCron()).status, 500);
  assert.equal(marked().length, 0);
});

test('one broken account does not stop the rest', async () => {
  firstUser = 'not-a-uuid';
  const response = await runCron();
  const body = await response.json();
  assert.deepEqual([response.status, body.processed, body.failed], [500, 1, 1]);
});

test('the mobile app can queue new-track alerts with its bearer token', async () => {
  const response = await runQueue();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).queued_count, 2);
  assert.match(queued()!.body[0].body, /^Ada just uploaded/);
  assert.equal((await runQueue('bad')).status, 401);
});

test('a follower alerted by this creator in the last 24 hours is skipped', async () => {
  recent = [{ user_id: 'fan-1' }];
  assert.equal((await (await runQueue()).json()).queued_count, 1);
  assert.deepEqual(queued()!.body.map((n: any) => n.user_id), ['fan-2']);
});

test('private tracks do not alert anyone', async () => {
  track.is_public = false;
  assert.equal((await (await runQueue()).json()).queued_count, 0);
  assert.equal(queued(), undefined);
});
