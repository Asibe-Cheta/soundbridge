import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTransferableConnectCountry,
  TRANSFERABLE_CONNECT_COUNTRIES,
  getCurrencyForCountry,
  deriveCountryFromBankCurrency,
  resolveStripeConnectCountry,
} from '../stripe-connect-countries';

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

// getCurrencyForCountry

test('getCurrencyForCountry: known countries return their currency', () => {
  assert.equal(getCurrencyForCountry('US'), 'USD');
  assert.equal(getCurrencyForCountry('GB'), 'GBP');
  assert.equal(getCurrencyForCountry('DE'), 'EUR');
  assert.equal(getCurrencyForCountry('gb'), 'GBP'); // case-insensitive
});

test('getCurrencyForCountry: unknown country falls back to USD', () => {
  assert.equal(getCurrencyForCountry('XX'), 'USD');
});

// deriveCountryFromBankCurrency

test('deriveCountryFromBankCurrency: unambiguous currencies resolve to their one country', () => {
  assert.equal(deriveCountryFromBankCurrency('GBP'), 'GB');
  assert.equal(deriveCountryFromBankCurrency('gbp'), 'GB'); // case-insensitive
  assert.equal(deriveCountryFromBankCurrency('USD'), 'US');
  assert.equal(deriveCountryFromBankCurrency('CAD'), 'CA');
  assert.equal(deriveCountryFromBankCurrency('DKK'), 'DK');
});

test('deriveCountryFromBankCurrency: EUR is ambiguous (19 countries) -> null', () => {
  assert.equal(deriveCountryFromBankCurrency('EUR'), null);
});

test('deriveCountryFromBankCurrency: CHF is ambiguous (CH, LI) -> null', () => {
  assert.equal(deriveCountryFromBankCurrency('CHF'), null);
});

test('deriveCountryFromBankCurrency: unsupported currency (e.g. NGN) -> null', () => {
  assert.equal(deriveCountryFromBankCurrency('NGN'), null);
});

test('deriveCountryFromBankCurrency: null/undefined -> null', () => {
  assert.equal(deriveCountryFromBankCurrency(null), null);
  assert.equal(deriveCountryFromBankCurrency(undefined), null);
});

// resolveStripeConnectCountry -- the core decision used by
// /api/stripe/connect/create-account.

test('resolveStripeConnectCountry: GBP bank account wins even when profile country is unset (today\'s real bug: Monzo + no profile country)', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: null, bankCurrency: 'GBP' });
  assert.deepEqual(result, { ok: true, country: 'GB', derivedFromBank: true });
});

test('resolveStripeConnectCountry: GBP bank account wins even when profile country is set to something else (e.g. stale NG)', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: 'NG', bankCurrency: 'GBP' });
  assert.deepEqual(result, { ok: true, country: 'GB', derivedFromBank: true });
});

test('resolveStripeConnectCountry: no bank account, falls back to a valid profile country', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: 'DE', bankCurrency: null });
  assert.deepEqual(result, { ok: true, country: 'DE', derivedFromBank: false });
});

test('resolveStripeConnectCountry: EUR bank currency is ambiguous, falls back to profile country', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: 'FR', bankCurrency: 'EUR' });
  assert.deepEqual(result, { ok: true, country: 'FR', derivedFromBank: false });
});

test('resolveStripeConnectCountry: nothing usable at all -> COUNTRY_NOT_SET', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: null, bankCurrency: null });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'COUNTRY_NOT_SET');
    assert.equal(result.status, 400);
  }
});

test('resolveStripeConnectCountry: EUR bank currency + no profile country -> COUNTRY_NOT_SET (can\'t disambiguate EUR)', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: null, bankCurrency: 'EUR' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'COUNTRY_NOT_SET');
});

test('resolveStripeConnectCountry: profile country set but not transferable -> COUNTRY_NOT_SUPPORTED, names the country', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: 'NG', bankCurrency: null });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, 'COUNTRY_NOT_SUPPORTED');
    assert.match(result.error, /NG/);
  }
});

test('resolveStripeConnectCountry: unsupported bank currency (NGN) + unsupported profile country -> COUNTRY_NOT_SUPPORTED from profile', () => {
  const result = resolveStripeConnectCountry({ profileCountryRaw: 'NG', bankCurrency: 'NGN' });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'COUNTRY_NOT_SUPPORTED');
});
