/**
 * Every 15 minutes: look up the Stripe processing fee for recent payments
 * and store it in processing_fee_amount. See src/lib/processing-fees.ts.
 * Reads from Stripe only; never changes a payment, refund, transfer or payout.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { stripe } from '@/src/lib/stripe';
import { recordProcessingFees } from '@/src/lib/processing-fees';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!stripe) {
    return NextResponse.json({ error: 'Stripe is not configured' }, { status: 500 });
  }

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  try {
    const result = await recordProcessingFees(supabase, stripe);
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[cron/record-processing-fees]', error instanceof Error ? error.message : error);
    return NextResponse.json({ success: false, error: 'Fee lookup failed' }, { status: 500 });
  }
}
