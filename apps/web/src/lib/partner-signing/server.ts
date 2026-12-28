import type { SupabaseClient } from '@supabase/supabase-js';
import { hashAgreementText } from '@/src/lib/agreements/agreement-content';
import { hashAgreementToken, hashesMatch } from '@/src/lib/agreements/agreement-token';
import type { PartnerAgreement } from '@/src/content/agreements';
import { normaliseAgreementText } from './agreement-blocks';
import { generateSignedAgreementPdf, formatSignedAt, type PdfSigner } from './pdf';
import type { RequestRow } from './rules';
import type { SignatureStrokes } from './signature';

export const SIGNING_BUCKET = 'agreement-files';
export const signingFolder = (requestId: string) => `partner-signing/${requestId}`;

/** The exact text that is shown, stored and hashed for an agreement. */
export function agreementSnapshot(agreement: PartnerAgreement): { text: string; textHash: string } {
  const text = normaliseAgreementText(agreement.text);
  return { text, textHash: hashAgreementText(text) };
}

export type SigningRequestRow = RequestRow & {
  id: string;
  agreement_key: string;
  agreement_version: string;
  agreement_title: string;
  agreement_text: string;
  text_hash: string;
  partner_name: string;
  partner_email: string;
  token_hash: string;
  pdf_path: string | null;
  emailed_at: string | null;
  signed_at: string | null;
};

const REQUEST_COLUMNS =
  'id, agreement_key, agreement_version, agreement_title, agreement_text, text_hash, partner_name, partner_email, token_hash, expires_at, status, pdf_path, emailed_at, signed_at';

/** Looks up a request by its raw token. The raw token is never stored or logged. */
export async function findRequestByToken(service: SupabaseClient, token: string): Promise<SigningRequestRow | null> {
  if (typeof token !== 'string' || token.length < 40 || token.length > 100) return null;
  const tokenHash = hashAgreementToken(token);
  const { data } = await service.from('partner_signing_requests').select(REQUEST_COLUMNS).eq('token_hash', tokenHash).maybeSingle();
  const row = data as SigningRequestRow | null;
  if (!row || !hashesMatch(tokenHash, row.token_hash)) return null;
  return row;
}

type SignatureRow = {
  party: 'soundbridge' | 'partner';
  signer_name: string;
  signer_role: string;
  company_name: string;
  signed_at: string;
  signature_strokes: SignatureStrokes;
};

export type FinaliseResult = { pdfSaved: boolean; emailed: boolean; pdfPath?: string; error?: string };

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

export function soundbridgeAgreementsEmail(): string {
  return process.env.PARTNER_SIGNING_SOUNDBRIDGE_EMAIL?.trim() || 'contact@soundbridge.live';
}

type SendEmail = (
  to: string,
  subject: string,
  html: string,
  options: { attachments: Array<{ content: string; filename: string; type: string }> },
) => Promise<boolean>;

/**
 * Once both parties have signed: make the PDF, store it privately, and email
 * it to the partner and to SoundBridge. Safe to run again (the admin page
 * has a button for it): it overwrites the PDF and sends the emails again.
 * A failure here never undoes a signature.
 */
