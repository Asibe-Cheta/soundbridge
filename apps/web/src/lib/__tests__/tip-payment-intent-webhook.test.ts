import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import {
  isDestinationChargeTip,
  finalizeTipFromSucceededPaymentIntent,
} from '../tip-payment-intent-webhook';

// --- isDestinationChargeTip -------------------------------------------------

function makePi(overrides: Partial<Stripe.PaymentIntent> = {}): Stripe.PaymentIntent {
  return {
    id: 'pi_test',
    amount: 1000,
    currency: 'usd',
    metadata: {},
    transfer_data: null,
    ...overrides,
  } as unknown as Stripe.PaymentIntent;
}

test('isDestinationChargeTip: true when transfer_data.destination is set', () => {
  const pi = makePi({ transfer_data: { destination: 'acct_123' } as never });
  assert.equal(isDestinationChargeTip(pi), true);
});

test('isDestinationChargeTip: false when transfer_data is null', () => {
  const pi = makePi({ transfer_data: null });
  assert.equal(isDestinationChargeTip(pi), false);
});

test('isDestinationChargeTip: false when transfer_data exists but destination is empty/falsy', () => {
  const pi = makePi({ transfer_data: { destination: '' } as never });
  assert.equal(isDestinationChargeTip(pi), false);
});

test('isDestinationChargeTip: false when transfer_data is undefined entirely', () => {
  const pi = { id: 'pi_test', amount: 1000, currency: 'usd', metadata: {} } as unknown as Stripe.PaymentIntent;
  assert.equal(isDestinationChargeTip(pi), false);
});

// --- fake Supabase: generic catch-all builder for every table this webhook
// touches that we don't care to assert on directly, plus fixed-row builders
// for the ones we do. ---------------------------------------------------

function makeCatchAllBuilder() {
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  for (const m of ['select', 'eq', 'neq', 'in', 'not', 'order', 'limit', 'gte', 'lte', 'ilike', 'or']) {
    builder[m] = chain;
  }
  builder.insert = chain;
  builder.update = chain;
  builder.upsert = chain;
  builder.delete = chain;
  builder.maybeSingle = async () => ({ data: null, error: null });
  builder.single = async () => ({ data: null, error: null });
  builder.then = (resolve: (v: { data: unknown[]; error: null }) => void) => resolve({ data: [], error: null });
  return builder;
}

function makeFixedRowBuilder(row: Record<string, unknown> | null) {
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder.select = chain;
  builder.eq = chain;
  builder.update = chain;
  builder.maybeSingle = async () => ({ data: row, error: null });
  builder.then = (resolve: (v: { data: unknown; error: null }) => void) => resolve({ data: row, error: null });
  return builder;
}

function makeFakeSupabase(opts: {
  tipsRow?: Record<string, unknown> | null;
  fanLandingRow?: Record<string, unknown> | null;
  rpcResults?: Record<string, { data: unknown; error: unknown }>;
}) {
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const supabase = {
    from(table: string) {
      if (table === 'tips') return makeFixedRowBuilder(opts.tipsRow ?? null);
      if (table === 'fan_landing_tips') return makeFixedRowBuilder(opts.fanLandingRow ?? null);
      return makeCatchAllBuilder();
    },
    rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      const result = opts.rpcResults?.[name] ?? { data: null, error: null };
      return Promise.resolve(result);
    },
  } as unknown as SupabaseClient;
  return { supabase, rpcCalls };
}

// --- main tip path: finalize_tip_transaction gets p_skip_wallet_credit ----

const BASE_TIPS_ROW = {
  id: 'tip-row-1',
  recipient_id: 'creator-1',
  sender_id: 'tipper-1',
  amount: 10,
  currency: 'USD',
  is_anonymous: false,
};

test('main tip, platform charge (no transfer_data): finalize_tip_transaction called with p_skip_wallet_credit: false', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    tipsRow: BASE_TIPS_ROW,
    rpcResults: {
      finalize_tip_transaction: { data: { already_completed: false, wallet_transaction_id: 'wtx-1' }, error: null },
    },
  });
  const pi = makePi({
    id: 'pi_platform',
    metadata: { charge_type: 'tip', creatorId: 'creator-1', tipperId: 'tipper-1', creatorEarnings: '8.5', platformFee: '1.5' },
    transfer_data: null,
  });

  await finalizeTipFromSucceededPaymentIntent(pi, supabase);

  const call = rpcCalls.find((c) => c.name === 'finalize_tip_transaction');
  assert.ok(call, 'finalize_tip_transaction should have been called');
  assert.equal(call!.args.p_skip_wallet_credit, false);
});

