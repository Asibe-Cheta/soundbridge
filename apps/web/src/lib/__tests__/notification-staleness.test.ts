import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNotificationStale, NOTIFICATION_STALE_CUTOFF_HOURS } from '../notification-staleness';

test('cutoff constant is 72 hours', () => {
  assert.equal(NOTIFICATION_STALE_CUTOFF_HOURS, 72);
});

test('a notification scheduled just now is not stale', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  assert.equal(isNotificationStale(now.toISOString(), now), false);
});

test('a notification scheduled 71 hours ago is not stale', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const scheduled = new Date(now.getTime() - 71 * 60 * 60 * 1000).toISOString();
  assert.equal(isNotificationStale(scheduled, now), false);
});

test('a notification scheduled 73 hours ago is stale', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const scheduled = new Date(now.getTime() - 73 * 60 * 60 * 1000).toISOString();
  assert.equal(isNotificationStale(scheduled, now), true);
});

test('respects a custom cutoff', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  const scheduled = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  assert.equal(isNotificationStale(scheduled, now, 1), true);
  assert.equal(isNotificationStale(scheduled, now, 3), false);
});

test('a malformed date does not count as stale (never blocks sending over a parse issue)', () => {
  assert.equal(isNotificationStale('not-a-date'), false);
});
