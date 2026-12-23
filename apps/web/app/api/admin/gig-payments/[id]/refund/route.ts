/**
 * POST /api/admin/gig-payments/:id/refund — Refund requester, mark refunded, debit creator wallet if already credited (WEB_TEAM_GIG_PAYMENT_ADMIN_MONITORING.md)
 */

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/src/lib/admin-auth';
import { stripe } from '@/src/lib/stripe';
import { syncStripeRefunds } from '@/src/lib/payment-reversals';
import { sendExpoPush } from '@/src/lib/push-notifications';
import { requireRecentAdminCode } from '@/src/lib/admin-mfa';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status, headers: CORS });
  }
  const recentCode = await requireRecentAdminCode(admin, 'gig_refund');
  if (recentCode.ok === false) {
    return NextResponse.json({ error: recentCode.error, action: recentCode.action }, { status: recentCode.status, headers: CORS });
  }
  const { id: projectId } = await params;
  const service = admin.serviceClient;

  const { data: project, error: projErr } = await service
    .from('opportunity_projects')
    .select('id, opportunity_id, creator_user_id, title, creator_payout_amount, agreed_amount, currency, stripe_payment_intent_id')
    .eq('id', projectId)
    .single();

  if (projErr || !project) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404, headers: CORS });
  }

  const piId = project.stripe_payment_intent_id;
  let refundedCharge: string | undefined;
  if (piId && stripe) {
    try {
      const refund = await stripe.refunds.create({ payment_intent: piId, reason: 'requested_by_customer' });
      refundedCharge = typeof refund.charge === 'string' ? refund.charge : refund.charge?.id;
    } catch (e) {
      console.error('refund Stripe:', e);
      return NextResponse.json({ error: 'Stripe refund failed' }, { status: 500, headers: CORS });
    }
    // Takes the money back from the creator once. If this fails, the Stripe webhook does it.
    if (refundedCharge) {
      await syncStripeRefunds(service, stripe, refundedCharge).catch((e) => console.error('refund ledger:', e));
    }
  }

  await service.from('opportunity_posts').update({ payment_status: 'refunded', updated_at: new Date().toISOString() }).eq('id', project.opportunity_id);
  await service.from('opportunity_projects').update({ updated_at: new Date().toISOString() }).eq('id', projectId);

  const currency = (project.currency || 'GBP').toString().toUpperCase().slice(0, 3);

  const { data: gig } = await service.from('opportunity_posts').select('user_id').eq('id', project.opportunity_id).single();
  const requesterUserId = gig?.user_id;
  if (requesterUserId) {
    const refundAmount = Number(project.agreed_amount ?? project.creator_payout_amount);
    const symbol = currency === 'GBP' ? '£' : currency === 'NGN' ? '₦' : currency === 'EUR' ? '€' : '$';
    sendExpoPush(service, requesterUserId, {
      title: 'Refund Processed',
      body: `${symbol}${refundAmount.toFixed(2)} has been refunded to your wallet`,
      data: { type: 'gig_refund', gigId: project.opportunity_id, amount: Math.round(refundAmount * 100) },
      channelId: 'tips',
    }).catch((e) => console.error('Gig refund push:', e));
  }

  return NextResponse.json({ success: true, message: 'Refund processed' }, { headers: CORS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
