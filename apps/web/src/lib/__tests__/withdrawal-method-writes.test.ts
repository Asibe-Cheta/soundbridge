import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { NextRequest } from 'next/server';

/**
 * Runs the real routes against a local stand-in for Supabase that records who made each call.
 * Once users lose write access to wallet_withdrawal_methods, any write made as the user would fail.
 */
type Call = { method: string; table: string; as: string; query: URLSearchParams; body: Record<string, unknown> };
const USER = 'user-1';
let calls: Call[] = [];
let bankRows: Record<string, unknown>[] = [];
let server: Server;
let routes: typeof import('@/app/api/wallet/withdrawal-methods/route');
let byId: typeof import('@/app/api/wallet/withdrawal-methods/[id]/route');

before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://local');
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      const send = (status: number, value: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === '/auth/v1/user') {
        return token === 'user-token' ? send(200, { id: USER }) : send(401, { message: 'bad token' });
      }
      const table = url.pathname.replace('/rest/v1/', '');
      const as = token === 'user-token' ? 'user' : token === 'service-key' ? 'service' : 'anon';
      calls.push({ method: req.method || '', table, as, query: url.searchParams, body: raw ? JSON.parse(raw) : {} });
      if (table === 'creator_bank_accounts') return send(200, bankRows);
      const single = String(req.headers.accept).includes('vnd.pgrst.object');
      return send(200, single ? { id: 'm1' } : []);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
  routes = await import('@/app/api/wallet/withdrawal-methods/route');
  byId = await import('@/app/api/wallet/withdrawal-methods/[id]/route');
});
after(() => server.close());
beforeEach(() => {
  calls = [];
  bankRows = [];
});

const request = (method: string, body?: unknown, token = 'user-token') =>
  new NextRequest('http://local/api/wallet/withdrawal-methods', {
    method,
    headers: { authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
const params = { params: Promise.resolve({ id: 'm1' }) };
const writes = () => calls.filter((c) => c.method !== 'GET');

test('adding a method is a server write, always for the signed-in user', async () => {
  const res = await routes.POST(
    request('POST', { method_type: 'paypal', method_name: 'Mine', paypal_email: 'a@example.com', user_id: 'someone-else' }));
  assert.equal(res.status, 200);
  assert.equal(writes().length, 1);
  assert.deepEqual([writes()[0].as, writes()[0].table, writes()[0].body.user_id], ['service', 'wallet_withdrawal_methods', USER]);
});

test('editing is a server write limited to the owner and to the name and default flag', async () => {
  const res = await byId.PUT(
    request('PUT', { method_name: 'New', is_default: true, is_verified: true, user_id: 'x', encrypted_details: {} }), params);
  assert.equal(res.status, 200);
  const [write] = writes();
  assert.deepEqual([write.as, write.query.get('id'), write.query.get('user_id')], ['service', 'eq.m1', `eq.${USER}`]);
  assert.deepEqual(Object.keys(write.body).sort(), ['is_default', 'method_name', 'updated_at']);
});

test('deleting is a server write limited to the owner', async () => {
  const res = await byId.DELETE(request('DELETE'), params);
  assert.equal(res.status, 200);
  const [write] = writes();
  assert.deepEqual(
    [write.method, write.as, write.query.get('id'), write.query.get('user_id')],
    ['DELETE', 'service', 'eq.m1', `eq.${USER}`]);
});

test('listing copies a verified local bank account across: reads as the user, writes as the server', async () => {
  bankRows = [{
    currency: 'NGN', is_verified: true, stripe_account_id: null, account_holder_name: 'A', bank_name: 'B',
    account_number_encrypted: '0123456789', routing_number_encrypted: '058', account_type: 'checking', updated_at: '2026-01-01',
  }];
  const res = await routes.GET(request('GET'));
  assert.equal(res.status, 200);
  assert.ok(calls.filter((c) => c.method === 'GET').every((c) => c.as === 'user'));
  assert.deepEqual(writes().map((c) => [c.as, c.body.user_id, c.body.currency]), [['service', USER, 'NGN']]);
});

test('without a valid sign-in nothing is read or written', async () => {
  const results = [
    await routes.GET(request('GET', undefined, 'bad')),
    await routes.POST(request('POST', { method_type: 'paypal', method_name: 'x', paypal_email: 'a@example.com' }, 'bad')),
    await byId.PUT(request('PUT', { method_name: 'x' }, 'bad'), params),
    await byId.DELETE(request('DELETE', undefined, 'bad'), params),
  ];
  assert.deepEqual(results.map((r) => r.status), [401, 401, 401, 401]);
  assert.equal(calls.length, 0);
});
