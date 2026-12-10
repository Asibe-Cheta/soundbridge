import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import {
  APP_TIP_FALLBACK_CURRENCY,
  FAN_LANDING_TIP_FALLBACK_CURRENCY,
  STRIPE_SUPPORTED_CURRENCIES,
  getCardTipMinimum,
  resolveCreatorTipCurrency,
  resolveStripeTipCurrency,
  validateFanTipCurrencyAndAmount,
} from '../tip-currency';
import { finalizeTipFromSucceededPaymentIntent } from '../tip-payment-intent-webhook';

// Fake supabase returning a single user_wallets row (or none).
function walletSupabase(currency: string | null): SupabaseClient {
  const rows = currency == null ? [] : [{ currency, balance: 0 }];
  const b: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order']) b[m] = () => b;
  b.limit = async () => ({ data: rows, error: null });
  return { from: () => b } as unknown as SupabaseClient;
}

// --- resolver ---------------------------------------------------------------

test('resolveStripeTipCurrency: unsupported wallet currencies fall back, supported ones pass through', () => {
  assert.equal(resolveStripeTipCurrency('NGN', FAN_LANDING_TIP_FALLBACK_CURRENCY), 'gbp');
  assert.equal(resolveStripeTipCurrency('NGN', APP_TIP_FALLBACK_CURRENCY), 'usd');
  assert.equal(resolveStripeTipCurrency('GHS', 'gbp'), 'gbp');
  assert.equal(resolveStripeTipCurrency('KES', 'gbp'), 'gbp');
  assert.equal(resolveStripeTipCurrency(' usd ', 'gbp'), 'usd');
  assert.equal(resolveStripeTipCurrency('EUR', 'gbp'), 'eur');
  assert.equal(resolveStripeTipCurrency(null, 'gbp'), 'gbp');
  assert.equal(resolveStripeTipCurrency('', 'usd'), 'usd');
  assert.equal(STRIPE_SUPPORTED_CURRENCIES.has('ngn'), false);
});

test('getCardTipMinimum: NGN-wallet creators get the GBP/USD minimum, never the NGN figure', () => {
  assert.equal(getCardTipMinimum('gbp'), 4);
  assert.equal(getCardTipMinimum('usd'), 5);
  assert.equal(getCardTipMinimum('eur'), 4.5);
  const ngnCreatorFanPageMin = getCardTipMinimum(resolveStripeTipCurrency('NGN', FAN_LANDING_TIP_FALLBACK_CURRENCY));
  assert.equal(ngnCreatorFanPageMin, 4);
  assert.notEqual(ngnCreatorFanPageMin, 7500);
});

// --- displayed currency can never diverge from charged currency -------------

const WALLET_CURRENCIES = [null, '', 'NGN', 'ngn', 'GHS', 'KES', 'ZAR', 'GBP', 'USD', 'EUR', 'CAD', 'JPY', 'XYZ'];

test('displayed == charged: for every wallet currency, the page and the route resolve the same currency, and only that currency is accepted', async () => {
  for (const wallet of WALLET_CURRENCIES) {
    // page.tsx and fan-landing-tip/route.ts both call exactly this:
    const displayed = await resolveCreatorTipCurrency(walletSupabase(wallet), 'c1', FAN_LANDING_TIP_FALLBACK_CURRENCY);
    const charged = await resolveCreatorTipCurrency(walletSupabase(wallet), 'c1', FAN_LANDING_TIP_FALLBACK_CURRENCY);
    assert.equal(displayed, charged, `wallet ${wallet}`);
    assert.ok(STRIPE_SUPPORTED_CURRENCIES.has(displayed), `wallet ${wallet} displayed unsupported ${displayed}`);

    const min = getCardTipMinimum(displayed);
    // The page sends what it displayed: accepted.
    assert.deepEqual(
      validateFanTipCurrencyAndAmount({ clientCurrency: displayed.toUpperCase(), resolvedCurrency: charged, amount: min }),
      { ok: true },
      `wallet ${wallet}`,
    );
    // Any other currency the client claims: rejected, never charged.
    for (const other of ['NGN', 'USD', 'GBP', 'EUR', 'GHS']) {
      if (other.toLowerCase() === charged) continue;
      const r = validateFanTipCurrencyAndAmount({ clientCurrency: other, resolvedCurrency: charged, amount: 7500 });
      assert.equal(r.ok, false, `wallet ${wallet} client ${other}`);
      if (!r.ok) assert.equal(r.status, 409);
    }
  }
});

