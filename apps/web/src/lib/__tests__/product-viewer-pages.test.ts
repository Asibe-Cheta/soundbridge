import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_VIEWER_PAGES, PRODUCT_VIEWER_HREFS } from '../product-viewer-pages';

const EXPECTED_HREFS = [
  '/admin/community-invites',
  '/admin/curated-opportunities',
  '/admin/event-promotion',
  '/admin/events',
  '/admin/live-streams',
  '/admin/surveys/notifications',
  '/admin/product/growth-retention',
  '/admin/product/engagement',
];

test('PRODUCT_VIEWER_PAGES has exactly the 8 approved pages (6 v1 + 2 v2)', () => {
  assert.equal(PRODUCT_VIEWER_PAGES.length, 8);
  assert.deepEqual(
    PRODUCT_VIEWER_PAGES.map((p) => p.href).sort(),
    [...EXPECTED_HREFS].sort(),
  );
});

test('every page has a non-empty label and description', () => {
  for (const page of PRODUCT_VIEWER_PAGES) {
    assert.ok(page.label.length > 0, `${page.href} needs a label`);
    assert.ok(page.description.length > 0, `${page.href} needs a description`);
  }
});

test('PRODUCT_VIEWER_HREFS matches PRODUCT_VIEWER_PAGES exactly', () => {
  assert.equal(PRODUCT_VIEWER_HREFS.size, PRODUCT_VIEWER_PAGES.length);
  for (const page of PRODUCT_VIEWER_PAGES) {
    assert.ok(PRODUCT_VIEWER_HREFS.has(page.href));
  }
});
