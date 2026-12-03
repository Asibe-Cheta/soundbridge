import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProfileUpdateData, PROFILE_UPDATE_ALLOWED_FIELDS } from '../profile-update';

test('builds updateData only from provided, allow-listed fields', () => {
  const result = buildProfileUpdateData({ display_name: 'Ogaga', bio: 'UK creator' });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.updateData, { display_name: 'Ogaga', bio: 'UK creator' });
  }
});

test('never writes a column outside the allow-list, even if present in the body', () => {
  const result = buildProfileUpdateData({
    display_name: 'Ogaga',
    role: 'admin',
    is_admin: true,
    subscription_tier: 'enterprise',
    balance: 999999,
    is_verified: true,
    stripe_account_id: 'acct_fake',
    country_code: 'US',
  } as any);
  assert.equal(result.ok, true);
  if (result.ok) {
    const keys = Object.keys(result.updateData);
    for (const dangerous of ['role', 'is_admin', 'subscription_tier', 'balance', 'is_verified', 'stripe_account_id', 'country_code']) {
      assert.equal(keys.includes(dangerous), false, `${dangerous} must never appear in updateData`);
    }
    assert.deepEqual(result.updateData, { display_name: 'Ogaga' });
  }
});

test('undefined fields are omitted entirely (no accidental null-out on partial updates)', () => {
  const result = buildProfileUpdateData({ display_name: 'Ogaga' });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal('bio' in result.updateData, false);
    assert.equal('username' in result.updateData, false);
  }
});

test('username: lowercased and trimmed', () => {
  const result = buildProfileUpdateData({ username: '  OgagaUK  ' });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.updateData.username, 'ogagauk');
});

test('username: rejects too short', () => {
  const result = buildProfileUpdateData({ username: 'ab' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 400);
});

test('username: rejects too long', () => {
  const result = buildProfileUpdateData({ username: 'a'.repeat(31) });
  assert.equal(result.ok, false);
});

test('username: rejects invalid characters', () => {
  const result = buildProfileUpdateData({ username: 'ogaga uk!' });
  assert.equal(result.ok, false);
});

test('username: non-string is rejected', () => {
  const result = buildProfileUpdateData({ username: 12345 as any });
  assert.equal(result.ok, false);
});

test('professional_headline: over 120 chars is rejected', () => {
  const result = buildProfileUpdateData({ professional_headline: 'x'.repeat(121) });
  assert.equal(result.ok, false);
});

test('professional_headline: exactly 120 chars is accepted and trimmed', () => {
  const headline = 'x'.repeat(120);
  const result = buildProfileUpdateData({ professional_headline: headline });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.updateData.professional_headline, headline);
});

test('professional_headline: null clears it', () => {
  const result = buildProfileUpdateData({ professional_headline: null });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.updateData.professional_headline, null);
});

test('professional_headline: non-string is rejected', () => {
  const result = buildProfileUpdateData({ professional_headline: 42 as any });
  assert.equal(result.ok, false);
});

test('empty body produces an empty updateData, not an error', () => {
  const result = buildProfileUpdateData({});
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.updateData, {});
});

test('allow-list has no sensitive columns', () => {
  const dangerous = ['role', 'is_admin', 'balance', 'is_verified', 'verification_status', 'stripe_account_id', 'subscription_tier', 'subscription_status'];
  for (const field of dangerous) {
    assert.equal((PROFILE_UPDATE_ALLOWED_FIELDS as readonly string[]).includes(field), false, `${field} must not be in the allow-list`);
  }
});
