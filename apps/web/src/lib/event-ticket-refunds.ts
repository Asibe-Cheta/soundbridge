import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';

/** The only reasons the events table accepts. */
export const CANCELLATION_REASONS = {
  force_majeure: 'Circumstances outside the organiser\'s control',
  organizer_emergency: 'An emergency affecting the organiser',
  venue_issues: 'A problem with the venue',
  low_attendance: 'Not enough tickets sold',
  artist_cancellation: 'The artist cancelled',
} as const;

export interface PaymentRefund {
  paymentId: string;
  userId: string;
  ticketCodes: string[];
  ok: boolean;
  error?: string;
  /** What Stripe says the buyer gets back, in the smallest unit of the currency they were charged in. */
  amountMinor: number;
  currency: string;
}

/**
 * Gives every buyer of a cancelled event all their money back.
 *
 * No amount is ever worked out here. Leaving it out of the Stripe call refunds exactly what is left
 * of the payment, in the currency charged, so the ticket's own price (which may be shown in GHS but
 * charged in USD) cannot cause a wrong refund, and a second run cannot refund twice.
 *
 * A payment that fails keeps its tickets open, so running this again retries only those.
 */
export async function refundEventTickets(service: SupabaseClient, stripe: Stripe, eventId: string): Promise<PaymentRefund[]> {
  const { data, error } = await service
    .from('purchased_event_tickets')
    .select('payment_intent_id, ticket_code, user_id')
    .eq('event_id', eventId)
    .in('status', ['active', 'used']);
  if (error) throw new Error(`tickets not loaded: ${error.message}`);

  const payments = new Map<string, { userId: string; ticketCodes: string[] }>();
  for (const ticket of data ?? []) {
    const payment = payments.get(ticket.payment_intent_id) ?? { userId: ticket.user_id, ticketCodes: [] };
    payment.ticketCodes.push(ticket.ticket_code);
    payments.set(ticket.payment_intent_id, payment);
  }

  const results: PaymentRefund[] = [];
  // One at a time: a large event must not hit Stripe's rate limit.
  for (const [paymentId, payment] of payments) {
    const result: PaymentRefund = { paymentId, ...payment, ok: false, amountMinor: 0, currency: '' };
    try {
      Object.assign(result, await refundWholePayment(stripe, paymentId, eventId));
      const { error: updateError } = await service
        .from('purchased_event_tickets')
        .update({ status: result.amountMinor > 0 ? 'refunded' : 'cancelled' })
        .eq('payment_intent_id', paymentId);
      if (updateError) throw new Error(`refunded, but the ticket was not updated: ${updateError.message}`);
      result.ok = true;
    } catch (e) {
      result.error = (e as Error).message;
      console.error('[event-cancel]', eventId, paymentId, result.error);
    }
    results.push(result);
  }
  return results;
}

async function refundWholePayment(stripe: Stripe, paymentId: string, eventId: string) {
  const payment = await stripe.paymentIntents.retrieve(paymentId, { expand: ['latest_charge'] });
  const charge = payment.latest_charge as Stripe.Charge | null;
  if (payment.status !== 'succeeded' || !charge) return { amountMinor: 0, currency: payment.currency };
  if (charge.refunded) return { amountMinor: charge.amount_refunded, currency: charge.currency };

  const refund = await stripe.refunds.create({
    payment_intent: paymentId,
    reason: 'requested_by_customer',
    metadata: { event_id: eventId, source: 'event_cancelled' },
    // Paid straight to the organiser: take their share back from them and return our fee, so
    // SoundBridge does not pay for the refund.
    ...(charge.transfer_data?.destination ? { reverse_transfer: true, refund_application_fee: true } : {}),
  });
  if (refund.status === 'failed' || refund.status === 'canceled') throw new Error(`refund ${refund.id} ${refund.status}`);
  return { amountMinor: charge.amount_refunded + refund.amount, currency: refund.currency };
}

export function formatRefund(amountMinor: number, currency: string): string {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(amountMinor / 100);
}
