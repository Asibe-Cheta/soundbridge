import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactTipTotalsForProductViewer } from '../live-streams-tip-visibility';

const rows = [
  { id: 's1', tip_count: 3, tip_totals_by_currency: [{ currency: 'GBP', amount: 12.5 }] },
  { id: 's2', tip_count: 0, tip_totals_by_currency: [] },
];

test('strips tip_totals_by_currency for product_viewer, keeps everything else', () => {
  const result = redactTipTotalsForProductViewer(rows, true);
  assert.equal(result.length, 2);
  for (const row of result) {
    assert.equal('tip_totals_by_currency' in row, false);
  }
  assert.equal(result[0].id, 's1');
  assert.equal(result[0].tip_count, 3);
});

test('leaves tip_totals_by_currency untouched for a full admin', () => {
  const result = redactTipTotalsForProductViewer(rows, false);
  assert.deepEqual(result, rows);
});

test('an empty array stays empty either way', () => {
  assert.deepEqual(redactTipTotalsForProductViewer([], true), []);
  assert.deepEqual(redactTipTotalsForProductViewer([], false), []);
});
