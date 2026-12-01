import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterNavItemsForRole } from '../admin-nav';

const SAMPLE_ITEMS = [
  { href: '/admin/dashboard', label: 'Dashboard' },
  { href: '/admin/payouts', label: 'Payouts' },
  { href: '/admin/events', label: 'Events' }, // one of the 8 approved pages
  { href: '/admin/product/engagement', label: 'Engagement' }, // also approved
];

test('a product_viewer sees only items whose href is in PRODUCT_VIEWER_HREFS', () => {
  const result = filterNavItemsForRole(SAMPLE_ITEMS, { isProductViewerOnly: true });
  assert.deepEqual(
    result.map((i) => i.href),
    ['/admin/events', '/admin/product/engagement'],
  );
});

test('a full admin sees every item, unfiltered', () => {
  const result = filterNavItemsForRole(SAMPLE_ITEMS, { isProductViewerOnly: false });
  assert.deepEqual(result, SAMPLE_ITEMS);
});

test('while role is unknown (null), shows nothing rather than the full list', () => {
  assert.deepEqual(filterNavItemsForRole(SAMPLE_ITEMS, null), []);
});

test('preserves the full item shape (label and any other fields), not just href', () => {
  const result = filterNavItemsForRole(SAMPLE_ITEMS, { isProductViewerOnly: true });
  assert.equal(result[0].label, 'Events');
});
