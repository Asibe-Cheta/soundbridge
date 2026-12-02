import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  executeStripeConnectPayout,
  reverseStripePayoutWalletDebit,
  reconcileStripeTransferCreated,
  reconcileStripeTransferReversed,
  reconcileStuckStripeTransfers,
  stripeTransferIdempotencyKey,
  type StripeTransfersClient,
  type StripeTransfersRetrieveClient,
} from '../payouts/stripe-connect-transfer';

/**
 * Fake Supabase client, same chainable-builder shape used throughout this
 * repo's tests (see partner-referrals-institutional-grant.test.ts /
 * early-adopter-conversion.test.ts). `resolveQuery` inspects which `.eq()`
 * filters a table call used (rather than call order) so one fake can serve
 * every query shape these functions issue.
 */
function makeFakeSupabase(opts: {
  debitRow?: { id: string; amount: number } | null;
  refundRow?: { id: string } | null;
  payoutRequestRows?: Record<string, Record<string, unknown>>;
  rpcResults?: {
    complete_payout_request_balance_deduction?: { data: unknown; error: unknown };
    add_wallet_transaction?: { data: unknown; error: unknown };
  };
}) {
  const rpcCalls: { name: string; args: unknown }[] = [];
  const updateCalls: { table: string; payload: unknown }[] = [];

  function resolveQuery(table: string, calls: { method: string; args: unknown[] }[]) {
    if (table === 'wallet_transactions') {
      const refCall = calls.find((c) => c.method === 'eq' && c.args[0] === 'reference_id');
      const ref = refCall?.args[1] as string | undefined;
      if (ref?.startsWith('payout_request:')) return { data: opts.debitRow ?? null, error: null };
      if (ref?.startsWith('stripe_failed_refund:')) return { data: opts.refundRow ?? null, error: null };
      return { data: null, error: null };
    }
    if (table === 'payout_requests') {
      const idCall = calls.find((c) => c.method === 'eq' && c.args[0] === 'id');
      const id = idCall?.args[1] as string | undefined;
      const row = id ? opts.payoutRequestRows?.[id] : undefined;
      return { data: row ?? null, error: null };
    }
    return { data: null, error: null };
  }

  const supabase = {
    from(table: string) {
      const calls: { method: string; args: unknown[] }[] = [];
      const builder: Record<string, unknown> = {};
      const chain = (method: string) => (...args: unknown[]) => {
        calls.push({ method, args });
        if (method === 'update') updateCalls.push({ table, payload: args[0] });
        return builder;
      };
      builder.select = chain('select');
      builder.eq = chain('eq');
      builder.like = chain('like');
      builder.lt = chain('lt');
      builder.is = chain('is');
      builder.update = chain('update');
      builder.maybeSingle = async () => resolveQuery(table, calls);
      builder.then = (resolve: (v: { data: unknown; error: unknown }) => void) =>
        resolve(resolveQuery(table, calls));
      return builder;
    },
    rpc(name: string, args: unknown) {
      rpcCalls.push({ name, args });
      if (name === 'complete_payout_request_balance_deduction') {
        return Promise.resolve(
          opts.rpcResults?.complete_payout_request_balance_deduction ?? {
            data: { success: true, already_deducted: false, wallet_transaction_id: 'wtx-1', wallet_balance: 0, currency: 'USD' },
            error: null,
          },
        );
      }
      if (name === 'add_wallet_transaction') {
        return Promise.resolve(opts.rpcResults?.add_wallet_transaction ?? { data: 'wtx-refund-1', error: null });
      }
      throw new Error(`unexpected rpc in test: ${name}`);
    },
  } as unknown as SupabaseClient;

  return { supabase, rpcCalls, updateCalls };
}

function makeStripeClient(impl: { create?: (...args: unknown[]) => unknown } = {}): {
  stripeClient: StripeTransfersClient;
  createCalls: unknown[][];
} {
  const createCalls: unknown[][] = [];
  const stripeClient = {
    transfers: {
      create: async (...args: unknown[]) => {
        createCalls.push(args);
        if (impl.create) return impl.create(...args);
        return { id: 'tr_fake_123' };
      },
    },
  } as unknown as StripeTransfersClient;
  return { stripeClient, createCalls };
}

const readyBank = {
  currency: 'GBP',
  is_verified: true,
  stripe_account_id: 'acct_123',
  stripe_requirements_due: [],
};

// --- executeStripeConnectPayout -------------------------------------------

