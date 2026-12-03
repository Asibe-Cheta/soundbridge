import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/src/lib/supabase';
import { encryptSecret } from '@/src/lib/encryption';
import { extractClientIp } from '@/src/lib/digital-card-auth';
import { PlainTextEmailService } from '@/src/lib/plain-text-email-service';
import { GRATITUDE_PARTNERSHIP_CONFIG } from '../../../agreement/gratitude-partnership/gratitudePartnershipLegalText';
import {
  buildGratitudeSignatureAdminNoticeEmail,
  buildGratitudeSignatureClientResponse,
  buildGratitudeSignatureConfirmationEmail,
  lastFourDigits,
  validateGratitudeSignaturePayload,
} from '@/src/lib/agreement-gratitude-partnership';

const ADMIN_NOTICE_EMAIL = 'contact@soundbridge.live';

/**
 * POST /api/agreement/gratitude-partnership
 *
 * Public, unauthenticated -- same shape as /api/agreement/partner: this
 * route is the trust boundary, not a signed-in session. Writes go through
 * the service-role client because gratitude_partnership_agreement_signatures
 * has RLS enabled with zero client policies (service role only).
 *
 * The raw bank account number is held only long enough to encrypt it and
 * compute its last 4 digits -- it is never logged, never put in the
 * response, and never put in either email.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const validated = validateGratitudeSignaturePayload(body);
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 });
  }
  const data = validated.data;

  const ip = extractClientIp(request);
  const userAgent = request.headers.get('user-agent') || 'unknown';
  const agreedAt = new Date().toISOString();

  const accountNumberLast4 = lastFourDigits(data.bankAccountNumber);
  const bankAccountNumberEncrypted = encryptSecret(data.bankAccountNumber);

  const supabase = createServiceClient();

  // Best-effort: sign-ups/tips from this event can be tracked against the
  // organiser's profile if it exists, but a missing profile must never
  // block signing.
  let organiserProfileId: string | null = null;
  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('id')
      .ilike('username', GRATITUDE_PARTNERSHIP_CONFIG.organiserUsername)
      .maybeSingle();
    organiserProfileId = profile?.id ?? null;
  } catch (e) {
    console.error('[agreement/gratitude-partnership] organiser profile lookup failed:', e);
  }

  const { data: inserted, error: insertError } = await supabase
    .from('gratitude_partnership_agreement_signatures')
    .insert({
      full_name: data.fullName,
      organisation: data.organisation,
      email: data.email,
      phone: data.phone,
      typed_signature: data.typedSignature,
      agreed_at: agreedAt,
      ip_address: ip,
      user_agent: userAgent,
      organiser_profile_id: organiserProfileId,
      bank_account_name: data.bankAccountName,
      bank_name: data.bankName,
      bank_account_number_encrypted: bankAccountNumberEncrypted,
      bank_account_last4: accountNumberLast4,
    })
    .select('id, full_name, agreed_at')
    .single();

  if (insertError || !inserted) {
    // Never include request body contents in the error log -- it still
    // contains the raw account number at this point in the request.
    console.error('[agreement/gratitude-partnership] insert failed:', insertError?.message);
    return NextResponse.json({ error: 'Could not save your signature. Please try again.' }, { status: 500 });
  }

  const confirmationEmail = buildGratitudeSignatureConfirmationEmail({
    fullName: inserted.full_name,
    agreedAt: inserted.agreed_at,
    bankAccountLast4: accountNumberLast4,
  });
  const adminEmail = buildGratitudeSignatureAdminNoticeEmail({
    fullName: data.fullName,
    organisation: data.organisation,
    email: data.email,
    phone: data.phone,
    agreedAt: inserted.agreed_at,
    bankAccountLast4: accountNumberLast4,
    organiserProfileId,
  });

  await Promise.allSettled([
    PlainTextEmailService.sendPlainTextEmail({
      to: data.email,
      subject: confirmationEmail.subject,
      text: confirmationEmail.text,
      html: confirmationEmail.html,
    }),
    PlainTextEmailService.sendPlainTextEmail({
      to: ADMIN_NOTICE_EMAIL,
      subject: adminEmail.subject,
      text: adminEmail.text,
      html: adminEmail.html,
    }),
  ]);

  return NextResponse.json(
    buildGratitudeSignatureClientResponse({
      id: inserted.id,
      fullName: inserted.full_name,
      agreedAt: inserted.agreed_at,
      bankAccountLast4: accountNumberLast4,
    }),
  );
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
