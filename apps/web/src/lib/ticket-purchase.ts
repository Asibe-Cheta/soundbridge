import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PLATFORM_FEE_PERCENT } from '@/src/lib/platform-fees';
import { getPaymentIntentPaymentMethodType } from '@/src/lib/stripe-payment-intent-metadata';

export interface PurchasedTicket {
  id: string;
  event_id: string;
  user_id: string;
  ticket_code: string;
  amount_paid: number;
  currency: string;
  payment_intent_id: string;
  purchase_date: string;
  status: string;
  platform_fee_amount: number;
  organizer_amount: number;
}

/** Tickets bought through create-ticket-payment-intent. Bundles use other metadata and are not handled here. */
export function isTicketPaymentIntent(pi: Stripe.PaymentIntent): boolean {
  return pi.metadata?.charge_type === 'event_ticket' && Boolean(pi.metadata.eventId) && pi.metadata.is_bundle !== 'true';
}

/**
 * Saves the tickets for a payment, once, whoever asks first: the buyer's phone or Stripe's webhook.
 * Everything comes from the Stripe payment. In particular the number of tickets is never taken from
 * the caller, who could otherwise pay for one and ask for ten.
 *
 * Throws when a paid ticket could not be saved, so the webhook is sent again.
 */
export async function finalizeTicketPurchase(
  service: SupabaseClient,
  stripe: Stripe,
  payment: Stripe.PaymentIntent,
): Promise<{ created: boolean; tickets: PurchasedTicket[] }> {
  if (!isTicketPaymentIntent(payment) || payment.status !== 'succeeded') throw new Error(`${payment.id} is not a paid ticket purchase`);
  const meta = payment.metadata;
  const isGhs = meta.displayCurrency === 'GHS';

  const { data, error } = await service.rpc('finalize_ticket_purchase', {
    p_payment_id: payment.id,
    p_event_id: meta.eventId,
    p_buyer_id: meta.userId,
    p_quantity: Number(meta.quantity),
    // GHS tickets are charged in USD. The ticket shows its GHS price; the money records use the USD.
    p_ticket_total_minor: isGhs ? Math.round(Number(meta.displayTotalAmount) * 100) : payment.amount,
    p_ticket_currency: isGhs ? 'GHS' : payment.currency.toUpperCase(),
    p_charged_minor: payment.amount,
    p_charged_currency: payment.currency.toUpperCase(),
    p_fee_percent: PLATFORM_FEE_PERCENT,
    p_credit_wallet: !payment.transfer_data?.destination,
    p_tier_id: meta.tierId || null,
    p_used_discount: meta.usedDiscount === 'true',
    p_payment_method_type: await getPaymentIntentPaymentMethodType(stripe, payment),
  });
  if (error) throw new Error(`PAID TICKET NOT SAVED ${payment.id}: ${error.message}`);
  return data as { created: boolean; tickets: PurchasedTicket[] };
}

/** A refunded payment must not give out tickets when it is confirmed late. */
export async function isRefunded(stripe: Stripe, payment: Stripe.PaymentIntent): Promise<boolean> {
  const charge = payment.latest_charge;
  if (!charge) return false;
  return (typeof charge === 'string' ? await stripe.charges.retrieve(charge) : charge).refunded;
}