test('executeStripeConnectPayout: no stripe_account_id -> not_ready, never calls Stripe or debits', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({});
  const { stripeClient, createCalls } = makeStripeClient();

  const result = await executeStripeConnectPayout({
    supabase,
    stripeClient,
    payoutRequestId: 'pr-1',
    creatorId: 'user-1',
    amount: 100,
    sourceCurrency: 'USD',
    bank: { currency: 'GBP', is_verified: false, stripe_account_id: null, stripe_requirements_due: [] },
    isPaused: false,
  });

  assert.equal(result.outcome, 'not_ready');
  assert.equal(createCalls.length, 0);
  assert.equal(rpcCalls.length, 0);
});

test('executeStripeConnectPayout: not verified with requirements_due -> not_ready, reason lists them', async () => {
  const { supabase } = makeFakeSupabase({});
  const { stripeClient, createCalls } = makeStripeClient();

  const result = await executeStripeConnectPayout({
    supabase,
    stripeClient,
    payoutRequestId: 'pr-1',
    creatorId: 'user-1',
    amount: 100,
    sourceCurrency: 'USD',
    bank: { currency: 'GBP', is_verified: false, stripe_account_id: 'acct_123', stripe_requirements_due: ['individual.id_number'] },
    isPaused: false,
  });

  assert.equal(result.outcome, 'not_ready');
  if (result.outcome === 'not_ready') {
    assert.match(result.reason, /individual\.id_number/);
  }
  assert.equal(createCalls.length, 0);
});

test('executeStripeConnectPayout: verified but requirements_due still outstanding -> not_ready (stricter than the display-only readiness check)', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({});
  const { stripeClient, createCalls } = makeStripeClient();

  const result = await executeStripeConnectPayout({
    supabase,
    stripeClient,
    payoutRequestId: 'pr-1',
    creatorId: 'user-1',
    amount: 100,
    sourceCurrency: 'USD',
    bank: { currency: 'GBP', is_verified: true, stripe_account_id: 'acct_123', stripe_requirements_due: ['individual.verification.document'] },
    isPaused: false,
  });

  assert.equal(result.outcome, 'not_ready');
  if (result.outcome === 'not_ready') {
    assert.match(result.reason, /individual\.verification\.document/);
  }
  assert.equal(createCalls.length, 0);
  assert.equal(rpcCalls.length, 0);
});

test('executeStripeConnectPayout: rail paused -> paused, never debits or calls Stripe', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({});
  const { stripeClient, createCalls } = makeStripeClient();

  const result = await executeStripeConnectPayout({
    supabase,
    stripeClient,
    payoutRequestId: 'pr-1',
    creatorId: 'user-1',
    amount: 100,
    sourceCurrency: 'USD',
    bank: readyBank,
    isPaused: true,
  });

  assert.equal(result.outcome, 'paused');
  assert.equal(createCalls.length, 0);
  assert.equal(rpcCalls.length, 0);
});

test('executeStripeConnectPayout: ready account, not paused -> debits once then creates transfer with a stable idempotency key', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({});
  const { stripeClient, createCalls } = makeStripeClient();

  const result = await executeStripeConnectPayout({
    supabase,
    stripeClient,
    payoutRequestId: 'pr-1',
    creatorId: 'user-1',
    amount: 100,
    sourceCurrency: 'GBP', // same as bank currency: no conversion path, deterministic amount
    bank: readyBank,
    isPaused: false,
  });

  assert.equal(result.outcome, 'success');
  assert.equal(rpcCalls.filter((c) => c.name === 'complete_payout_request_balance_deduction').length, 1);
  assert.equal(createCalls.length, 1);
  const [, options] = createCalls[0] as [unknown, { idempotencyKey: string }];
  assert.equal(options.idempotencyKey, stripeTransferIdempotencyKey('pr-1'));
  assert.equal(options.idempotencyKey, 'payout_transfer_pr-1');
  const [payload] = createCalls[0] as [{ amount: number; destination: string; currency: string }];
  assert.equal(payload.amount, 10000); // 100.00 GBP -> minor units
  assert.equal(payload.destination, 'acct_123');
  assert.equal(payload.currency, 'gbp');
});

test('executeStripeConnectPayout: wallet debit fails -> failed, Stripe never called', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    rpcResults: {
      complete_payout_request_balance_deduction: {
        data: { success: false, error: 'insufficient_wallet_balance' },
        error: null,
      },
    },
  });
  const { stripeClient, createCalls } = makeStripeClient();

  const result = await executeStripeConnectPayout({
    supabase,
    stripeClient,
    payoutRequestId: 'pr-1',
    creatorId: 'user-1',
    amount: 100,
    sourceCurrency: 'GBP',
    bank: readyBank,
    isPaused: false,
  });

  assert.equal(result.outcome, 'failed');
  assert.equal(createCalls.length, 0);
  assert.equal(rpcCalls.filter((c) => c.name === 'add_wallet_transaction').length, 0);
});

