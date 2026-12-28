import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { finaliseSignedRequest, SIGNING_BUCKET } from '@/src/lib/partner-signing/server';

export const runtime = 'nodejs';
export const maxDuration = 60;

const LINK_SECONDS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** GET /api/admin/partner-signing/[id]: full detail, with short-lived links to the signatures and the PDF. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const { data: req } = await admin.serviceClient
    .from('partner_signing_requests')
    .select('id, agreement_key, agreement_version, agreement_title, agreement_text, text_hash, partner_name, partner_email, status, expires_at, created_at, viewed_at, signed_at, revoked_at, pdf_path, emailed_at')
    .eq('id', id)
    .maybeSingle();
  if (!req) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const { data: sigs } = await admin.serviceClient
    .from('partner_signing_signatures')
    .select('party, agreement_version, text_hash, signer_name, signer_role, company_name, signature_path, signed_at, ip_address, user_agent')
    .eq('request_id', id);

  const bucket = admin.serviceClient.storage.from(SIGNING_BUCKET);
  const signatures = await Promise.all(
    (sigs ?? []).map(async (s) => {
      const { data } = await bucket.createSignedUrl(s.signature_path, LINK_SECONDS);
      return { ...s, signatureUrl: data?.signedUrl ?? null };
    }),
  );
  let pdfUrl: string | null = null;
  if (req.pdf_path) {
    const { data } = await bucket.createSignedUrl(req.pdf_path, LINK_SECONDS, { download: true });
    pdfUrl = data?.signedUrl ?? null;
  }

  return NextResponse.json({ request: req, signatures, pdfUrl });
}

/**
 * PATCH /api/admin/partner-signing/[id]
 *   { action: 'revoke' }  kills an unsigned link.
 *   { action: 'resend' }  for a signed one: makes the PDF again and emails both parties.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin(request);
  if (isAdminAccessDenied(admin)) return NextResponse.json({ error: admin.error }, { status: admin.status });
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const { data: existing } = await admin.serviceClient
    .from('partner_signing_requests')
    .select('id, status')
    .eq('id', id)
    .maybeSingle();
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  if (body?.action === 'revoke') {
    if (existing.status === 'signed') return NextResponse.json({ error: 'A signed agreement cannot be revoked.' }, { status: 409 });
    if (existing.status === 'revoked') return NextResponse.json({ ok: true });
    const { error } = await admin.serviceClient
      .from('partner_signing_requests')
      .update({ status: 'revoked', revoked_by: admin.userId, revoked_at: new Date().toISOString() })
      .eq('id', id)
      .in('status', ['sent', 'viewed']);
    if (error) return NextResponse.json({ error: 'Could not revoke.' }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  if (body?.action === 'resend') {
    if (existing.status !== 'signed') return NextResponse.json({ error: 'Only a signed agreement can be sent.' }, { status: 409 });
    const result = await finaliseSignedRequest(admin.serviceClient, id);
    return NextResponse.json(result, { status: result.pdfSaved && result.emailed ? 200 : 502 });
  }

  return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
}