test('missing client currency is rejected (e.g. a tab opened before this deploy that still shows ₦)', () => {
  const r = validateFanTipCurrencyAndAmount({ clientCurrency: undefined, resolvedCurrency: 'gbp', amount: 7500 });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.status, 400);
    assert.match(r.error, /refresh/i);
  }
});

// --- NGN-wallet creator through the fan page --------------------------------

test('NGN-wallet creator via fan page: shows GBP with £4 minimum; GBP tip accepted; ₦-typed amount cannot be charged as GBP', async () => {
  const supabase = walletSupabase('NGN');
  const displayed = await resolveCreatorTipCurrency(supabase, 'ngn-creator', FAN_LANDING_TIP_FALLBACK_CURRENCY);
  assert.equal(displayed.toUpperCase(), 'GBP');
  assert.equal(getCardTipMinimum(displayed), 4);

  // Fan tips £4 from the fixed page.
  assert.deepEqual(
    validateFanTipCurrencyAndAmount({ clientCurrency: 'GBP', resolvedCurrency: displayed, amount: 4 }),
    { ok: true },
  );

  // Old page: displayed NGN, fan typed 7500 meaning ₦7,500. Must not become £7,500.
  const stale = validateFanTipCurrencyAndAmount({ clientCurrency: 'NGN', resolvedCurrency: displayed, amount: 7500 });
  assert.equal(stale.ok, false);
  if (!stale.ok) {
    assert.equal(stale.status, 409);
    assert.match(stale.error, /charged in GBP/);
    assert.match(stale.error, /showed NGN/);
  }

  // Below the GBP minimum.
  const low = validateFanTipCurrencyAndAmount({ clientCurrency: 'gbp', resolvedCurrency: displayed, amount: 3.99 });
  assert.equal(low.ok, false);
  if (!low.ok) assert.match(low.error, /£4\.00/);
});

// --- existing pending tips still finalize -----------------------------------

test('pending fan-landing tip created before this fix (NGN creator, charged in GBP) still finalizes in the currency it was charged in', async () => {
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const fanRow = {
    id: 'fan-row-legacy',
    creator_id: 'ngn-creator',
    guest_email: 'fan@example.com',
    guest_name: null,
    amount: 5,
    currency: 'GBP',
    status: 'pending',
    message: null,
  };
  const fixed: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'update']) fixed[m] = () => fixed;
  fixed.maybeSingle = async () => ({ data: fanRow, error: null });
  fixed.then = (resolve: (v: unknown) => void) => resolve({ data: fanRow, error: null });
  const catchAll: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'in', 'not', 'order', 'limit', 'gte', 'lte', 'ilike', 'or', 'insert', 'update', 'upsert', 'delete']) {
    catchAll[m] = () => catchAll;
  }
  catchAll.maybeSingle = async () => ({ data: null, error: null });
  catchAll.single = async () => ({ data: null, error: null });
  catchAll.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
  const supabase = {
    from: (t: string) => (t === 'fan_landing_tips' ? fixed : catchAll),
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return Promise.resolve({ data: null, error: null });
    },
  } as unknown as SupabaseClient;

  // Pre-fix PaymentIntent metadata: no client currency field anywhere.
  const pi = {
    id: 'pi_legacy_pending',
    amount: 500,
    currency: 'gbp',
    transfer_data: null,
    metadata: {
      charge_type: 'tip',
      guest_tip: 'true',
      tip_source: 'fan_landing_page',
      creatorId: 'ngn-creator',
      tipper_email: 'fan@example.com',
      platformFee: '0.75',
      creatorEarnings: '4.25',
    },
  } as unknown as Stripe.PaymentIntent;

  const result = await finalizeTipFromSucceededPaymentIntent(pi, supabase);
  assert.equal(result.ok, true);
  const credit = rpcCalls.find((c) => c.name === 'add_wallet_transaction');
  assert.ok(credit, 'wallet credit should still happen');
  assert.equal(credit!.args.p_currency, 'GBP');
  assert.equal(credit!.args.amount, 4.25);
});
