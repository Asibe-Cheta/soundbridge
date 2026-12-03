import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGratitudeSignatureAdminNoticeEmail,
  buildGratitudeSignatureClientResponse,
  buildGratitudeSignatureConfirmationEmail,
  isValidBankAccountName,
  isValidBankName,
  isValidEmail,
  isValidFullName,
  isValidNigerianAccountNumber,
  isValidPhone,
  isValidTypedSignature,
  lastFourDigits,
  validateGratitudeSignaturePayload,
} from '../agreement-gratitude-partnership';

const RAW_ACCOUNT_NUMBER = '1234567890';

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    fullName: 'Chidi Okafor',
    organisation: 'Okafor Events',
    email: 'chidi@example.com',
    phone: '+2348012345678',
    agreed: true,
    typedSignature: 'Chidi Okafor',
    bankAccountName: 'Chidi Okafor',
    bankName: 'GTBank',
    bankAccountNumber: RAW_ACCOUNT_NUMBER,
    ...overrides,
  };
}

// --- field validators ------------------------------------------------------

test('isValidEmail', () => {
  assert.equal(isValidEmail('a@b.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail(''), false);
});

test('isValidPhone', () => {
  assert.equal(isValidPhone('+2348012345678'), true);
  assert.equal(isValidPhone('08012345678'), true);
  assert.equal(isValidPhone('123'), false);
  assert.equal(isValidPhone(''), false);
});

test('isValidFullName', () => {
  assert.equal(isValidFullName('Kem Mukoro'), true);
  assert.equal(isValidFullName('K'), false);
  assert.equal(isValidFullName('  '), false);
});

test('isValidTypedSignature', () => {
  assert.equal(isValidTypedSignature('Kem Mukoro'), true);
  assert.equal(isValidTypedSignature('K'), false);
});

test('isValidNigerianAccountNumber: exactly 10 digits', () => {
  assert.equal(isValidNigerianAccountNumber('1234567890'), true);
  assert.equal(isValidNigerianAccountNumber('123456789'), false); // 9 digits
  assert.equal(isValidNigerianAccountNumber('12345678901'), false); // 11 digits
  assert.equal(isValidNigerianAccountNumber('123456789a'), false); // non-digit
  assert.equal(isValidNigerianAccountNumber(''), false);
  assert.equal(isValidNigerianAccountNumber('  1234567890  '), true); // trims
});

test('isValidBankAccountName / isValidBankName', () => {
  assert.equal(isValidBankAccountName('Chidi Okafor'), true);
  assert.equal(isValidBankAccountName('C'), false);
  assert.equal(isValidBankName('GTBank'), true);
  assert.equal(isValidBankName(''), false);
});

test('lastFourDigits', () => {
  assert.equal(lastFourDigits('1234567890'), '7890');
  assert.equal(lastFourDigits('  1234567890  '), '7890');
});

// --- validateGratitudeSignaturePayload -------------------------------------

test('validateGratitudeSignaturePayload: valid payload passes and normalizes fields', () => {
  const result = validateGratitudeSignaturePayload(validBody());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.fullName, 'Chidi Okafor');
    assert.equal(result.data.organisation, 'Okafor Events');
    assert.equal(result.data.bankAccountNumber, RAW_ACCOUNT_NUMBER);
  }
});

test('validateGratitudeSignaturePayload: organisation is optional -> null', () => {
  const result = validateGratitudeSignaturePayload(validBody({ organisation: '' }));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.organisation, null);
  }
});

