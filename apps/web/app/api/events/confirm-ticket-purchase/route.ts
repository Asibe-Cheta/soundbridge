import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';
import { stripe } from '@/src/lib/stripe';
import { finalizeTicketPurchase, isRefunded, isTicketPaymentIntent } from '@/src/lib/ticket-purchase';
import { followUpTicketPurchase } from '@/src/lib/ticket-purchase-followup';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
};
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: corsHeaders });

/**
 * POST /api/events/confirm-ticket-purchase  { paymentIntentId, eventId }
 * Called by the buyer's phone right after paying. Stripe's webhook does the same job if this never
 * arrives. Any quantity or amount in the body is ignored: the payment decides.
 */
export async function POST(request: NextRequest) {
  try {
    const { user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) return fail('Unauthorized', 401);

    const { paymentIntentId, eventId } = (await request.json().catch(() => ({}))) ?? {};
    if (typeof paymentIntentId !== 'string' || !paymentIntentId || !eventId) {
      return fail('Missing required fields: paymentIntentId, eventId', 400);
    }
    if (!stripe) return fail('Payment system not configured', 500);

    const payment = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] });
    if (!isTicketPaymentIntent(payment)) return fail('Not a ticket payment', 400);
    if (payment.metadata.userId !== user.id) return fail('Payment intent does not belong to authenticated user', 403);
    if (payment.metadata.eventId !== eventId) return fail('Payment intent does not match event', 400);
    if (payment.status !== 'succeeded') return fail(`Payment not confirmed. Status: ${payment.status}`, 400);
    if (await isRefunded(stripe, payment)) return fail('This payment was refunded', 400);

    const service = createServiceClient();
    const { created, tickets } = await finalizeTicketPurchase(service, stripe, payment);
    if (created) await followUpTicketPurchase(service, tickets, payment.amount / 100);

    const total = (field: 'amount_paid' | 'platform_fee_amount' | 'organizer_amount') =>
      Math.round(tickets.reduce((sum, t) => sum + Number(t[field]), 0) * 100) / 100;
    const [ticket] = tickets;
    return NextResponse.json(
      {
        id: ticket.id,
        event_id: ticket.event_id,
        user_id: ticket.user_id,
        ticket_code: ticket.ticket_code,
        quantity: tickets.length,
        amount_paid: total('amount_paid'),
        currency: ticket.currency.toLowerCase(),
        payment_intent_id: ticket.payment_intent_id,
        purchase_date: ticket.purchase_date,
        status: ticket.status,
        platform_fee_amount: total('platform_fee_amount'),
        organizer_amount: total('organizer_amount'),
        all_ticket_codes: tickets.map((t) => t.ticket_code),
      },
      { headers: corsHeaders },
    );
  } catch (error) {
    console.error('[confirm-ticket-purchase]', error);
    return fail('Failed to confirm ticket purchase', 500);
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: corsHeaders });
}
