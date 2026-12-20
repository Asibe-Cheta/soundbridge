import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PLATFORM_FEE_DECIMAL, PLATFORM_FEE_PERCENT } from '@/src/lib/platform-fees';
import { stripe } from '@/src/lib/stripe';
import { getPaymentIntentPaymentMethodType } from '@/src/lib/stripe-payment-intent-metadata';

/** create-payment-intent only ever charges this. */
const REQUEST_ROOM_CURRENCY = 'usd';

export function isRequestRoomTipPaymentIntent(pi: Stripe.PaymentIntent): boolean {
  return pi.metadata?.charge_type === 'request_room_tip';
}

/** retry: true means the same event can work later, so the webhook must not answer 200. */
export type FinalizeRequestRoomResult = { ok: boolean; reason?: string; retry?: boolean };

export interface RequestRoomPayment {
  /** Stripe PaymentIntent id or PayPal capture id: the one key every retry shares. */
  paymentId: string;
  sessionId: string;
  creatorId: string;
  songRequest: string;
  tipperName: string;
  grossMinor: number;
  platformFeeMinor: number;
  currency: string;
  paymentMethodType: string | null;
  /** Only set when the fan gave consent. */
  leadEmail: string | null;
}

/**
 * The only way a Request Room payment is credited, for Stripe and PayPal. One database
 * transaction writes the wallet credit, platform revenue, song request and session totals,
 * so it either all happens once or none of it does.
 */
export async function creditRequestRoomPayment(
  supabase: SupabaseClient,
  payment: RequestRoomPayment,
  source: string,
): Promise<FinalizeRequestRoomResult> {
  const { data, error } = await supabase.rpc('finalize_request_room_payment', {
    p_payment_id: payment.paymentId,
    p_session_id: payment.sessionId,
    p_creator_id: payment.creatorId,
    p_song_request: payment.songRequest,
    p_tipper_name: payment.tipperName,
    p_gross_minor: payment.grossMinor,
    p_platform_fee_minor: payment.platformFeeMinor,
    p_currency: payment.currency.toUpperCase(),
    p_platform_fee_percent: PLATFORM_FEE_PERCENT,
    p_payment_method_type: payment.paymentMethodType,
    p_lead_email: payment.leadEmail,
  });
  if (error) {
    await logFailure(supabase, payment.paymentId, source, error.message);
    return { ok: false, reason: 'finalize_transaction_failed', retry: true };
  }
  if ((data as { session_missing?: boolean } | null)?.session_missing) {
    console.warn('[request-room] credited, but the session no longer exists:', payment.paymentId);
  }
  return { ok: true };
}

/** A paid request that was not credited must be visible to a person, not only in the logs. */
async function logFailure(supabase: SupabaseClient, paymentId: string, source: string, message: string) {
  console.error('[request-room] payment not credited:', paymentId, message);
  try {
    const { error } = await supabase
      .from('tip_finalize_failures')
      .insert({ payment_intent_id: paymentId, source, error_message: message });
    if (error) console.error('[request-room] could not log the failure:', error.message);
  } catch (err) {
    console.error('[request-room] could not log the failure:', err);
  }
}

export async function finalizeRequestRoomFromSucceededPaymentIntent(
  paymentIntent: Stripe.PaymentIntent,
  supabase: SupabaseClient,
): Promise<FinalizeRequestRoomResult> {
  if (!isRequestRoomTipPaymentIntent(paymentIntent)) return { ok: true };

  const source = 'finalizeRequestRoomFromSucceededPaymentIntent';
  const reject = async (reason: string): Promise<FinalizeRequestRoomResult> => {
    await logFailure(supabase, paymentIntent.id, source, reason);
    return { ok: false, reason, retry: false };
  };

  try {
    // Only authorised, not yet paid: 'payment_intent.succeeded' follows once the money is taken.
    if (paymentIntent.status !== 'succeeded') {
      return { ok: false, reason: 'not_succeeded', retry: false };
    }

    const metadata = paymentIntent.metadata || {};
    const sessionId = String(metadata.session_id || '').trim();
    const creatorId = String(metadata.creator_id || '').trim();
    const songRequest = String(metadata.song_request || '').trim();
    if (!sessionId || !creatorId || !songRequest) return await reject('missing_metadata');

    const grossMinor = paymentIntent.amount_received;
    if (!Number.isInteger(grossMinor) || grossMinor <= 0 || grossMinor !== paymentIntent.amount) {
      return await reject('invalid_amount');
    }
    if (paymentIntent.currency !== REQUEST_ROOM_CURRENCY) return await reject('unexpected_currency');

    const leadEmail = String(metadata.lead_email || '').trim().toLowerCase();
    const consented = String(metadata.gdpr_consent || '').toLowerCase() === 'true';

    return await creditRequestRoomPayment(
      supabase,
      {
        paymentId: paymentIntent.id,
        sessionId,
        creatorId,
        songRequest,
        tipperName: String(metadata.tipper_name || '').trim() || 'Anonymous',
        grossMinor,
        // Worked out from the major amount like tips: from cents it can differ by one cent.
        platformFeeMinor: Math.round((grossMinor / 100) * PLATFORM_FEE_DECIMAL * 100),
        currency: paymentIntent.currency,
        paymentMethodType: stripe ? await getPaymentIntentPaymentMethodType(stripe, paymentIntent) : null,
        leadEmail: consented && leadEmail ? leadEmail : null,
      },
      source,
    );
  } catch (error) {
    console.error('[request-room webhook] unexpected error:', error);
    return { ok: false, reason: 'exception', retry: true };
  }
}