test('executeStripeConnectPayout: Stripe transfer throws -> reverses the just-taken debit exactly once', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    // The debit "happened" via the RPC above; simulate its resulting ledger row for the reversal's existence check.
    debitRow: { id: 'wtx-1', amount: -100 },
    refundRow: null,
  });
  const { stripeClient } = makeStripeClient({
    create: async () => {
      throw new Error('card_declined equivalent: account not transferable');
    },
  });

  const result = await executeStripeConnectPayout({
    supabase,
    stripeClient,
    payoutRequestId: 'pr-1',
    creatorId: 'user-1',
    amount: 100,
    sourceCurrency: 'GBP',
    bank: readyBank,
    isPaused: false,
  });

  assert.equal(result.outcome, 'failed');
  if (result.outcome === 'failed') {
    assert.match(result.error, /not transferable/);
  }
  const debitCalls = rpcCalls.filter((c) => c.name === 'complete_payout_request_balance_deduction');
  const refundCalls = rpcCalls.filter((c) => c.name === 'add_wallet_transaction');
  assert.equal(debitCalls.length, 1);
  assert.equal(refundCalls.length, 1);
  const refundArgs = refundCalls[0].args as { amount: number; reference_id: string };
  assert.equal(refundArgs.amount, 100);
  assert.equal(refundArgs.reference_id, 'stripe_failed_refund:pr-1');
});

// --- reverseStripePayoutWalletDebit ---------------------------------------

test('reverseStripePayoutWalletDebit: nothing was ever debited -> no-op, no RPC call', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({ debitRow: null });
  const result = await reverseStripePayoutWalletDebit(supabase, {
    creatorId: 'user-1',
    amount: 100,
    payoutRequestId: 'pr-1',
    currency: 'USD',
    reason: 'test',
  });
  assert.deepEqual(result, { reversed: false, notDebited: true });
  assert.equal(rpcCalls.length, 0);
});

test('reverseStripePayoutWalletDebit: already reversed -> no-op, never double-credits', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    debitRow: { id: 'wtx-1', amount: -100 },
    refundRow: { id: 'wtx-refund-1' },
  });
  const result = await reverseStripePayoutWalletDebit(supabase, {
    creatorId: 'user-1',
    amount: 100,
    payoutRequestId: 'pr-1',
    currency: 'USD',
    reason: 'test',
  });
  assert.deepEqual(result, { reversed: false, alreadyReversed: true });
  assert.equal(rpcCalls.length, 0);
});

test('reverseStripePayoutWalletDebit: debited, not yet reversed -> credits back the exact debited amount once', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    debitRow: { id: 'wtx-1', amount: -42.5 },
    refundRow: null,
  });
  const result = await reverseStripePayoutWalletDebit(supabase, {
    creatorId: 'user-1',
    amount: 42.5,
    payoutRequestId: 'pr-1',
    currency: 'USD',
    reason: 'Stripe transfer reversed',
  });
  assert.deepEqual(result, { reversed: true });
  assert.equal(rpcCalls.length, 1);
  const args = rpcCalls[0].args as { amount: number; transaction_type: string; reference_id: string };
  assert.equal(args.amount, 42.5);
  assert.equal(args.transaction_type, 'refund');
  assert.equal(args.reference_id, 'stripe_failed_refund:pr-1');
});

// --- reconcileStripeTransferCreated / reconcileStripeTransferReversed ----

test('reconcileStripeTransferCreated: no metadata.payout_request_id -> no-op', async () => {
  const { supabase, updateCalls } = makeFakeSupabase({});
  await reconcileStripeTransferCreated({ id: 'tr_1', metadata: {} }, supabase);
  assert.equal(updateCalls.length, 0);
});

test('reconcileStripeTransferCreated: payout_request still processing -> heals to completed', async () => {
  const { supabase, updateCalls } = makeFakeSupabase({
    payoutRequestRows: { 'pr-1': { id: 'pr-1', status: 'processing' } },
  });
  await reconcileStripeTransferCreated({ id: 'tr_1', metadata: { payout_request_id: 'pr-1' } }, supabase);
  assert.equal(updateCalls.length, 1);
  const payload = updateCalls[0].payload as { status: string; stripe_transfer_id: string };
  assert.equal(payload.status, 'completed');
  assert.equal(payload.stripe_transfer_id, 'tr_1');
});

