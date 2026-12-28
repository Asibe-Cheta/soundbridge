import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/src/lib/supabase';
import { extractClientIp } from '@/src/lib/digital-card-auth';
import { hashAgreementIp, checkAgreementRateLimit } from '@/src/lib/agreements/agreement-rate-limit';
import { hashAgreementToken } from '@/src/lib/agreements/agreement-token';
import { requestState, signerFieldsProblem } from '@/src/lib/partner-signing/rules';
import { checkSignature, strokesToSvg } from '@/src/lib/partner-signing/signature';
import {
  findRequestByToken,
  finaliseSignedRequest,
  notifyPartnerSigned,
  SIGNING_BUCKET,
  signingFolder,
} from '@/src/lib/partner-signing/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** How long the partner's download link for their signed copy works. */
const DOWNLOAD_SECONDS = 60 * 60;

/** One answer for every link that cannot be used, so the reply never says why. */
const INVALID = () => NextResponse.json({ error: 'invalid' }, { status: 404 });
const SLOW_DOWN = () => NextResponse.json({ error: 'Too many requests. Please wait a few minutes and try again.' }, { status: 429 });

/** GET /api/sign/[token]: the agreement to sign, and SoundBridge's signature details. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    const service = createServiceClient();
    const limit = await checkAgreementRateLimit(service, hashAgreementIp(extractClientIp(request)));
    if (!limit.allowed) return SLOW_DOWN();

    const row = await findRequestByToken(service, token);
    if (!row || requestState(row) !== 'ok') return INVALID();

    if (row.status === 'sent') {
      await service
        .from('partner_signing_requests')
        .update({ status: 'viewed', viewed_at: new Date().toISOString() })
        .eq('id', row.id)
        .eq('status', 'sent');
    }

    const { data: sb } = await service
      .from('partner_signing_signatures')
      .select('signer_name, signer_role, company_name, signed_at')
      .eq('request_id', row.id)
      .eq('party', 'soundbridge')
      .maybeSingle();
    if (!sb) return INVALID();

    return NextResponse.json({
      title: row.agreement_title,
      version: row.agreement_version,
      partnerName: row.partner_name,
      text: row.agreement_text,
      textHash: row.text_hash,
      soundbridge: { fullName: sb.signer_name, role: sb.signer_role, companyName: sb.company_name, signedAt: sb.signed_at },
    });
  } catch (error) {
    console.error('[sign/[token]] GET', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}

/** POST /api/sign/[token]: the partner signs. Works once; after that the link is dead. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    const service = createServiceClient();
    const ipAddress = extractClientIp(request);
    const limit = await checkAgreementRateLimit(service, hashAgreementIp(ipAddress), { max: 10 });
    if (!limit.allowed) return SLOW_DOWN();

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });

    const fields = {
      fullName: typeof body.fullName === 'string' ? body.fullName.trim() : '',
      role: typeof body.role === 'string' ? body.role.trim() : '',
      companyName: typeof body.companyName === 'string' ? body.companyName.trim() : '',
      agreed: body.agreed === true,
    };
    const problem = signerFieldsProblem(fields);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    const signature = checkSignature(body.signature);
    if (signature.ok === false) return NextResponse.json({ error: signature.error }, { status: 400 });

    const textHash = typeof body.textHash === 'string' ? body.textHash : '';
    if (!/^[0-9a-f]{64}$/.test(textHash)) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });

    const row = await findRequestByToken(service, token);
    if (!row || requestState(row) !== 'ok') return INVALID();

    const signaturePath = `${signingFolder(row.id)}/partner-signature.svg`;
    const { error: uploadErr } = await service.storage
      .from(SIGNING_BUCKET)
      .upload(signaturePath, Buffer.from(strokesToSvg(signature.strokes), 'utf8'), { contentType: 'image/svg+xml', upsert: true });
    if (uploadErr) {
      console.error('[sign/[token]] signature upload failed:', uploadErr.message);
      return NextResponse.json({ error: 'Could not save your signature. Please try again.' }, { status: 500 });
    }

    // The database checks the link again under a row lock and records the
    // signature, so two submits at once can never both succeed.
    const { error: rpcError } = await service.rpc('sign_partner_signing_request', {
      p_token_hash: hashAgreementToken(token),
      p_text_hash: textHash,
      p_signer_name: fields.fullName,
      p_signer_role: fields.role,
      p_company_name: fields.companyName,
      p_signature_path: signaturePath,
      p_signature_strokes: signature.strokes,
      p_ip_address: ipAddress,
      p_user_agent: request.headers.get('user-agent')?.slice(0, 500) || null,
    });
    if (rpcError) {
      const message = rpcError.message || '';
      if (message.includes('text_mismatch')) {
        return NextResponse.json({ error: 'The agreement text has changed. Please reload the page and read it again.' }, { status: 409 });
      }
      if (/not_found|revoked|already_signed|expired|not_ready/.test(message)) return INVALID();
      console.error('[sign/[token]] sign failed:', message);
      return NextResponse.json({ error: 'Could not complete signing. Please try again.' }, { status: 500 });
    }

    // Signed. Making the PDF and emailing it must not undo that; the admin
    // page shows whether it worked and can run it again.
    const finished = await finaliseSignedRequest(service, row.id);
    if (!finished.pdfSaved || !finished.emailed) {
      console.error('[sign/[token]] signed, but the copy was not fully sent:', { requestId: row.id, ...finished });
    }

    await notifyPartnerSigned(service, row.id);

    let downloadUrl: string | null = null;
    if (finished.pdfPath) {
      const { data } = await service.storage
        .from(SIGNING_BUCKET)
        .createSignedUrl(finished.pdfPath, DOWNLOAD_SECONDS, { download: 'SoundBridge-signed-agreement.pdf' });
      downloadUrl = data?.signedUrl ?? null;
    }

    return NextResponse.json({ success: true, emailed: finished.emailed, downloadUrl });
  } catch (error) {
    console.error('[sign/[token]] POST', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
