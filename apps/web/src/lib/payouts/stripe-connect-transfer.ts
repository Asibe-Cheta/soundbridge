import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import { computePayoutNotReadyReason } from '@/src/lib/payouts/payout-readiness';
import { resolveStripeTransferAmount } from '@/src/lib/payouts/stripe-connect-payout-amount';
import { completePayoutRequestBalanceDeduction } from '@/src/lib/payouts/complete-payout-request-balance';

/** Narrow interface so tests can pass a fake without a real Stripe instance. */
export type StripeTransfersClient = {
  transfers: Pick<Stripe['transfers'], 'create'>;
};

export type StripeConnectBankForPayout = {
  currency?: string | null;
  is_verified?: boolean | null;
  stripe_account_id?: string | null;
  stripe_requirements_due?: string[] | null;
};

/** Stable per-request key: Stripe dedupes retries of the same key for ~24h, and the key never changes across retries since it's derived only from the payout_request id. */
export function stripeTransferIdempotencyKey(payoutRequestId: string): string {
  return `payout_transfer_${payoutRequestId}`;
}

/** Reference used on the debit wallet_transactions row (shared with the Fincra path -- see complete_payout_request_balance_deduction). */
function payoutDebitReference(payoutRequestId: string): string {
  return `payout_request:${payoutRequestId}`;
}

/** Reference used on the reversal (credit-back) row -- distinct from payoutDebitReference so both can coexist, and checked before crediting so a retry/duplicate webhook never reverses twice. */
function stripeFailedRefundReference(payoutRequestId: string): string {
  return `stripe_failed_refund:${payoutRequestId}`;
}

export type ReverseStripePayoutResult =
  | { reversed: true }
  | { reversed: false; notDebited: true }
  | { reversed: false; alreadyReversed: true }
  | { reversed: false; error: string };

/**
 * Credits back a Stripe-rail payout's wallet debit, exactly once. Mirrors the
 * inline refund logic already used for failed Fincra payouts in
 * app/api/webhooks/fincra/route.ts (same reference-based idempotency,
 * same add_wallet_transaction RPC), extracted so both the synchronous
 * approve-and-send failure path and the async transfer.reversed webhook can
 * call it safely without ever double-crediting.
 */
export async function reverseStripePayoutWalletDebit(
  supabase: SupabaseClient,
  params: { creatorId: string; amount: number; payoutRequestId: string; currency: string; reason: string },
): Promise<ReverseStripePayoutResult> {
  const debitRef = payoutDebitReference(params.payoutRequestId);

  const { data: debitTx } = await supabase
    .from('wallet_transactions')
    .select('id, amount')
    .eq('user_id', params.creatorId)
    .eq('reference_id', debitRef)
    .eq('transaction_type', 'payout')
    .maybeSingle();

  if (!debitTx || Number(debitTx.amount) >= 0) {
    // Nothing was ever debited for this payout_request -- no transfer was
    // attempted (e.g. it failed readiness/pause checks before the debit step).
    return { reversed: false, notDebited: true };
  }

  const refundRef = stripeFailedRefundReference(params.payoutRequestId);
  const { data: existingRefund } = await supabase
    .from('wallet_transactions')
    .select('id')
    .eq('user_id', params.creatorId)
    .eq('reference_id', refundRef)
    .eq('transaction_type', 'refund')
    .maybeSingle();

  if (existingRefund) {
    return { reversed: false, alreadyReversed: true };
  }

  const refundAmount = Math.abs(Number(debitTx.amount));
  const { error } = await supabase.rpc('add_wallet_transaction', {
    user_uuid: params.creatorId,
    transaction_type: 'refund',
    amount: refundAmount,
    description: params.reason,
    reference_id: refundRef,
    metadata: { payout_request_id: params.payoutRequestId, source: 'stripe_connect_payout_reversal' },
    p_currency: params.currency.toUpperCase(),
  });

  if (error) {
    return { reversed: false, error: error.message };
  }
  return { reversed: true };
}

export type StripeConnectPayoutOutcome =
  | { outcome: 'not_ready'; reason: string }
  | { outcome: 'paused' }
  | { outcome: 'failed'; error: string }
  | {
      outcome: 'success';
      transferId: string;
      transferAmount: number;
      destinationCurrency: string;
      sourceAmount: number;
      sourceCurrency: string;
      exchangeRate: number | null;
      converted: boolean;
    };

