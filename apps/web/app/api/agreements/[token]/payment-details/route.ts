import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/src/lib/supabase';
import { encryptSecret } from '@/src/lib/encryption';
import { extractClientIp } from '@/src/lib/digital-card-auth';
import { hashAgreementIp, checkAgreementRateLimit } from '@/src/lib/agreements/agreement-rate-limit';
import { hashAgreementToken } from '@/src/lib/agreements/agreement-token';
import { savePaymentDetails, validatePaymentDetailsPayload } from '@/src/lib/agreements/agreement-payment-details';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/agreements/[token]/payment-details
 *
 * Resubmit-only: for a signer whose payment-details save failed during
 * POST /api/agreements/[token]/sign (e.g. a missing encryption key or a
 * transient DB error) and who is shown a "payment details didn't save"
 * state on the same link. Only works once the agreement is actually
 * 'signed' -- this never signs anything itself, it only retries the
 * payment-details half of that request. Upserts (see savePaymentDetails),
 * so calling it again is always safe.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params;
    if (!token || token.length < 20) {
      return NextResponse.json({ error: 'invalid' }, { status: 404 });
    }

    const service = createServiceClient();
    const ipHash = hashAgreementIp(extractClientIp(request));
    const rateLimit = await checkAgreementRateLimit(service, ipHash, { max: 10, windowMs: 15 * 60 * 1000 });
    if (!rateLimit.allowed) {
      return NextResponse.json({ error: 'Too many requests, please slow down.' }, { status: 429 });
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }

    const paymentValidation = validatePaymentDetailsPayload(body);
    if (!paymentValidation.ok) {
      return NextResponse.json({ error: paymentValidation.error }, { status: 400 });
    }

    const tokenHash = hashAgreementToken(token);
    const { data: agreement } = await service
      .from('agreements')
      .select('id, status')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (!agreement) {
      return NextResponse.json({ error: 'invalid' }, { status: 404 });
    }
    if (agreement.status !== 'signed') {
      // Nothing to resubmit onto -- this route never signs anything itself.
      return NextResponse.json({ error: 'not_signed' }, { status: 409 });
    }

    const saveResult = await savePaymentDetails(service, agreement.id, paymentValidation.data, encryptSecret);
    if (!saveResult.saved) {
      console.error('[agreements/payment-details] resubmit save failed:', saveResult.errorForLog);
      return NextResponse.json({ error: 'Could not save your payment details. Please try again.' }, { status: 500 });
    }

    return NextResponse.json({ success: true, accountLast4: saveResult.accountLast4 });
  } catch (error) {
    console.error('[agreements/payment-details]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
