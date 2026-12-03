/**
 * Validation and response/email shaping for the GRATITUDE partnership
 * agreement (/agreement/gratitude-partnership). Deliberately standalone --
 * does not import from src/lib/agreements/ (the in-progress Talk 2 Dan
 * template system) or any other in-flight work.
 *
 * The one rule that matters most here: the raw bank account number must
 * never appear in a client response, an email, a log line, or an error
 * message -- only bankAccountLast4. Every function below that builds
 * something client- or email-visible takes a `*Last4` value, never the
 * full number, so there is nothing to accidentally leak at the call site.
 */

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

/** Permissive on purpose (international numbers, spaces, dashes) -- just enough to catch empty/garbage input. */
export function isValidPhone(phone: string): boolean {
  return /^[+\d][\d\s()-]{6,19}$/.test(phone.trim());
}

export function isValidFullName(name: string): boolean {
  return name.trim().length >= 2;
}

export function isValidTypedSignature(signature: string): boolean {
  return signature.trim().length >= 2;
}

/** Nigerian NUBAN: exactly 10 digits. */
export function isValidNigerianAccountNumber(accountNumber: string): boolean {
  return /^\d{10}$/.test(accountNumber.trim());
}

export function isValidBankAccountName(name: string): boolean {
  return name.trim().length >= 2;
}

export function isValidBankName(name: string): boolean {
  return name.trim().length >= 2;
}

export function lastFourDigits(accountNumber: string): string {
  const trimmed = accountNumber.trim();
  return trimmed.slice(-4);
}

export type GratitudeSignaturePayload = {
  fullName: string;
  organisation: string | null;
  email: string;
  phone: string;
  typedSignature: string;
  bankAccountName: string;
  bankName: string;
  /** Raw 10-digit account number -- caller must encrypt before storing and must never forward this value to a client response or email. */
  bankAccountNumber: string;
};

export type ValidationResult =
  | { ok: true; data: GratitudeSignaturePayload }
  | { ok: false; error: string };

/**
 * Validates and normalizes the raw request body. Returns the parsed
 * bankAccountNumber in the result only so the caller can encrypt it --
 * nothing downstream of this function should hold onto it longer than
 * necessary to call encryptSecret() and compute lastFourDigits().
 */
export function validateGratitudeSignaturePayload(body: unknown): ValidationResult {
  const b = (body ?? {}) as Record<string, unknown>;

  const fullName = typeof b.fullName === 'string' ? b.fullName.trim() : '';
  const organisationRaw = typeof b.organisation === 'string' ? b.organisation.trim() : '';
  const organisation = organisationRaw.length > 0 ? organisationRaw : null;
  const email = typeof b.email === 'string' ? b.email.trim() : '';
  const phone = typeof b.phone === 'string' ? b.phone.trim() : '';
  const agreed = b.agreed === true;
  const typedSignature = typeof b.typedSignature === 'string' ? b.typedSignature.trim() : '';
  const bankAccountName = typeof b.bankAccountName === 'string' ? b.bankAccountName.trim() : '';
  const bankName = typeof b.bankName === 'string' ? b.bankName.trim() : '';
  const bankAccountNumber = typeof b.bankAccountNumber === 'string' ? b.bankAccountNumber.trim() : '';

  if (!isValidFullName(fullName)) {
    return { ok: false, error: 'Please enter your full name.' };
  }
  if (!isValidEmail(email)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  if (!isValidPhone(phone)) {
    return { ok: false, error: 'Please enter a valid phone number.' };
  }
  if (!agreed) {
    return { ok: false, error: 'You must confirm you have read and agree to the agreement.' };
  }
  if (!isValidTypedSignature(typedSignature)) {
    return { ok: false, error: 'Please type your name to sign.' };
  }
  if (!isValidBankAccountName(bankAccountName)) {
    return { ok: false, error: 'Please enter the bank account name.' };
  }
  if (!isValidBankName(bankName)) {
    return { ok: false, error: 'Please enter the bank name.' };
  }
  if (!isValidNigerianAccountNumber(bankAccountNumber)) {
    return { ok: false, error: 'Please enter a valid 10-digit account number.' };
  }

  return {
    ok: true,
    data: {
      fullName,
      organisation,
      email,
      phone,
      typedSignature,
      bankAccountName,
      bankName,
      bankAccountNumber,
    },
  };
}

/** Everything a successful client response is allowed to contain -- no full account number field exists on this type. */
export type GratitudeSignatureClientResponse = {
  success: true;
  id: string;
  fullName: string;
  agreedAt: string;
  bankAccountLast4: string;
};

export function buildGratitudeSignatureClientResponse(params: {
  id: string;
  fullName: string;
  agreedAt: string;
  bankAccountLast4: string;
}): GratitudeSignatureClientResponse {
  return {
    success: true,
    id: params.id,
    fullName: params.fullName,
    agreedAt: params.agreedAt,
    bankAccountLast4: params.bankAccountLast4,
  };
}

const EVENT_LABEL = 'GRATITUDE live recording concert — 10 December 2026, Port Harcourt';

export function buildGratitudeSignatureConfirmationEmail(params: {
  fullName: string;
  agreedAt: string;
  bankAccountLast4: string;
}): { subject: string; text: string; html: string } {
  const subject = `Your signed GRATITUDE partnership agreement`;
  const agreedDate = new Date(params.agreedAt).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const text = [
    `Hi ${params.fullName},`,
    '',
    `This confirms you've signed the SoundBridge partnership agreement for the ${EVENT_LABEL}.`,
    '',
    `Signed: ${agreedDate}`,
    `Bank account on file for the financial support payment: ending ${params.bankAccountLast4}`,
    '',
    `If anything about your bank details needs to change, reply to this email -- do not send account numbers by email.`,
    '',
    `Thanks,`,
    `SoundBridge`,
  ].join('\n');

  const html = `<p>Hi ${escapeHtml(params.fullName)},</p>
<p>This confirms you've signed the SoundBridge partnership agreement for the ${escapeHtml(EVENT_LABEL)}.</p>
<p><strong>Signed:</strong> ${escapeHtml(agreedDate)}<br/>
<strong>Bank account on file for the financial support payment:</strong> ending ${escapeHtml(params.bankAccountLast4)}</p>
<p>If anything about your bank details needs to change, reply to this email -- please don't send account numbers by email.</p>
<p>Thanks,<br/>SoundBridge</p>`;

  return { subject, text, html };
}

export function buildGratitudeSignatureAdminNoticeEmail(params: {
  fullName: string;
  organisation: string | null;
  email: string;
  phone: string;
  agreedAt: string;
  bankAccountLast4: string;
  organiserProfileId: string | null;
}): { subject: string; text: string; html: string } {
  const subject = `GRATITUDE partnership agreement signed — ${params.fullName}`;
  const agreedDate = new Date(params.agreedAt).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  const lines = [
    `${EVENT_LABEL} partnership agreement signed.`,
    '',
    `Name: ${params.fullName}`,
    `Organisation: ${params.organisation ?? '(none given)'}`,
    `Email: ${params.email}`,
    `Phone: ${params.phone}`,
    `Signed: ${agreedDate}`,
    `Bank account on file: ending ${params.bankAccountLast4}`,
    `Organiser profile matched: ${params.organiserProfileId ?? '(no matching @officialkemmukoro profile found)'}`,
  ];

  const text = lines.join('\n');
  const html = `<p>${lines.map(escapeHtml).join('<br/>')}</p>`;

  return { subject, text, html };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