/**
 * Approve-and-send for a Stripe-rail payout_request: readiness + pause
 * checks, debit the wallet (idempotent, via the same atomic function the
 * Fincra path uses), then create the Stripe transfer. If the transfer call
 * throws, the just-taken debit is reversed (also idempotent) so a retry of
 * this same payout_request can never leave the creator short without a
 * transfer to show for it, and never double-credits on a second failure.
 */
export async function executeStripeConnectPayout(params: {
  supabase: SupabaseClient;
  stripeClient: StripeTransfersClient;
  payoutRequestId: string;
  creatorId: string;
  amount: number;
  sourceCurrency: string;
  bank: StripeConnectBankForPayout;
  isPaused: boolean;
  reason?: string;
}): Promise<StripeConnectPayoutOutcome> {
  const notReady = computePayoutNotReadyReason('Stripe Connect', params.bank);
  if (notReady) {
    return { outcome: 'not_ready', reason: notReady };
  }

  // computePayoutNotReadyReason only inspects stripe_requirements_due when
  // is_verified is false (payouts_enabled can be true with a non-blocking
  // "eventually_due" requirement still outstanding) -- actually moving
  // money is held to the stricter bar the task asked for: refuse outright
  // whenever anything is currently_due, verified or not.
  const requirementsDue = params.bank.stripe_requirements_due ?? [];
  if (requirementsDue.length > 0) {
    return { outcome: 'not_ready', reason: `Stripe requirements outstanding: ${requirementsDue.join(', ')}` };
  }

  if (params.isPaused) {
    return { outcome: 'paused' };
  }

  const destinationCurrency = String(params.bank?.currency || '').toUpperCase();
  if (!destinationCurrency) {
    return { outcome: 'not_ready', reason: 'Stripe Connect account has no currency on file' };
  }

  const resolved = await resolveStripeTransferAmount(params.amount, params.sourceCurrency, destinationCurrency);

  const deduct = await completePayoutRequestBalanceDeduction(params.supabase, {
    creatorId: params.creatorId,
    amount: params.amount,
    payoutRequestId: params.payoutRequestId,
    currency: params.sourceCurrency,
  });

  if (!deduct.success) {
    return { outcome: 'failed', error: deduct.error ?? 'Wallet debit failed' };
  }

  // stripe_account_id presence is already guaranteed by computePayoutNotReadyReason above.
  const stripeAccountId = params.bank.stripe_account_id as string;

  try {
    const transfer = await params.stripeClient.transfers.create(
      {
        amount: Math.round(resolved.transferAmount * 100),
        currency: destinationCurrency.toLowerCase(),
        destination: stripeAccountId,
        transfer_group: `payout_request_${params.payoutRequestId}`,
        metadata: { payout_request_id: params.payoutRequestId, creator_id: params.creatorId },
      },
      { idempotencyKey: stripeTransferIdempotencyKey(params.payoutRequestId) },
    );

    return {
      outcome: 'success',
      transferId: transfer.id,
      transferAmount: resolved.transferAmount,
      destinationCurrency,
      sourceAmount: resolved.sourceAmount,
      sourceCurrency: resolved.sourceCurrency,
      exchangeRate: resolved.exchangeRate,
      converted: resolved.converted,
    };
  } catch (err: unknown) {
    await reverseStripePayoutWalletDebit(params.supabase, {
      creatorId: params.creatorId,
      amount: params.amount,
      payoutRequestId: params.payoutRequestId,
      currency: params.sourceCurrency,
      reason: params.reason ?? 'Stripe transfer failed',
    });
    const message = err instanceof Error ? err.message : 'Stripe transfer failed';
    return { outcome: 'failed', error: message };
  }
}

type PayoutRequestRowForReconcile = {
  id: string;
  status: string;
  creator_id: string;
  amount: number;
  currency: string | null;
};

/**
 * Backstop for transfer.created: the synchronous approve-and-send path
 * already marks the payout_request completed on success, so this only
 * matters if the server died after Stripe processed the transfer but before
 * that write landed. No-ops (never touches amount/wallet) when the row is
 * already in a terminal state.
 */
