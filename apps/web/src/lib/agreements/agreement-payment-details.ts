import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Validation and client-safe shaping for the "payment details for
 * commission" section added to the partner agreement signing flow
 * (/agreements/sign/[token]). The one rule that matters most: the raw
 * account number (and IBAN, if given) must never appear in a client
 * response, a log line, or an error message -- only accountLast4. This
 * flow sends no emails and the PDF (agreement-pdf.ts) is never given these
 * fields at all, so there is nothing to leak on those paths structurally.
 */

export function isValidPaymentAccountName(name: string): boolean {
  return name.trim().length >= 2;
}

/** UK sort code: exactly 6 digits. Accepts common "12-34-56" formatting and strips it before checking. */
export function isValidUkSortCode(sortCode: string): boolean {
  return /^\d{6}$/.test(normalizeDigits(sortCode));
}

/** UK account number: exactly 8 digits. */
export function isValidUkAccountNumber(accountNumber: string): boolean {
  return /^\d{8}$/.test(normalizeDigits(accountNumber));
}

/** Optional, for non-UK accounts. Permissive format check (length + alnum), not a full checksum/mod-97 validation. */
export function isValidIban(iban: string): boolean {
  const normalized = iban.trim().replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(normalized);
}

/** Optional, for non-UK accounts. 8 or 11 characters: 4 letter bank code, 2 letter country, 2 alphanumeric location, optional 3 alphanumeric branch. */
export function isValidSwiftBic(swiftBic: string): boolean {
  const normalized = swiftBic.trim().toUpperCase();
  return /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(normalized);
}

export function normalizeDigits(value: string): string {
  return value.replace(/[\s-]/g, '');
}

export function lastFourDigits(accountNumber: string): string {
  return normalizeDigits(accountNumber).slice(-4);
}

export type PaymentDetailsPayload = {
  accountName: string;
  sortCode: string;
  /** Raw 8-digit UK account number -- caller must encrypt before storing and must never forward this value to a client response, log, or error message. */
  accountNumber: string;
  iban: string | null;
  swiftBic: string | null;
};

export type PaymentDetailsValidationResult =
  | { ok: true; data: PaymentDetailsPayload }
  | { ok: false; error: string };

export function validatePaymentDetailsPayload(body: unknown): PaymentDetailsValidationResult {
  const b = (body ?? {}) as Record<string, unknown>;

  const accountName = typeof b.paymentAccountName === 'string' ? b.paymentAccountName.trim() : '';
  const sortCode = typeof b.paymentSortCode === 'string' ? normalizeDigits(b.paymentSortCode) : '';
  const accountNumber = typeof b.paymentAccountNumber === 'string' ? normalizeDigits(b.paymentAccountNumber) : '';
  const ibanRaw = typeof b.paymentIban === 'string' ? b.paymentIban.trim() : '';
  const swiftBicRaw = typeof b.paymentSwiftBic === 'string' ? b.paymentSwiftBic.trim() : '';

  if (!isValidPaymentAccountName(accountName)) {
    return { ok: false, error: 'Please enter the account name for payment details.' };
  }
  if (!isValidUkSortCode(sortCode)) {
    return { ok: false, error: 'Please enter a valid 6-digit sort code.' };
  }
  if (!isValidUkAccountNumber(accountNumber)) {
    return { ok: false, error: 'Please enter a valid 8-digit account number.' };
  }
  if (ibanRaw.length > 0 && !isValidIban(ibanRaw)) {
    return { ok: false, error: 'Please enter a valid IBAN, or leave it blank.' };
  }
  if (swiftBicRaw.length > 0 && !isValidSwiftBic(swiftBicRaw)) {
    return { ok: false, error: 'Please enter a valid SWIFT/BIC code, or leave it blank.' };
  }

  return {
    ok: true,
    data: {
      accountName,
      sortCode,
      accountNumber,
      iban: ibanRaw.length > 0 ? ibanRaw.toUpperCase().replace(/\s+/g, '') : null,
      swiftBic: swiftBicRaw.length > 0 ? swiftBicRaw.toUpperCase() : null,
    },
  };
}

/** Everything the sign endpoint's success response is allowed to contain about payment details -- no full account number or IBAN field exists on this type. */
export type PaymentDetailsClientSafeResult = {
  accountLast4: string;
};

export function buildPaymentDetailsClientSafeResult(accountNumber: string): PaymentDetailsClientSafeResult {
  return { accountLast4: lastFourDigits(accountNumber) };
}

export type SavePaymentDetailsResult =
  | { saved: true; accountLast4: string }
  | { saved: false; accountLast4: null; errorForLog: string };

/**
 * Encrypts and upserts a payment-details row, and is the single place that
 * decides what "failed to save" means -- used by both the sign route (right
 * after sign_partner_agreement succeeds) and the resubmit route (for a
 * signer coming back after that first attempt failed). Upsert, not insert,
 * so calling this again for the same agreement_id (a resubmit, or a retry
 * after a transient failure) corrects the row instead of erroring on the
 * primary key.
 *
 * `encrypt` is injected (rather than importing encryptSecret directly) so
 * this is unit-testable without a real TOTP_ENCRYPTION_KEY, and so a thrown
 * encryption error (key missing/invalid) is caught here in exactly the same
 * place as a Postgres insert error -- the caller never has to tell the two
 * failure modes apart. Neither failure mode's message can contain the raw
 * account number: encryptSecret's own errors are about the key, never the
 * plaintext, and no column here is unique-constrained in a way that could
 * echo a value back in a Postgres error.
 */
export async function savePaymentDetails(
  supabase: SupabaseClient,
  agreementId: string,
  payment: PaymentDetailsPayload,
  encrypt: (plaintext: string) => string,
): Promise<SavePaymentDetailsResult> {
  try {
    const accountNumberEncrypted = encrypt(payment.accountNumber);
    const ibanEncrypted = payment.iban ? encrypt(payment.iban) : null;
    const accountLast4 = lastFourDigits(payment.accountNumber);

    const { error } = await supabase.from('agreement_payment_details').upsert({
      agreement_id: agreementId,
      account_name: payment.accountName,
      sort_code: payment.sortCode,
      account_number_encrypted: accountNumberEncrypted,
      account_last4: accountLast4,
      iban_encrypted: ibanEncrypted,
      swift_bic: payment.swiftBic,
      updated_at: new Date().toISOString(),
    });

    if (error) {
      return { saved: false, accountLast4: null, errorForLog: error.message };
    }
    return { saved: true, accountLast4 };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error saving payment details';
    return { saved: false, accountLast4: null, errorForLog: message };
  }
}