test('main tip, destination charge (transfer_data.destination set): finalize_tip_transaction called with p_skip_wallet_credit: true', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    tipsRow: BASE_TIPS_ROW,
    rpcResults: {
      finalize_tip_transaction: { data: { already_completed: false, wallet_transaction_id: null }, error: null },
    },
  });
  const pi = makePi({
    id: 'pi_destination',
    metadata: { charge_type: 'tip', creatorId: 'creator-1', tipperId: 'tipper-1', creatorEarnings: '8.5', platformFee: '1.5' },
    transfer_data: { destination: 'acct_connected_1' } as never,
  });

  await finalizeTipFromSucceededPaymentIntent(pi, supabase);

  const call = rpcCalls.find((c) => c.name === 'finalize_tip_transaction');
  assert.ok(call, 'finalize_tip_transaction should have been called');
  assert.equal(call!.args.p_skip_wallet_credit, true);
});

test('main tip: not a tip PaymentIntent (wrong charge_type) -> finalize_tip_transaction never called', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({ tipsRow: BASE_TIPS_ROW });
  const pi = makePi({ metadata: { charge_type: 'gift_bundle_credit' } });

  const result = await finalizeTipFromSucceededPaymentIntent(pi, supabase);

  assert.equal(result.ok, true); // no-op success, not an error
  assert.equal(rpcCalls.some((c) => c.name === 'finalize_tip_transaction'), false);
});

// --- fan-landing / Tip Room path: add_wallet_transaction guarded ----------

const BASE_FAN_LANDING_ROW = {
  id: 'fan-row-1',
  creator_id: 'creator-2',
  guest_email: 'fan@example.com',
  guest_name: 'A Fan',
  amount: 5,
  currency: 'GBP',
  status: 'pending',
  message: null,
};

test('fan-landing tip, platform charge: add_wallet_transaction IS called', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    fanLandingRow: { ...BASE_FAN_LANDING_ROW },
  });
  const pi = makePi({
    id: 'pi_fan_platform',
    currency: 'gbp',
    metadata: { charge_type: 'tip', guest_tip: 'true', creatorId: 'creator-2', tipper_email: 'fan@example.com' },
    transfer_data: null,
  });

  await finalizeTipFromSucceededPaymentIntent(pi, supabase);

  assert.equal(rpcCalls.some((c) => c.name === 'add_wallet_transaction'), true);
});

test('fan-landing tip, destination charge: add_wallet_transaction is NOT called (money already paid directly)', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    fanLandingRow: { ...BASE_FAN_LANDING_ROW },
  });
  const pi = makePi({
    id: 'pi_fan_destination',
    currency: 'gbp',
    metadata: { charge_type: 'tip', guest_tip: 'true', creatorId: 'creator-2', tipper_email: 'fan@example.com' },
    transfer_data: { destination: 'acct_connected_2' } as never,
  });

  await finalizeTipFromSucceededPaymentIntent(pi, supabase);

  assert.equal(rpcCalls.some((c) => c.name === 'add_wallet_transaction'), false);
  // insert_platform_revenue must still happen -- only the wallet credit is skipped.
  assert.equal(rpcCalls.some((c) => c.name === 'insert_platform_revenue'), true);
});

test('fan-landing tip: idempotent on retry once fan_landing_tips.status is completed (destination-charge case, which never gets a wallet credit to key off of)', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({
    fanLandingRow: { ...BASE_FAN_LANDING_ROW, status: 'completed' },
  });
  const pi = makePi({
    id: 'pi_fan_destination_retry',
    currency: 'gbp',
    metadata: { charge_type: 'tip', guest_tip: 'true', creatorId: 'creator-2', tipper_email: 'fan@example.com' },
    transfer_data: { destination: 'acct_connected_2' } as never,
  });

  const result = await finalizeTipFromSucceededPaymentIntent(pi, supabase);

  assert.equal(result.ok, true);
  // Retried delivery of an already-completed destination-charge tip must not
  // re-run revenue recording (or anything else) a second time.
  assert.equal(rpcCalls.some((c) => c.name === 'insert_platform_revenue'), false);
  assert.equal(rpcCalls.some((c) => c.name === 'add_wallet_transaction'), false);
});