export async function reconcileStripeTransferCreated(
  transfer: { id: string; metadata?: Record<string, string> | null },
  supabase: SupabaseClient,
): Promise<void> {
  const payoutRequestId = transfer.metadata?.payout_request_id;
  if (!payoutRequestId) return;

  const { data: pr } = await supabase
    .from('payout_requests')
    .select('id, status')
    .eq('id', payoutRequestId)
    .maybeSingle();

  if (!pr || pr.status !== 'processing') return;

  await supabase
    .from('payout_requests')
    .update({
      status: 'completed',
      completed_at: new Date().toISOString(),
      stripe_transfer_id: transfer.id,
      updated_at: new Date().toISOString(),
    })
    .eq('id', payoutRequestId);
}

/**
 * transfer.reversed: Stripe (or an admin, via the Stripe dashboard) pulled
 * the transfer back after it was sent -- flip the payout_request to failed
 * and reverse the wallet debit exactly once, no matter how many times this
 * webhook is redelivered.
 */
export async function reconcileStripeTransferReversed(
  transfer: { id: string; metadata?: Record<string, string> | null },
  supabase: SupabaseClient,
): Promise<void> {
  const payoutRequestId = transfer.metadata?.payout_request_id;
  if (!payoutRequestId) return;

  const { data: pr } = await supabase
    .from('payout_requests')
    .select('id, status, creator_id, amount, currency')
    .eq('id', payoutRequestId)
    .maybeSingle<PayoutRequestRowForReconcile>();

  if (!pr || pr.status === 'failed') return;

  await supabase
    .from('payout_requests')
    .update({
      status: 'failed',
      rejection_reason: 'Stripe transfer reversed',
      updated_at: new Date().toISOString(),
    })
    .eq('id', payoutRequestId);

  await reverseStripePayoutWalletDebit(supabase, {
    creatorId: pr.creator_id,
    amount: Number(pr.amount),
    payoutRequestId: pr.id,
    currency: String(pr.currency ?? 'USD'),
    reason: 'Stripe transfer reversed',
  });
}

export type StripeTransfersRetrieveClient = {
  transfers: Pick<Stripe['transfers'], 'retrieve'>;
};

export type StuckPayoutReconciliationSummary = {
  checked: number;
  healed_completed: string[];
  healed_failed: string[];
  errors: { payoutRequestId: string; error: string }[];
};

type StuckPayoutRow = {
  id: string;
  stripe_transfer_id: string;
  creator_id: string;
  amount: number;
  currency: string | null;
};

/**
 * Daily reconciliation: for payout_requests stuck in 'processing' with a
 * Stripe transfer id recorded, ask Stripe directly whether that transfer was
 * reversed. A transfer that exists and isn't reversed means the money did
 * move -- this only runs for rows our own completed-write never reached
 * (e.g. the server died right after the Stripe call), so healing it to
 * 'completed' here is the same self-heal transfer.created already does.
 */
export async function reconcileStuckStripeTransfers(
  supabase: SupabaseClient,
  stripeClient: StripeTransfersRetrieveClient,
  stuckRows: StuckPayoutRow[],
): Promise<StuckPayoutReconciliationSummary> {
  const summary: StuckPayoutReconciliationSummary = {
    checked: 0,
    healed_completed: [],
    healed_failed: [],
    errors: [],
  };

  for (const row of stuckRows) {
    summary.checked += 1;
    try {
      const transfer = await stripeClient.transfers.retrieve(row.stripe_transfer_id);

      if (transfer.reversed) {
        await supabase
          .from('payout_requests')
          .update({
            status: 'failed',
            rejection_reason: 'Stripe transfer reversed (found during reconciliation)',
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id);

        await reverseStripePayoutWalletDebit(supabase, {
          creatorId: row.creator_id,
          amount: Number(row.amount),
          payoutRequestId: row.id,
          currency: String(row.currency ?? 'USD'),
          reason: 'Stripe transfer reversed (found during reconciliation)',
        });
        summary.healed_failed.push(row.id);
      } else {
        await supabase
          .from('payout_requests')
          .update({
            status: 'completed',
            completed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', row.id);
        summary.healed_completed.push(row.id);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Stripe transfer retrieve failed';
      summary.errors.push({ payoutRequestId: row.id, error: message });
    }
  }

  return summary;
}
