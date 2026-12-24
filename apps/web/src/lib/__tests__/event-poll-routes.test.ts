import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { NextRequest } from 'next/server';

Object.assign(process.env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon',
});

const FREE_ID = '11111111-1111-4111-8111-111111111111';
const PREMIUM_ID = '22222222-2222-4222-8222-222222222222';
const CAMPAIGN_ID = '33333333-3333-4333-8333-333333333333';

// Bearer token -> signed-in user, as the Auth server would answer.
const USERS: Record<string, string> = { 'free-token': FREE_ID, 'premium-token': PREMIUM_ID };
const PROFILES: Record<string, { subscription_tier: string; early_adopter: boolean; subscription_period_end: null; display_name: string; username: string }> = {
  [FREE_ID]: { subscription_tier: 'free', early_adopter: false, subscription_period_end: null, display_name: 'Free Fan', username: 'freefan' },
  [PREMIUM_ID]: { subscription_tier: 'premium', early_adopter: false, subscription_period_end: null, display_name: 'Pro Artist', username: 'proartist' },
};

type Rpc = { name: string; args: Record<string, unknown>; token: string | null };

async function setup() {
  // next/headers only works inside a running Next server; a logged-out request has no cookies.
  const headersPath = require.resolve('next/headers');
  const fake = new Module(headersPath);
  fake.filename = headersPath;
  fake.loaded = true;
  fake.exports = { cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }) };
  require.cache[headersPath] = fake;

  const dispatch = await import('../../../app/api/event-poll/dispatch/route');
  const results = await import('../../../app/api/event-poll/results/route');
  const status = await import('../../../app/api/event-poll/status/route');

  const rpcs: Rpc[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const token = (headers.get('authorization') ?? '').replace('Bearer ', '') || null;
    if (url.pathname === '/auth/v1/user') {
      const id = token ? USERS[token] : undefined;
      if (!id) return Response.json({ code: 401, msg: 'invalid JWT' }, { status: 401 });
      return Response.json({ id, aud: 'authenticated', email: `${id}@example.test`, app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' });
    }
    if (url.pathname === '/rest/v1/profiles') {
      const id = (url.searchParams.get('id') ?? '').replace('eq.', '');
      return Response.json(PROFILES[id] ?? null);
    }
    if (url.pathname === '/rest/v1/poll_campaigns') return Response.json(null); // no active campaign
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const name = url.pathname.replace('/rest/v1/rpc/', '');
      rpcs.push({ name, args: JSON.parse(String(init?.body ?? '{}')), token });
      if (name === 'dispatch_poll_campaign') return Response.json(CAMPAIGN_ID);
      if (name === 'creator_live_interest_yes_count') return Response.json(30);
      if (name === 'get_poll_results') return Response.json({ campaign_id: CAMPAIGN_ID, options: [] });
      if (name === 'respond_to_poll') return Response.json(true);
    }
    return Response.json(null);
  }) as typeof fetch;

  const call = async (
    handler: (r: NextRequest) => Promise<Response>,
    opts: { token?: string; method?: string; path?: string; body?: unknown },
  ) => {
    rpcs.length = 0;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const r = await handler(new NextRequest(`https://x.test${opts.path ?? '/api/event-poll'}`, {
      method: opts.method ?? 'GET', headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }));
    return { status: r.status, json: await r.json(), rpcs: [...rpcs] };
  };
  return { dispatch, results, status, call };
}

const POLL = { dateOptions: ['2027-03-01'], locationOptions: ['London'], trackName: 'Song' };

test('logged-out requests are refused with 401 on all four handlers, and nothing runs', async () => {
  const { dispatch, results, status, call } = await setup();
  for (const r of [
    await call(dispatch.POST, { method: 'POST', body: POLL }),
    await call(results.GET, { path: `/api/event-poll/results?campaign_id=${CAMPAIGN_ID}` }),
    await call(results.POST, { method: 'POST', body: { campaignId: CAMPAIGN_ID, selectedOption: 'A' } }),
    await call(status.GET, {}),
  ]) {
    assert.equal(r.status, 401, JSON.stringify(r.json));
    assert.deepEqual(r.json, { error: 'Authentication required' });
    assert.equal(r.rpcs.length, 0);
  }
});

test('an invalid token is refused with 401', async () => {
  const { dispatch, call } = await setup();
  const r = await call(dispatch.POST, { token: 'forged', method: 'POST', body: POLL });
  assert.equal(r.status, 401);
  assert.equal(r.rpcs.length, 0);
});

test('dispatch: a free user is refused (403) and no poll is sent', async () => {
  const { dispatch, call } = await setup();
  const r = await call(dispatch.POST, { token: 'free-token', method: 'POST', body: POLL });
  assert.equal(r.status, 403);
  assert.deepEqual(r.json, { error: 'Premium or Unlimited required' });
  assert.equal(r.rpcs.length, 0);
});

test('dispatch: a Premium user sends the poll as themselves, with their own token', async () => {
  const { dispatch, call } = await setup();
  const r = await call(dispatch.POST, { token: 'premium-token', method: 'POST', body: POLL });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { success: true, campaignId: CAMPAIGN_ID });
  assert.equal(r.rpcs.length, 1);
  assert.equal(r.rpcs[0].name, 'dispatch_poll_campaign');
  assert.equal(r.rpcs[0].args.p_creator_id, PREMIUM_ID);
  assert.equal(r.rpcs[0].token, 'premium-token', 'runs as the user, so the database can check auth.uid()');
});

test('status: a free user gets no access and no results', async () => {
  const { status, call } = await setup();
  const r = await call(status.GET, { token: 'free-token' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.tierAccess, false);
  assert.equal(r.json.canSendPoll, false);
  assert.ok(!r.rpcs.some((c) => c.name === 'get_poll_results'));
});

test('status: a Premium user with enough interest can send a poll', async () => {
  const { status, call } = await setup();
  const r = await call(status.GET, { token: 'premium-token' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.tierAccess, true);
  assert.equal(r.json.interestedCount, 30);
  assert.equal(r.json.canSendPoll, true);
  assert.deepEqual(r.rpcs.find((c) => c.name === 'creator_live_interest_yes_count')?.args, { p_creator_id: PREMIUM_ID });
});

test('results: a signed-in user reads results and votes as themselves', async () => {
  const { results, call } = await setup();
  const read = await call(results.GET, { token: 'premium-token', path: `/api/event-poll/results?campaign_id=${CAMPAIGN_ID}` });
  assert.equal(read.status, 200, JSON.stringify(read.json));
  assert.deepEqual(read.json.results, { campaign_id: CAMPAIGN_ID, options: [] });

  const vote = await call(results.POST, { token: 'free-token', method: 'POST', body: { campaignId: CAMPAIGN_ID, selectedOption: 'A', selectedDate: '2027-03-01', selectedLocation: 'London' } });
  assert.equal(vote.status, 200, JSON.stringify(vote.json));
  assert.deepEqual(vote.json, { success: true, recorded: true });
  assert.equal(vote.rpcs[0].name, 'respond_to_poll');
  assert.equal(vote.rpcs[0].args.p_user_id, FREE_ID);
  assert.equal(vote.rpcs[0].token, 'free-token');
});