test('validateGratitudeSignaturePayload: rejects missing full name', () => {
  const result = validateGratitudeSignaturePayload(validBody({ fullName: 'X' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /full name/i);
});

test('validateGratitudeSignaturePayload: rejects invalid email', () => {
  const result = validateGratitudeSignaturePayload(validBody({ email: 'not-an-email' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /email/i);
});

test('validateGratitudeSignaturePayload: rejects invalid phone', () => {
  const result = validateGratitudeSignaturePayload(validBody({ phone: '123' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /phone/i);
});

test('validateGratitudeSignaturePayload: rejects when not agreed', () => {
  const result = validateGratitudeSignaturePayload(validBody({ agreed: false }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /agree/i);
});

test('validateGratitudeSignaturePayload: rejects missing typed signature', () => {
  const result = validateGratitudeSignaturePayload(validBody({ typedSignature: '' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /sign/i);
});

test('validateGratitudeSignaturePayload: rejects missing bank account name', () => {
  const result = validateGratitudeSignaturePayload(validBody({ bankAccountName: '' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /account name/i);
});

test('validateGratitudeSignaturePayload: rejects missing bank name', () => {
  const result = validateGratitudeSignaturePayload(validBody({ bankName: '' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /bank name/i);
});

test('validateGratitudeSignaturePayload: rejects account number that is not exactly 10 digits', () => {
  const nineDigits = validateGratitudeSignaturePayload(validBody({ bankAccountNumber: '123456789' }));
  assert.equal(nineDigits.ok, false);
  if (!nineDigits.ok) assert.match(nineDigits.error, /10-digit/i);

  const elevenDigits = validateGratitudeSignaturePayload(validBody({ bankAccountNumber: '123456789012' }));
  assert.equal(elevenDigits.ok, false);

  const withLetters = validateGratitudeSignaturePayload(validBody({ bankAccountNumber: '12345abcde' }));
  assert.equal(withLetters.ok, false);
});

test('validateGratitudeSignaturePayload: rejects non-object body', () => {
  const result = validateGratitudeSignaturePayload(null);
  assert.equal(result.ok, false);
});

// --- the rule that matters most: the raw account number must never appear
// in anything client- or email-visible ------------------------------------

test('buildGratitudeSignatureClientResponse never contains the full account number, only last4', () => {
  const response = buildGratitudeSignatureClientResponse({
    id: 'agreement-id-1',
    fullName: 'Chidi Okafor',
    agreedAt: new Date().toISOString(),
    bankAccountLast4: lastFourDigits(RAW_ACCOUNT_NUMBER),
  });

  const serialized = JSON.stringify(response);
  assert.equal(serialized.includes(RAW_ACCOUNT_NUMBER), false);
  assert.equal(serialized.includes('7890'), true);

  // Structural guarantee: no key on the response type even carries a full number.
  assert.deepEqual(Object.keys(response).sort(), ['agreedAt', 'bankAccountLast4', 'fullName', 'id', 'success'].sort());
});

test('buildGratitudeSignatureConfirmationEmail never contains the full account number', () => {
  const email = buildGratitudeSignatureConfirmationEmail({
    fullName: 'Chidi Okafor',
    agreedAt: new Date().toISOString(),
    bankAccountLast4: lastFourDigits(RAW_ACCOUNT_NUMBER),
  });

  assert.equal(email.text.includes(RAW_ACCOUNT_NUMBER), false);
  assert.equal(email.html.includes(RAW_ACCOUNT_NUMBER), false);
  assert.equal(email.text.includes('7890'), true);
  assert.equal(email.html.includes('7890'), true);
});

test('buildGratitudeSignatureAdminNoticeEmail never contains the full account number', () => {
  const email = buildGratitudeSignatureAdminNoticeEmail({
    fullName: 'Chidi Okafor',
    organisation: 'Okafor Events',
    email: 'chidi@example.com',
    phone: '+2348012345678',
    agreedAt: new Date().toISOString(),
    bankAccountLast4: lastFourDigits(RAW_ACCOUNT_NUMBER),
    organiserProfileId: 'profile-id-1',
  });

  assert.equal(email.text.includes(RAW_ACCOUNT_NUMBER), false);
  assert.equal(email.html.includes(RAW_ACCOUNT_NUMBER), false);
  assert.equal(email.text.includes('7890'), true);
});

test('buildGratitudeSignatureAdminNoticeEmail handles no matching organiser profile', () => {
  const email = buildGratitudeSignatureAdminNoticeEmail({
    fullName: 'Chidi Okafor',
    organisation: null,
    email: 'chidi@example.com',
    phone: '+2348012345678',
    agreedAt: new Date().toISOString(),
    bankAccountLast4: '7890',
    organiserProfileId: null,
  });

  assert.match(email.text, /no matching @officialkemmukoro profile found/i);
});

test('buildGratitudeSignatureAdminNoticeEmail escapes HTML-special characters in free-text fields', () => {
  const email = buildGratitudeSignatureAdminNoticeEmail({
    fullName: '<script>alert(1)</script>',
    organisation: null,
    email: 'chidi@example.com',
    phone: '+2348012345678',
    agreedAt: new Date().toISOString(),
    bankAccountLast4: '7890',
    organiserProfileId: null,
  });

  assert.equal(email.html.includes('<script>'), false);
  assert.match(email.html, /&lt;script&gt;/);
});
