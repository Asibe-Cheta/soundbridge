import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOAuthOnly } from '../auth-providers';

test('Google- or Apple-only accounts have no password yet', () => {
  assert.equal(isOAuthOnly({ app_metadata: { provider: 'google', providers: ['google'] } }), true);
  assert.equal(isOAuthOnly({ app_metadata: { providers: ['apple', 'google'] } }), true);
  assert.equal(isOAuthOnly({ app_metadata: { provider: 'apple' } }), true);
});

test('accounts with an email login do not see "set a password"', () => {
  assert.equal(isOAuthOnly({ app_metadata: { provider: 'email', providers: ['email'] } }), false);
  assert.equal(isOAuthOnly({ app_metadata: { providers: ['google', 'email'] } }), false);
});

test('unknown or missing data never shows the form', () => {
  for (const u of [null, undefined, {}, { app_metadata: null }, { app_metadata: {} }, { app_metadata: { providers: [] } }, { app_metadata: { providers: [1, null, ''] } }]) {
    assert.equal(isOAuthOnly(u as any), false, JSON.stringify(u));
  }
});
