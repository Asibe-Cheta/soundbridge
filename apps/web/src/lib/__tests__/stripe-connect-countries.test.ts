import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTransferableConnectCountry, TRANSFERABLE_CONNECT_COUNTRIES } from '../stripe-connect-countries';

test('accepts US, UK, Canada, and Switzerland', () => {
  assert.equal(isTransferableConnectCountry('US'), true);
  assert.equal(isTransferableConnectCountry('GB'), true);
  assert.equal(isTransferableConnectCountry('CA'), true);
  assert.equal(isTransferableConnectCountry('CH'), true);
});

test('accepts EEA member states (EU + Iceland, Liechtenstein, Norway)', () => {
  for (const code of ['DE', 'FR', 'ES', 'IT', 'NL', 'IE', 'IS', 'LI', 'NO']) {
    assert.equal(isTransferableConnectCountry(code), true, `${code} should be transferable`);
  }
});

test('rejects countries outside the US/UK/EEA/Canada/Switzerland set, even ones that can create an Express account', () => {
  // These were in the old (wrong) allowlist in create-account/route.ts --
  // Stripe can create an Express account there, but a transfer to them
  // from a UK platform errors, per Stripe's cross-border-payouts docs.
  for (const code of ['JP', 'SG', 'HK', 'MY', 'TH', 'NZ', 'AU', 'BR', 'MX']) {
    assert.equal(isTransferableConnectCountry(code), false, `${code} should not be transferable`);
  }
});

test('is case-insensitive', () => {
  assert.equal(isTransferableConnectCountry('gb'), true);
  assert.equal(isTransferableConnectCountry('De'), true);
});

test('rejects null/undefined/empty', () => {
  assert.equal(isTransferableConnectCountry(null), false);
  assert.equal(isTransferableConnectCountry(undefined), false);
  assert.equal(isTransferableConnectCountry(''), false);
});

test('the exported list has no duplicates', () => {
  assert.equal(new Set(TRANSFERABLE_CONNECT_COUNTRIES).size, TRANSFERABLE_CONNECT_COUNTRIES.length);
});
