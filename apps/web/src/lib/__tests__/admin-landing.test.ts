import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveAdminLandingAction } from '../admin-landing';

test('a product_viewer sees the product page list', () => {
  assert.equal(resolveAdminLandingAction({ isAdmin: false, isProductViewerOnly: true }, false), 'show_product_pages');
});

test('a full admin is redirected to /admin/dashboard', () => {
  assert.equal(resolveAdminLandingAction({ isAdmin: true, isProductViewerOnly: false }, false), 'redirect_dashboard');
});

test('while the role is still loading (null, no error yet), shows loading', () => {
  assert.equal(resolveAdminLandingAction(null, false), 'loading');
});

test('when /api/admin/me itself denied the user (role null, error set), redirects home rather than showing a raw error', () => {
  assert.equal(resolveAdminLandingAction(null, true), 'redirect_home');
});