test('reconcileStripeTransferCreated: payout_request already completed -> no-op (never re-touches it)', async () => {
  const { supabase, updateCalls } = makeFakeSupabase({
    payoutRequestRows: { 'pr-1': { id: 'pr-1', status: 'completed' } },
  });
  await reconcileStripeTransferCreated({ id: 'tr_1', metadata: { payout_request_id: 'pr-1' } }, supabase);
  assert.equal(updateCalls.length, 0);
});

test('reconcileStripeTransferReversed: already failed -> no-op, no double reversal', async () => {
  const { supabase, updateCalls, rpcCalls } = makeFakeSupabase({
    payoutRequestRows: { 'pr-1': { id: 'pr-1', status: 'failed', creator_id: 'user-1', amount: 100, currency: 'USD' } },
  });
  await reconcileStripeTransferReversed({ id: 'tr_1', metadata: { payout_request_id: 'pr-1' } }, supabase);
  assert.equal(updateCalls.length, 0);
  assert.equal(rpcCalls.length, 0);
});

test('reconcileStripeTransferReversed: completed -> marks failed and reverses the debit', async () => {
  const { supabase, updateCalls, rpcCalls } = makeFakeSupabase({
    payoutRequestRows: { 'pr-1': { id: 'pr-1', status: 'completed', creator_id: 'user-1', amount: 100, currency: 'USD' } },
    debitRow: { id: 'wtx-1', amount: -100 },
    refundRow: null,
  });
  await reconcileStripeTransferReversed({ id: 'tr_1', metadata: { payout_request_id: 'pr-1' } }, supabase);
  const prUpdate = updateCalls.find((c) => c.table === 'payout_requests');
  assert.ok(prUpdate);
  assert.equal((prUpdate!.payload as { status: string }).status, 'failed');
  assert.equal(rpcCalls.filter((c) => c.name === 'add_wallet_transaction').length, 1);
});

// --- reconcileStuckStripeTransfers (daily cron) ---------------------------

test('reconcileStuckStripeTransfers: transfer not reversed -> self-heals to completed', async () => {
  const { supabase, updateCalls } = makeFakeSupabase({});
  const stripeClient = {
    transfers: { retrieve: async () => ({ reversed: false }) },
  } as unknown as StripeTransfersRetrieveClient;

  const summary = await reconcileStuckStripeTransfers(supabase, stripeClient, [
    { id: 'pr-1', stripe_transfer_id: 'tr_1', creator_id: 'user-1', amount: 100, currency: 'USD' },
  ]);

  assert.equal(summary.checked, 1);
  assert.deepEqual(summary.healed_completed, ['pr-1']);
  assert.deepEqual(summary.healed_failed, []);
  const prUpdate = updateCalls.find((c) => c.table === 'payout_requests');
  assert.equal((prUpdate!.payload as { status: string }).status, 'completed');
});

test('reconcileStuckStripeTransfers: transfer reversed -> heals to failed and reverses the debit', async () => {
  const { supabase, updateCalls, rpcCalls } = makeFakeSupabase({
    debitRow: { id: 'wtx-1', amount: -100 },
    refundRow: null,
  });
  const stripeClient = {
    transfers: { retrieve: async () => ({ reversed: true }) },
  } as unknown as StripeTransfersRetrieveClient;

  const summary = await reconcileStuckStripeTransfers(supabase, stripeClient, [
    { id: 'pr-1', stripe_transfer_id: 'tr_1', creator_id: 'user-1', amount: 100, currency: 'USD' },
  ]);

  assert.deepEqual(summary.healed_failed, ['pr-1']);
  const prUpdate = updateCalls.find((c) => c.table === 'payout_requests');
  assert.equal((prUpdate!.payload as { status: string }).status, 'failed');
  assert.equal(rpcCalls.filter((c) => c.name === 'add_wallet_transaction').length, 1);
});

test('reconcileStuckStripeTransfers: Stripe retrieve throws -> recorded as an error, no DB write', async () => {
  const { supabase, updateCalls } = makeFakeSupabase({});
  const stripeClient = {
    transfers: {
      retrieve: async () => {
        throw new Error('network error');
      },
    },
  } as unknown as StripeTransfersRetrieveClient;

  const summary = await reconcileStuckStripeTransfers(supabase, stripeClient, [
    { id: 'pr-1', stripe_transfer_id: 'tr_1', creator_id: 'user-1', amount: 100, currency: 'USD' },
  ]);

  assert.equal(summary.errors.length, 1);
  assert.equal(summary.errors[0].payoutRequestId, 'pr-1');
  assert.equal(updateCalls.length, 0);
});
