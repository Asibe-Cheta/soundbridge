import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnalyticsEventsRateLimit } from '../analytics-events-rate-limit';

function makeFakeService(countResult: { count: number | null; error: { message: string } | null }) {
  const calls: { eq?: [string, string]; gte?: [string, string] }[] = [];
  return {
    client: {
      from(table: string) {
        if (table !== 'analytics_events') throw new Error(`unexpected table in test: ${table}`);
        const call: { eq?: [string, string]; gte?: [string, string] } = {};
        calls.push(call);
        return {
          select() {
            return this;
          },
          eq(col: string, val: string) {
            call.eq = [col, val];
            return this;
          },
          gte(col: string, val: string) {
            call.gte = [col, val];
            return Promise.resolve(countResult);
          },
        };
      },
    } as any,
    calls,
  };
}

test('allows the request when the user is under the window max', async () => {
  const { client } = makeFakeService({ count: 5, error: null });
  const result = await checkAnalyticsEventsRateLimit(client, 'user-1', { max: 300 });
  assert.deepEqual(result, { allowed: true });
});

test('blocks the request once the user has reached the window max', async () => {
  const { client } = makeFakeService({ count: 300, error: null });
  const result = await checkAnalyticsEventsRateLimit(client, 'user-1', { max: 300 });
  assert.deepEqual(result, { allowed: false });
});

test('fails open (allows) if the count query itself errors, so a DB hiccup never blocks real events', async () => {
  const { client } = makeFakeService({ count: null, error: { message: 'db down' } });
  const result = await checkAnalyticsEventsRateLimit(client, 'user-1', { max: 300 });
  assert.deepEqual(result, { allowed: true });
});

test('scopes the count to this user id and the configured window, not a global count', async () => {
  const { client, calls } = makeFakeService({ count: 1, error: null });
  await checkAnalyticsEventsRateLimit(client, 'user-42', { windowMs: 60_000, max: 10 });

  assert.deepEqual(calls[0].eq, ['user_id', 'user-42']);
  assert.equal(calls[0].gte?.[0], 'created_at');
  const sinceMs = new Date(calls[0].gte![1]).getTime();
  assert.ok(Math.abs(Date.now() - 60_000 - sinceMs) < 5_000, 'since should be ~60s ago');
});