export async function finaliseSignedRequest(
  service: SupabaseClient,
  requestId: string,
  deps: { sendEmail?: SendEmail } = {},
): Promise<FinaliseResult> {
  const { data: req } = await service.from('partner_signing_requests').select(REQUEST_COLUMNS).eq('id', requestId).maybeSingle();
  const request = req as SigningRequestRow | null;
  if (!request || request.status !== 'signed') return { pdfSaved: false, emailed: false, error: 'not_signed' };

  const { data: sigs } = await service
    .from('partner_signing_signatures')
    .select('party, signer_name, signer_role, company_name, signed_at, signature_strokes')
    .eq('request_id', requestId);
  const rows = (sigs ?? []) as SignatureRow[];
  const soundbridge = rows.find((r) => r.party === 'soundbridge');
  const partner = rows.find((r) => r.party === 'partner');
  if (!soundbridge || !partner) return { pdfSaved: false, emailed: false, error: 'missing_signature' };

  const toSigner = (r: SignatureRow, label: string): PdfSigner => ({
    label,
    fullName: r.signer_name,
    role: r.signer_role,
    companyName: r.company_name,
    signedAt: r.signed_at,
    strokes: r.signature_strokes,
  });

  let pdf: Buffer;
  try {
    pdf = await generateSignedAgreementPdf({
      title: request.agreement_title,
      version: request.agreement_version,
      text: request.agreement_text,
      textHash: request.text_hash,
      signers: [toSigner(soundbridge, `For ${soundbridge.company_name}`), toSigner(partner, `For ${partner.company_name}`)],
    });
  } catch (e) {
    console.error('[partner-signing] PDF failed (signatures are recorded):', e);
    return { pdfSaved: false, emailed: false, error: 'pdf_failed' };
  }

  const pdfPath = `${signingFolder(requestId)}/signed-agreement.pdf`;
  const { error: uploadErr } = await service.storage
    .from(SIGNING_BUCKET)
    .upload(pdfPath, pdf, { contentType: 'application/pdf', upsert: true });
  if (uploadErr) {
    console.error('[partner-signing] PDF upload failed (signatures are recorded):', uploadErr.message);
    return { pdfSaved: false, emailed: false, error: 'pdf_upload_failed' };
  }
  await service.from('partner_signing_requests').update({ pdf_path: pdfPath }).eq('id', requestId);

  // Email is a bonus: the partner downloads the PDF on the confirmation page,
  // and the admin page always has it. If email is paused, nothing is lost.

  const sendEmail: SendEmail =
    deps.sendEmail ?? (async (to, subject, html, options) => (await import('@/src/lib/sendgrid-service')).SendGridService.sendHtmlEmail(to, subject, html, options));

  const subject = `Signed agreement: SoundBridge Live Ltd and ${request.partner_name}`;
  const html =
    `<p>Hello,</p>` +
    `<p>The agreement "${escapeHtml(request.agreement_title)}" (version ${escapeHtml(request.agreement_version)}) has now been signed by both parties.</p>` +
    `<p>Signed for SoundBridge Live Ltd by ${escapeHtml(soundbridge.signer_name)}, ${escapeHtml(soundbridge.signer_role)}, on ${escapeHtml(formatSignedAt(soundbridge.signed_at))}.<br>` +
    `Signed for ${escapeHtml(partner.company_name)} by ${escapeHtml(partner.signer_name)}, ${escapeHtml(partner.signer_role)}, on ${escapeHtml(formatSignedAt(partner.signed_at))}.</p>` +
    `<p>A copy is attached as a PDF. Please keep it for your records.</p>` +
    `<p>SoundBridge Live Ltd</p>`;
  const attachment = {
    content: pdf.toString('base64'),
    filename: `SoundBridge-${request.partner_name.replace(/[^A-Za-z0-9]+/g, '-')}-agreement.pdf`,
    type: 'application/pdf',
  };

  const recipients = [request.partner_email, soundbridgeAgreementsEmail()];
  const results = await Promise.all(recipients.map((to) => sendEmail(to, subject, html, { attachments: [attachment] })));
  const emailed = results.every(Boolean);
  if (emailed) {
    await service.from('partner_signing_requests').update({ emailed_at: new Date().toISOString() }).eq('id', requestId);
  } else {
    console.error('[partner-signing] one or more emails failed', { requestId, sent: results.filter(Boolean).length });
  }
  return { pdfSaved: true, emailed, pdfPath, ...(emailed ? {} : { error: 'email_failed' }) };
}

/** Where the bell notification opens: the admin page, with this request opened. */
export const signedNotificationUrl = (requestId: string) => `/admin/partner-signing?request=${requestId}`;

/**
 * A bell notification for the admin who created the request, once the
 * partner has signed. No email needed. Sent once per request (dedupe key).
 * A failure is logged and never affects the signature.
 */
export async function notifyPartnerSigned(service: SupabaseClient, requestId: string): Promise<boolean> {
  const { data: req } = await service
    .from('partner_signing_requests')
    .select('id, agreement_title, partner_name, created_by')
    .eq('id', requestId)
    .maybeSingle();
  if (!req?.created_by) return false;

  const { data: partner } = await service
    .from('partner_signing_signatures')
    .select('signer_name, signer_role, company_name')
    .eq('request_id', requestId)
    .eq('party', 'partner')
    .maybeSingle();
  if (!partner) return false;

  const url = signedNotificationUrl(requestId);
  const data = { type: 'system', kind: 'partner_signed', request_id: requestId, url };
  const { error } = await service.from('notifications').upsert(
    {
      user_id: req.created_by,
      type: 'system',
      title: `${partner.company_name} signed the agreement`.slice(0, 255),
      body: `${partner.signer_name} (${partner.signer_role}) signed "${req.agreement_title}". Open Partner Signing to download the signed copy.`,
      related_id: requestId,
      related_type: 'agreement',
      action_url: url,
      data,
      metadata: data,
      read: false,
      dedupe_key: `partner-signing:${requestId}:signed`,
    },
    { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true },
  );
  if (error) {
    console.error('[partner-signing] bell notification failed (signature is recorded):', error.message);
    return false;
  }
  return true;
}
