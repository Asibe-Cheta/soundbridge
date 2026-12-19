import type Stripe from 'stripe';
import type { User, SupabaseClient } from '@supabase/supabase-js';
import {
  contentSaleFromPaymentIntent,
  findPurchaseByTransaction,
  recordContentSale,
  type RecordSaleResult,
} from '@/src/lib/content-sale';

export type FinalizeResult =
  | { ok: true; purchase: Record<string, unknown>; alreadyCompleted?: boolean }
  | { ok: false; status: number; message: string };

const REFUNDED: FinalizeResult = { ok: false, status: 400, message: 'This payment was refunded.' };

/**
 * Persist purchase / wallet / metrics / emails after a succeeded PaymentIntent
 * (e.g. Stripe Elements + create-intent). Idempotent on transaction_id.
 *
 * `service` writes the purchase record: a completed content_purchases row grants ownership,
 * so signed-in users must not be able to insert one themselves.
 */
export async function finalizeContentPurchaseFromPaymentIntent(
  supabase: SupabaseClient,
  user: User,
  paymentIntent: Stripe.PaymentIntent,
  service: SupabaseClient
): Promise<FinalizeResult> {
  const md = paymentIntent.metadata || {};
  const buyerId = md.buyer_id;
  const contentId = md.content_id;
  const contentType = md.content_type;

  if (!buyerId || !contentId || !contentType) {
    return { ok: false, status: 400, message: 'Invalid payment metadata' };
  }

  if (buyerId !== user.id) {
    return { ok: false, status: 403, message: 'This payment belongs to another account' };
  }

  if (contentType !== 'track' && contentType !== 'album') {
    return { ok: false, status: 400, message: 'Unsupported content type' };
  }

  const charge = paymentIntent.latest_charge;
  if (charge && typeof charge === 'object' && charge.refunded) {
    return REFUNDED;
  }

  // Stripe's webhook often records the sale first. That is a success for the buyer.
  const existing = await findPurchaseByTransaction(service, paymentIntent.id);
  if (existing) {
    return existing.status === 'refunded'
      ? REFUNDED
      : { ok: true, alreadyCompleted: true, purchase: existing as unknown as Record<string, unknown> };
  }

  let content: { creator_id: string; price: number; currency: string } | null = null;

  if (contentType === 'track') {
    const { data: track, error } = await supabase
      .from('audio_tracks')
      .select('id, creator_id, is_paid, price, currency')
      .eq('id', contentId)
      .single();
    if (error || !track || !track.is_paid) {
      return { ok: false, status: 400, message: 'Content not available for purchase' };
    }
    content = {
      creator_id: track.creator_id,
      price: Number(track.price),
      currency: track.currency || 'USD',
    };
  } else {
    const { data: album, error } = await supabase
      .from('albums')
      .select('id, creator_id, is_paid, price, currency')
      .eq('id', contentId)
      .single();
    if (error || !album || !album.is_paid) {
      return { ok: false, status: 400, message: 'Content not available for purchase' };
    }
    content = {
      creator_id: album.creator_id,
      price: Number(album.price),
      currency: album.currency || 'USD',
    };
  }

  if (content.creator_id === user.id) {
    return { ok: false, status: 400, message: 'You cannot purchase your own content' };
  }

  const price = content.price;
  const currency = content.currency;
  const amountCents = Math.round(price * 100);
  if (paymentIntent.amount !== amountCents) {
    return { ok: false, status: 400, message: 'Payment amount does not match listing price' };
  }
  if (paymentIntent.currency.toUpperCase() !== currency.toUpperCase()) {
    return { ok: false, status: 400, message: 'Currency mismatch' };
  }

  const sale = contentSaleFromPaymentIntent(paymentIntent);
  if (!sale || sale.creatorId !== content.creator_id) {
    return { ok: false, status: 400, message: 'Invalid payment metadata' };
  }

  return finalizeResultFor(await recordContentSale(service, sale));
}

export function finalizeResultFor(result: RecordSaleResult): FinalizeResult {
  switch (result.outcome) {
    case 'recorded':
      return { ok: true, purchase: result.purchase as unknown as Record<string, unknown> };
    case 'already_recorded':
      return { ok: true, alreadyCompleted: true, purchase: result.purchase as unknown as Record<string, unknown> };
    case 'refunded':
      return REFUNDED;
    case 'owned_by_other_payment':
      return {
        ok: false,
        status: 409,
        message: 'You already owned this, so you have been charged twice. Please contact support for a refund.',
      };
    default:
      return { ok: false, status: 500, message: 'Could not record purchase. Contact support if you were charged.' };
  }
}
