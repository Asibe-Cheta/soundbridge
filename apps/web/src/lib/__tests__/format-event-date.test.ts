import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatEventDateLabel } from '../format-event-date';

test('past events show their date, never a negative number of days', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  assert.match(formatEventDateLabel('2026-09-29T15:34:00Z', now), /^29 Sept? 2026$/);
  assert.equal(formatEventDateLabel('2026-12-22T12:00:00Z', now), '22 Dec 2026');
  assert.equal(formatEventDateLabel('2026-12-23T18:00:00Z', now), 'Today');
  assert.equal(formatEventDateLabel('2026-12-24T18:00:00Z', now), 'Tomorrow');
  assert.equal(formatEventDateLabel('2026-12-26T12:00:00Z', now), '3 days');
  assert.equal(formatEventDateLabel('2026-12-24T09:00:00Z', now), 'Tomorrow');
  assert.equal(formatEventDateLabel('2026-12-23T09:00:00Z', now), 'Today');
});
