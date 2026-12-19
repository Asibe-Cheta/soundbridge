import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { contentSaleFromPaymentIntent, recordContentSale } from '@/src/lib/content-sale';
import { stripe } from '@/src/lib/stripe';
import { getPaymentIntentPaymentMethodType } from '@/src/lib/stripe-payment-intent-metadata';

/**
 * PaymentIntents from POST /api/payments/create-intent set charge_type to audio_sale or album_sale.
 * If Stripe Dashboard only sends events to /api/stripe/webhook (not /api/payments/webhook),
 * those purchases must still be recorded — use this helper from the main webhook too.
 */
export function isContentSalePaymentIntent(pi: Stripe.PaymentIntent): boolean {
  const m = pi.metadata || {};
  return (
    (m.charge_type === 'audio_sale' || m.charge_type === 'album_sale') &&
    typeof m.content_id === 'string' &&
    typeof m.buyer_id === 'string' &&
    typeof m.creator_id === 'string'
  );
}

/**
 * Idempotent on paymentIntent.id (transaction_id). Used by /api/payments/webhook and /api/stripe/webhook.
 * Throws when the sale could not be saved.
 */
export async function recordContentSaleFromPaymentIntent(
  paymentIntent: Stripe.PaymentIntent,
  supabase: SupabaseClient
): Promise<void> {
  const metadata = paymentIntent.metadata || {};

  if (metadata.gig_source === 'urgent') {
    const { runUrgentGigMatching } = await import('@/src/lib/urgent-gig-matching');
    const result = await runUrgentGigMatching(supabase, paymentIntent.id);
    if (result) console.log('Urgent gig matching done:', result.gigId, 'matched:', result.matchedCount);
    return;
  }

  if (metadata.charge_type === 'tip') {
    return;
  }

  const sale = contentSaleFromPaymentIntent(paymentIntent);
  if (!sale) {
    return;
  }

  const paymentMethodType = stripe ? await getPaymentIntentPaymentMethodType(stripe, paymentIntent) : null;
  const result = await recordContentSale(supabase, sale, paymentMethodType);
  console.log('[content sale webhook]', result.outcome, paymentIntent.id);
  if (result.outcome === 'failed') {
    throw new Error(`Content sale not recorded: ${paymentIntent.id}`);
  }
}
