import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildPaymentDetailsClientSafeResult,
  isValidIban,
  isValidPaymentAccountName,
  isValidSwiftBic,
  isValidUkAccountNumber,
  isValidUkSortCode,
  lastFourDigits,
  savePaymentDetails,
  validatePaymentDetailsPayload,
  type PaymentDetailsPayload,
} from '../agreements/agreement-payment-details';

const RAW_ACCOUNT_NUMBER = '12345678';
const RAW_IBAN = 'GB29NWBK60161331926819';

function makePayment(overrides: Partial<PaymentDetailsPayload> = {}): PaymentDetailsPayload {
  return {
    accountName: 'Daniel Edmund',
    sortCode: '123456',
    accountNumber: RAW_ACCOUNT_NUMBER,
    iban: null,
    swiftBic: null,
    ...overrides,
  };
}

function makeFakeSupabase(upsertResult: { error: { message: string } | null }) {
  const upsertCalls: Record<string, unknown>[] = [];
  const supabase = {
    from(_table: string) {
      return {
        upsert: async (row: Record<string, unknown>) => {
          upsertCalls.push(row);
          return upsertResult;
        },
      };
    },
  } as unknown as SupabaseClient;
  return { supabase, upsertCalls };
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    paymentAccountName: 'Daniel Edmund',
    paymentSortCode: '12-34-56',
    paymentAccountNumber: RAW_ACCOUNT_NUMBER,
    ...overrides,
  };
}

// --- field validators ------------------------------------------------------

test('isValidPaymentAccountName', () => {
  assert.equal(isValidPaymentAccountName('Daniel Edmund'), true);
  assert.equal(isValidPaymentAccountName('D'), false);
});

test('isValidUkSortCode: exactly 6 digits, dash-formatted input accepted', () => {
  assert.equal(isValidUkSortCode('123456'), true);
  assert.equal(isValidUkSortCode('12-34-56'), true);
  assert.equal(isValidUkSortCode('12345'), false); // 5 digits
  assert.equal(isValidUkSortCode('1234567'), false); // 7 digits
  assert.equal(isValidUkSortCode('12-34-5a'), false);
  assert.equal(isValidUkSortCode(''), false);
});

test('isValidUkAccountNumber: exactly 8 digits', () => {
  assert.equal(isValidUkAccountNumber('12345678'), true);
  assert.equal(isValidUkAccountNumber('1234567'), false); // 7 digits
  assert.equal(isValidUkAccountNumber('123456789'), false); // 9 digits
  assert.equal(isValidUkAccountNumber('1234567a'), false);
  assert.equal(isValidUkAccountNumber(''), false);
});

test('isValidIban: permissive format check', () => {
  assert.equal(isValidIban('GB29 NWBK 6016 1331 9268 19'), true);
  assert.equal(isValidIban('GB29NWBK60161331926819'), true);
  assert.equal(isValidIban('not-an-iban'), false);
  assert.equal(isValidIban(''), false);
});

test('isValidSwiftBic: 8 or 11 characters', () => {
  assert.equal(isValidSwiftBic('NWBKGB2L'), true);
  assert.equal(isValidSwiftBic('NWBKGB2LXXX'), true);
  assert.equal(isValidSwiftBic('short'), false);
  assert.equal(isValidSwiftBic(''), false);
});

test('lastFourDigits', () => {
  assert.equal(lastFourDigits('12345678'), '5678');
  assert.equal(lastFourDigits('12-34-56-78'), '5678');
});

// --- validatePaymentDetailsPayload -----------------------------------------

test('validatePaymentDetailsPayload: valid UK-only payload passes', () => {
  const result = validatePaymentDetailsPayload(validBody());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.accountNumber, RAW_ACCOUNT_NUMBER);
    assert.equal(result.data.sortCode, '123456');
    assert.equal(result.data.iban, null);
    assert.equal(result.data.swiftBic, null);
  }
});

