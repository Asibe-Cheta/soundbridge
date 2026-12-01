import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bucketByDay, buildEngagementSummary } from '../product-engagement';

test('bucketByDay groups by date and ignores nulls', () => {
  const result = bucketByDay(['2026-01-01T10:00:00Z', '2026-01-01T23:00:00Z', '2026-01-02T00:00:00Z', null, undefined]);
  assert.deepEqual(result, [
    { date: '2026-01-01', count: 2 },
    { date: '2026-01-02', count: 1 },
  ]);
});

test('bucketByDay returns an empty array for no rows', () => {
  assert.deepEqual(bucketByDay([]), []);
});

/**
 * FIFO per table: each `.from(table)` call in buildEngagementSummary's
 * Promise.all pops the next queued result for that table, so audio_tracks
 * (queried twice -- once for the uploads series, once for distinct
 * creator_ids) can return two different fixtures in call order.
 */
function makeFakeService(fixtures: Record<string, any[]>) {
  const callIndex: Record<string, number> = {};
  return {
    from(table: string) {
      const queue = fixtures[table] ?? [];
      const idx = callIndex[table] ?? 0;
      callIndex[table] = idx + 1;
      const result = queue[idx] ?? { data: [], error: null };
      const builder: any = {
        select() { return builder; },
        is() { return builder; },
        gte() { return builder; },
        eq() { return builder; },
        then(resolve: (v: unknown) => void) {
          resolve(result);
        },
      };
      return builder;
    },
  } as any;
}

test('buildEngagementSummary aggregates every source into day-buckets and two plain counts, with no per-person fields anywhere in the result', async () => {
  const service = makeFakeService({
    audio_tracks: [
      { data: [{ created_at: '2026-01-01T00:00:00Z' }, { created_at: '2026-01-01T01:00:00Z' }], error: null },
      { data: [{ creator_id: 'creator-1' }, { creator_id: 'creator-1' }, { creator_id: 'creator-2' }], error: null },
    ],
    profiles: [{ data: null, count: 50, error: null }],
    follows: [{ data: [{ created_at: '2026-01-02T00:00:00Z' }], error: null }],
    play_sessions: [{ data: [{ played_at: '2026-01-02T00:00:00Z' }, { played_at: '2026-01-03T00:00:00Z' }], error: null }],
    ticket_purchases: [{ data: [{ checked_in_at: '2026-01-03T00:00:00Z' }], error: null }],
    tips: [{ data: [{ created_at: '2026-01-04T00:00:00Z' }], error: null }],
    app_session_log: [
      { data: [{ user_id: 'u1' }, { user_id: 'u1' }, { user_id: 'u2' }], error: null },
    ],
  });

  const summary = await buildEngagementSummary(service, { sinceDays: 30 });

  assert.deepEqual(summary.uploadsPerDay, [{ date: '2026-01-01', count: 2 }]);
  assert.equal(summary.creatorsUploaded, 2); // distinct creator_id: creator-1, creator-2
  assert.equal(summary.totalCreators, 50);
  assert.deepEqual(summary.followsPerDay, [{ date: '2026-01-02', count: 1 }]);
  assert.deepEqual(summary.listensPerDay, [
    { date: '2026-01-02', count: 1 },
    { date: '2026-01-03', count: 1 },
  ]);
  assert.deepEqual(summary.ticketCheckInsPerDay, [{ date: '2026-01-03', count: 1 }]);
  assert.deepEqual(summary.completedTipsPerDay, [{ date: '2026-01-04', count: 1 }]);
  assert.equal(summary.activeUsersLast28Days, 2); // distinct user_id: u1, u2

  // No per-person field (user_id, creator_id, email, name, amount, ...) ever
  // appears anywhere in the output -- only dates, counts, and two totals.
  const serialized = JSON.stringify(summary);
  for (const forbidden of ['user_id', 'creator_id', 'email', 'amount', 'u1', 'u2', 'creator-1', 'creator-2']) {
    assert.equal(serialized.includes(forbidden), false, `output must not contain "${forbidden}"`);
  }
});

test('buildEngagementSummary handles empty tables without throwing', async () => {
  const service = makeFakeService({});
  const summary = await buildEngagementSummary(service);
  assert.deepEqual(summary.uploadsPerDay, []);
  assert.equal(summary.creatorsUploaded, 0);
  assert.equal(summary.totalCreators, 0);
  assert.equal(summary.activeUsersLast28Days, 0);
});
