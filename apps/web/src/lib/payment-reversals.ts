import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { refundContentSale } from '@/src/lib/content-sale';

/**
 * Refunds and disputes start in the app, in the Stripe dashboard, or at the payer's bank, so webhooks
 * are the only signal. Everything here throws on failure: the webhook then answers with an error and
 * the event is sent again. record_payment_reversal makes repeats harmless.
 */
type ReversalState = 'open' | 'final' | 'returned';

interface Reversal {
  id: string;
  paymentId: string;
  kind: 'refund' | 'dispute';
  state: ReversalState;
  amountMinor: number;
  grossMinor: number;
  currency: string;
  providerFeeMinor?: number;
  paidDirectly?: boolean;
  transferReversed?: boolean;
}

async function recordReversal(service: SupabaseClient, r: Reversal): Promise<void> {
  const { data, error } = await service.rpc('record_payment_reversal', {
    p_id: r.id,
    p_payment_id: r.paymentId,
    p_kind: r.kind,
    p_state: r.state,
    p_amount_minor: r.amountMinor,
    p_gross_minor: r.grossMinor,
    p_currency: r.currency.toUpperCase(),
    p_provider_fee_minor: r.providerFeeMinor ?? 0,
    p_paid_directly: r.paidDirectly ?? false,
    p_transfer_reversed: r.transferReversed ?? false,
  });
  if (error) throw new Error(`reversal ${r.id} not recorded: ${error.message}`);
  const attention = (data as { needs_attention?: string[] } | null)?.needs_attention ?? [];
  if (attention.length) console.warn('[reversals] needs a person:', r.id, attention.join(', '));
}

const idOf = (value: string | { id: string } | null | undefined) => (typeof value === 'string' ? value : value?.id);

const REFUND_STATE: Record<string, ReversalState> = {
  pending: 'open',
  requires_action: 'open',
  succeeded: 'final',
  failed: 'returned',
  canceled: 'returned',
};

/**
 * Reads every refund on the charge from Stripe instead of trusting one event, so a missed or
 * out-of-order event corrects itself on the next one, and any refund event type will do.
 */
export async function syncStripeRefunds(service: SupabaseClient, stripe: Stripe, chargeId: string): Promise<void> {
  const charge = await stripe.charges.retrieve(chargeId);
  const paymentId = idOf(charge.payment_intent);
  if (!paymentId) return;

  for await (const refund of stripe.refunds.list({ charge: chargeId, limit: 100 })) {
    const state = REFUND_STATE[refund.status ?? ''];
    if (!state || refund.amount <= 0) continue;
    await recordReversal(service, {
      id: refund.id,
      paymentId,
      kind: 'refund',
      state,
      amountMinor: refund.amount,
      grossMinor: charge.amount,
      currency: refund.currency,
      paidDirectly: Boolean(charge.transfer_data?.destination),
      transferReversed: Boolean(refund.transfer_reversal),
    });
  }
  await refundContentSale(service, charge);
}

const DISPUTE_STATE: Record<string, ReversalState> = {
  needs_response: 'open',
  under_review: 'open',
  appeal_needs_response: 'final',
  appeal_under_review: 'final',
  lost: 'final',
  won: 'returned',
};

/** warning_* are questions from the bank and 'prevented' never became a dispute: no money has moved. */
export async function handleStripeDispute(service: SupabaseClient, stripe: Stripe, dispute: Stripe.Dispute): Promise<void> {
  const state = DISPUTE_STATE[dispute.status];
  const chargeId = idOf(dispute.charge);
  if (!state || !chargeId) return;

  const charge = await stripe.charges.retrieve(chargeId);
  const paymentId = idOf(charge.payment_intent);
  if (!paymentId) return;
  await recordReversal(service, {
    id: dispute.id,
    paymentId,
    kind: 'dispute',
    state,
    amountMinor: dispute.amount,
    grossMinor: charge.amount,
    currency: dispute.currency,
    providerFeeMinor: (dispute.balance_transactions ?? []).reduce((sum, t) => sum + t.fee, 0),
    paidDirectly: Boolean(charge.transfer_data?.destination),
  });
  if (state === 'final' && dispute.amount >= charge.amount) {
    await refundContentSale(service, { ...charge, refunded: true });
  }
}