test('validatePaymentDetailsPayload: valid payload with optional IBAN and SWIFT/BIC passes', () => {
  const result = validatePaymentDetailsPayload(
    validBody({ paymentIban: 'GB29 NWBK 6016 1331 9268 19', paymentSwiftBic: 'NWBKGB2L' }),
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.iban, 'GB29NWBK60161331926819');
    assert.equal(result.data.swiftBic, 'NWBKGB2L');
  }
});

test('validatePaymentDetailsPayload: rejects missing account name', () => {
  const result = validatePaymentDetailsPayload(validBody({ paymentAccountName: 'D' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /account name/i);
});

test('validatePaymentDetailsPayload: rejects a sort code that is not exactly 6 digits', () => {
  const tooShort = validatePaymentDetailsPayload(validBody({ paymentSortCode: '1234' }));
  assert.equal(tooShort.ok, false);
  if (!tooShort.ok) assert.match(tooShort.error, /sort code/i);

  const tooLong = validatePaymentDetailsPayload(validBody({ paymentSortCode: '1234567' }));
  assert.equal(tooLong.ok, false);
});

test('validatePaymentDetailsPayload: rejects an account number that is not exactly 8 digits', () => {
  const sevenDigits = validatePaymentDetailsPayload(validBody({ paymentAccountNumber: '1234567' }));
  assert.equal(sevenDigits.ok, false);
  if (!sevenDigits.ok) assert.match(sevenDigits.error, /8-digit/i);

  const nineDigits = validatePaymentDetailsPayload(validBody({ paymentAccountNumber: '123456789' }));
  assert.equal(nineDigits.ok, false);

  const withLetters = validatePaymentDetailsPayload(validBody({ paymentAccountNumber: '1234abcd' }));
  assert.equal(withLetters.ok, false);
});

test('validatePaymentDetailsPayload: rejects an invalid IBAN when one is given', () => {
  const result = validatePaymentDetailsPayload(validBody({ paymentIban: 'not-an-iban' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /IBAN/);
});

test('validatePaymentDetailsPayload: rejects an invalid SWIFT/BIC when one is given', () => {
  const result = validatePaymentDetailsPayload(validBody({ paymentSwiftBic: 'bad' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /SWIFT/);
});

test('validatePaymentDetailsPayload: rejects non-object body', () => {
  const result = validatePaymentDetailsPayload(null);
  assert.equal(result.ok, false);
});

// --- the rule that matters most: the raw account number must never appear
// in anything client-visible --------------------------------------------

test('buildPaymentDetailsClientSafeResult never contains the full account number, only last4', () => {
  const result = buildPaymentDetailsClientSafeResult(RAW_ACCOUNT_NUMBER);
  const serialized = JSON.stringify(result);

  assert.equal(serialized.includes(RAW_ACCOUNT_NUMBER), false);
  assert.equal(result.accountLast4, '5678');

  // Structural guarantee: the only key is accountLast4 -- no field could
  // carry a full number even by accident at this call site.
  assert.deepEqual(Object.keys(result), ['accountLast4']);
});

test('PaymentDetailsPayload parsed from validatePaymentDetailsPayload carries the raw number only on the server-side type, never serialized to a client-safe shape directly', () => {
  const result = validatePaymentDetailsPayload(validBody());
  assert.equal(result.ok, true);
  if (!result.ok) return;

  // Simulates the sign route: the only thing derived from the validated
  // payload that is allowed to reach the client is this.
  const clientSafe = buildPaymentDetailsClientSafeResult(result.data.accountNumber);
  assert.equal(JSON.stringify(clientSafe).includes(RAW_ACCOUNT_NUMBER), false);
});

// --- savePaymentDetails: unifies "encryption threw" and "insert failed"
// into one failure shape, and that shape never carries the raw number ----

/** Base64, not a readable wrapper -- so "does the stored value contain the raw digits as text" is a meaningful check, not a tautology. */
function fakeEncrypt(plaintext: string): string {
  return Buffer.from(plaintext, 'utf8').toString('base64');
}

test('savePaymentDetails: success -> saved true, correct last4, upsert called with encrypted fields', async () => {
  const { supabase, upsertCalls } = makeFakeSupabase({ error: null });
  const encryptCalls: string[] = [];
  const encrypt = (plaintext: string) => {
    encryptCalls.push(plaintext);
    return fakeEncrypt(plaintext);
  };

  const result = await savePaymentDetails(supabase, 'agreement-1', makePayment({ iban: RAW_IBAN }), encrypt);

  assert.deepEqual(result, { saved: true, accountLast4: '5678' });
  assert.equal(upsertCalls.length, 1);
  assert.deepEqual(encryptCalls, [RAW_ACCOUNT_NUMBER, RAW_IBAN]);
  assert.equal(upsertCalls[0].account_number_encrypted, fakeEncrypt(RAW_ACCOUNT_NUMBER));
  assert.equal(upsertCalls[0].iban_encrypted, fakeEncrypt(RAW_IBAN));
  assert.equal(upsertCalls[0].account_last4, '5678');
  // The raw account number/IBAN must never be written in cleartext.
  assert.equal(JSON.stringify(upsertCalls[0]).includes(RAW_ACCOUNT_NUMBER), false);
  assert.equal(JSON.stringify(upsertCalls[0]).includes(RAW_IBAN), false);
});

test('savePaymentDetails: no IBAN given -> iban_encrypted is null, not encrypted', async () => {
  const { supabase, upsertCalls } = makeFakeSupabase({ error: null });
  const result = await savePaymentDetails(supabase, 'agreement-1', makePayment(), fakeEncrypt);
  assert.equal(result.saved, true);
  assert.equal(upsertCalls[0].iban_encrypted, null);
});

test('savePaymentDetails: Postgres insert/upsert error -> saved false, no account number in errorForLog', async () => {
  const { supabase } = makeFakeSupabase({ error: { message: 'duplicate key value violates unique constraint' } });
  const result = await savePaymentDetails(supabase, 'agreement-1', makePayment(), fakeEncrypt);

  assert.equal(result.saved, false);
  if (result.saved) return;
  assert.equal(result.accountLast4, null);
  assert.equal(result.errorForLog.includes(RAW_ACCOUNT_NUMBER), false);
});

test('savePaymentDetails: encryption throws (e.g. missing TOTP_ENCRYPTION_KEY) -> treated exactly like an insert failure, never stores plaintext', async () => {
  const { supabase, upsertCalls } = makeFakeSupabase({ error: null });
  const throwingEncrypt = () => {
    throw new Error('TOTP_ENCRYPTION_KEY environment variable is not set.');
  };

  const result = await savePaymentDetails(supabase, 'agreement-1', makePayment(), throwingEncrypt);

  assert.equal(result.saved, false);
  if (result.saved) return;
  assert.equal(result.accountLast4, null);
  assert.match(result.errorForLog, /TOTP_ENCRYPTION_KEY/);
  assert.equal(result.errorForLog.includes(RAW_ACCOUNT_NUMBER), false);
  // The upsert must never have been attempted with plaintext (or at all).
  assert.equal(upsertCalls.length, 0);
});

test('savePaymentDetails: result is never JSON-serializable into something containing the raw account number, on any path', async () => {
  const failingCases = [
    makeFakeSupabase({ error: { message: 'some db error' } }).supabase,
  ];
  for (const supabase of failingCases) {
    const result = await savePaymentDetails(supabase, 'agreement-1', makePayment(), fakeEncrypt);
    assert.equal(JSON.stringify(result).includes(RAW_ACCOUNT_NUMBER), false);
  }

  const { supabase: okSupabase } = makeFakeSupabase({ error: null });
  const okResult = await savePaymentDetails(okSupabase, 'agreement-1', makePayment(), fakeEncrypt);
  assert.equal(JSON.stringify(okResult).includes(RAW_ACCOUNT_NUMBER), false);
});
