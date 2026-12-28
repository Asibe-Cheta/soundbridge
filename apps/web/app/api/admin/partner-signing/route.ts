import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { extractClientIp } from '@/src/lib/digital-card-auth';
import { generateAgreementToken, hashAgreementToken } from '@/src/lib/agreements/agreement-token';
import { signingLinkOrigin } from '@/src/lib/partner-signing/signing-link';
import { PARTNER_AGREEMENTS, findPartnerAgreement } from '@/src/content/agreements';
import { LINK_LIFETIME_DAYS, MAX_FIELD_LENGTH, SOUNDBRIDGE_SIGNER } from '@/src/lib/partner-signing/rules';
import { checkSignature, strokesToSvg } from '@/src/lib/partner-signing/signature';
import { agreementSnapshot, SIGNING_BUCKET, signingFolder } from '@/src/lib/partner-signing/server';

export const runtime = 'nodejs';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** GET /api/admin/partner-signing: all requests, newest first, plus the agreements that can be sent. */
export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });

  const { data, error } = await admin.serviceClient
    .from('partner_signing_requests')
    .select('id, agreement_version, partner_name, partner_email, status, created_at, viewed_at, signed_at, revoked_at, expires_at, pdf_path, emailed_at')
    .order('created_at', { ascending: false });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    requests: data ?? [],
    agreements: PARTNER_AGREEMENTS.map((a) => ({
      version: a.version,
      title: a.title,
      partnerName: a.partnerName,
      draft: a.draft,
      text: agreementSnapshot(a).text,
    })),
    soundbridgeSigner: SOUNDBRIDGE_SIGNER,
  });
}

/**
 * POST /api/admin/partner-signing: SoundBridge signs and a signing link is
 * made. The link is returned once only; just its hash is stored.
 */
export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });

  const agreement = typeof body.agreementVersion === 'string' ? findPartnerAgreement(body.agreementVersion) : null;
  if (!agreement) return NextResponse.json({ error: 'Choose an agreement.' }, { status: 400 });
  if (agreement.draft) {
    return NextResponse.json({ error: 'This agreement is still marked as a draft. Add the final text first.' }, { status: 400 });
  }

  const partnerName = typeof body.partnerName === 'string' ? body.partnerName.trim() : '';
  const partnerEmail = typeof body.partnerEmail === 'string' ? body.partnerEmail.trim() : '';
  if (!partnerName || partnerName.length > MAX_FIELD_LENGTH) return NextResponse.json({ error: 'Enter the partner name.' }, { status: 400 });
  if (!EMAIL.test(partnerEmail) || partnerEmail.length > 320) {
    return NextResponse.json({ error: 'Enter a valid email for the partner. The signed copy is sent there.' }, { status: 400 });
  }
  if (body.agreed !== true) {
    return NextResponse.json({ error: 'Tick the box to confirm you have read and agree, for SoundBridge.' }, { status: 400 });
  }

  const signature = checkSignature(body.signature);
  if (signature.ok === false) return NextResponse.json({ error: signature.error }, { status: 400 });

  const id = crypto.randomUUID();
  const signaturePath = `${signingFolder(id)}/soundbridge-signature.svg`;
  const { error: uploadErr } = await admin.serviceClient.storage
    .from(SIGNING_BUCKET)
    .upload(signaturePath, Buffer.from(strokesToSvg(signature.strokes), 'utf8'), { contentType: 'image/svg+xml', upsert: true });
  if (uploadErr) {
    console.error('[admin/partner-signing] signature upload failed:', uploadErr.message);
    return NextResponse.json({ error: 'Could not save the signature.' }, { status: 500 });
  }

  const rawToken = generateAgreementToken();
  const { text, textHash } = agreementSnapshot(agreement);
  const { error } = await admin.serviceClient.rpc('create_partner_signing_request', {
    p_id: id,
    p_agreement_key: agreement.key,
    p_agreement_version: agreement.version,
    p_agreement_title: agreement.title,
    p_agreement_text: text,
    p_text_hash: textHash,
    p_partner_name: partnerName,
    p_partner_email: partnerEmail,
    p_token_hash: hashAgreementToken(rawToken),
    p_expires_at: new Date(Date.now() + LINK_LIFETIME_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    p_created_by: admin.userId,
    p_signer_name: SOUNDBRIDGE_SIGNER.fullName,
    p_signer_role: SOUNDBRIDGE_SIGNER.role,
    p_company_name: SOUNDBRIDGE_SIGNER.companyName,
    p_signature_path: signaturePath,
    p_signature_strokes: signature.strokes,
    p_ip_address: extractClientIp(request),
    p_user_agent: request.headers.get('user-agent')?.slice(0, 500) || null,
  });
  if (error) {
    console.error('[admin/partner-signing] create failed:', error.message);
    return NextResponse.json({ error: 'Could not create the signing request.' }, { status: 500 });
  }

  return NextResponse.json({ id, signingUrl: `${signingLinkOrigin(request)}/sign/${rawToken}` });
}
