import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import {
  buildBalanceSheet,
  buildIncomeStatement,
  formatMinor,
  netIncomeLabel,
  parseExpenseInput,
} from '../financial-statements';
import {
  insertSubscriptionRevenue,
  recordRevenueCatSubscriptionRevenue,
  recordStripeSubscriptionRevenue,
  revenueCatRevenueRow,
  stripeInvoiceRevenueRow,
} from '../subscription-revenue';
import { feeInRowCurrency, feeLookupFrom, recordProcessingFees, type StripeFeeReader } from '../processing-fees';

const USER = '11111111-2222-3333-4444-555555555555';

// ---------- Income Statement ----------

test('income statement: per-currency lines in the required order of calculation', () => {
  const s = buildIncomeStatement({
    marketplace: [
      { gross_amount: 1000, platform_fee_amount: 150, creator_payout_amount: 850, processing_fee_amount: 45, currency: 'USD' },
      { gross_amount: 2000, platform_fee_amount: 300, creator_payout_amount: 1700, processing_fee_amount: null, currency: 'usd' },
      { gross_amount: 500, platform_fee_amount: 75, creator_payout_amount: 425, processing_fee_amount: 20, currency: 'GBP' },
    ],
    subscriptions: [{ gross_amount: 999, processing_fee_amount: 35, currency: 'GBP' }],
    expenses: [
      { category: 'hosting', amount: 1600, currency: 'USD' },
      { category: 'legal', amount: 5000, currency: 'GBP' },
      { category: 'hosting', amount: 400, currency: 'USD' },
    ],
    periodFrom: new Date('2027-01-01T00:00:00Z'),
    trackingStart: '2026-12-29T00:00:00.000Z',
  });

  assert.deepEqual(s.currencies, ['GBP', 'USD']);
  assert.deepEqual(s.gross_transaction_volume, { GBP: 500, USD: 3000 });
  assert.deepEqual(s.soundbridge_revenue, { GBP: 75 + 999, USD: 450 });
  assert.deepEqual(s.subscription_revenue, { GBP: 999, USD: 0 });
  assert.deepEqual(s.amounts_owed_to_creators, { GBP: 425, USD: 2550 });
  assert.deepEqual(s.payment_processing_costs, { GBP: 55, USD: 45 });
  assert.deepEqual(s.gross_profit, { GBP: 1074 - 55, USD: 450 - 45 });
  assert.deepEqual(s.operating_expenses, { GBP: 5000, USD: 2000 });
  assert.deepEqual(
    s.operating_expenses_by_category.map((r) => [r.category, r.amounts]),
    [
      ['hosting', { GBP: 0, USD: 2000 }],
      ['legal', { GBP: 5000, USD: 0 }],
    ],
  );
  assert.deepEqual(s.net_income, { GBP: 1019 - 5000, USD: 405 - 2000 });
  assert.equal(s.processing_fees.period_includes_untracked_dates, false);
  assert.equal(s.processing_fees.payments_without_fee, 1);
});

test('income statement: empty period shows a zero GBP column, and flags untracked fee dates', () => {
  const s = buildIncomeStatement({
    marketplace: [],
    subscriptions: [],
    expenses: [],
    periodFrom: new Date('2026-12-01T00:00:00Z'),
    trackingStart: '2026-12-29T00:00:00.000Z',
  });
  assert.deepEqual(s.currencies, ['GBP']);
  assert.deepEqual(s.net_income, { GBP: 0 });
  assert.equal(s.processing_fees.period_includes_untracked_dates, true);
});

test('net income label: income, loss, or mixed', () => {
  assert.equal(netIncomeLabel({ GBP: 0, USD: 10 }), 'Net Income');
  assert.equal(netIncomeLabel({ GBP: -1, USD: -10 }), 'Net Loss');
  assert.equal(netIncomeLabel({ GBP: -1, USD: 10 }), 'Net Income or Net Loss');
});

test('formatMinor', () => {
  assert.equal(formatMinor(123456, 'GBP'), '£1,234.56');
  assert.equal(formatMinor(-500, 'USD'), '-$5.00');
  assert.equal(formatMinor(1847000, 'NGN'), '₦18,470.00');
  assert.equal(formatMinor(100, 'CAD'), '1.00 CAD');
});

// ---------- Balance Sheet ----------

test('balance sheet: cash by currency, wallets owed, internal accounts left out, comparison line', () => {
  const b = buildBalanceSheet({
    asOf: new Date('2027-01-05T12:00:00Z'),
    stripeBalance: {
      available: [{ amount: 10000, currency: 'gbp' }, { amount: 500, currency: 'usd' }],
      pending: [{ amount: 2500, currency: 'gbp' }],
    },
    fincra: { amount: '250000.50', currency: 'NGN', updated_at: '2027-01-02T09:00:00Z' },
    wallets: [
      { balance: '10.84', currency: 'GBP', internal: false },
      { balance: 57, currency: 'USD', internal: false },
      { balance: '31.75', currency: 'USD', internal: true },
    ],
    creatorShares: [
      { creator_payout_amount: 14110, currency: 'USD' },
      { creator_payout_amount: 1084, currency: 'GBP' },
    ],
    completedPayouts: [
      { amount: '139.94', currency: 'USD' },
      { amount: 18470, currency: 'NGN' },
    ],
  });
  assert.deepEqual(b.cash.stripe, { GBP: 12500, USD: 500 });
  assert.deepEqual(b.cash.fincra, { amount: 25000050, currency: 'NGN', updated_at: '2027-01-02T09:00:00Z' });
  assert.deepEqual(b.cash.total, { GBP: 12500, USD: 500, NGN: 25000050 });
  assert.deepEqual(b.owed_to_creators.wallet_balances, { GBP: 1084, USD: 5700 });
  assert.deepEqual(b.owed_to_creators.internal_accounts_excluded, { USD: 3175 });
  assert.deepEqual(b.owed_to_creators.comparison.all_time_creator_share, { GBP: 1084, USD: 14110, NGN: 0 });
  assert.deepEqual(b.owed_to_creators.comparison.paid_out, { GBP: 0, USD: 13994, NGN: 1847000 });
  assert.deepEqual(b.owed_to_creators.comparison.difference, { GBP: 1084, USD: 116, NGN: -1847000 });
});

test('balance sheet: Stripe unavailable and no Fincra figure', () => {
  const b = buildBalanceSheet({
    asOf: new Date(),
    stripeBalance: null,
    stripeError: 'Could not read the Stripe balance right now.',
    fincra: null,
    wallets: [],
    creatorShares: [],
    completedPayouts: [],
  });
  assert.equal(b.cash.stripe, null);
  assert.equal(b.cash.fincra, null);
  assert.deepEqual(b.cash.total, {});
  assert.equal(b.cash.stripe_error, 'Could not read the Stripe balance right now.');
});

// ---------- Operating expense input ----------

test('expense input: valid amounts become minor units', () => {
  const base = { category: 'hosting', description: ' Vercel Pro ', currency: 'gbp', incurred_on: '2026-12-01' };
  for (const [typed, minor] of [['16', 1600], ['16.5', 1650], ['16.05', 1605], ['1,250.00', 125000], ['0.01', 1]] as const) {
    const r = parseExpenseInput({ ...base, amount: typed });
    assert.equal(r.ok, true, typed);
    if (r.ok) {
      assert.equal(r.value.amount, minor, typed);
      assert.equal(r.value.currency, 'GBP');
      assert.equal(r.value.description, 'Vercel Pro');
    }
  }
});

test('expense input: refuses bad values', () => {
  const ok = { category: 'hosting', description: 'x', amount: '10', currency: 'GBP', incurred_on: '2026-12-01' };
  const bad: Array<Record<string, unknown>> = [
    { category: 'food' },
    { description: '   ' },
    { description: 'x'.repeat(501) },
    { amount: '0' },
    { amount: '-5' },
    { amount: '1.234' },
    { amount: 'abc' },
    { currency: 'JPY' },
    { incurred_on: '2026-02-30' },
    { incurred_on: '01/12/2026' },
  ];
  for (const change of bad) {
    assert.equal(parseExpenseInput({ ...ok, ...change }).ok, false, JSON.stringify(change));
  }
  assert.equal(parseExpenseInput(null).ok, false);
});

// ---------- Subscription revenue rows ----------

test('stripe invoice row: old API shape', () => {
  const row = stripeInvoiceRevenueRow(
    { id: 'in_1', amount_paid: 999, currency: 'gbp', subscription: 'sub_1', status_transitions: { paid_at: 1798761600 } },
    { userId: USER, tier: 'Premium' },
  );
  assert.deepEqual(row, {
    source: 'stripe_web',
    gross_amount: 999,
    currency: 'GBP',
    user_id: USER,
    subscription_tier: 'premium',
    stripe_subscription_id: 'sub_1',
    stripe_invoice_id: 'in_1',
    revenuecat_transaction_id: null,
    created_at: new Date(1798761600 * 1000).toISOString(),
  });
});

test('stripe invoice row: new (basil) API shape, and invoices that are not paid subscriptions', () => {
  const row = stripeInvoiceRevenueRow(
    { id: 'in_2', amount_paid: 4999, currency: 'usd', created: 1798761600, parent: { subscription_details: { subscription: { id: 'sub_2' } } } },
    { userId: 'not-a-uuid', tier: null },
  );
  assert.equal(row?.stripe_subscription_id, 'sub_2');
  assert.equal(row?.user_id, null);
  assert.equal(stripeInvoiceRevenueRow({ id: 'in_3', amount_paid: 0, currency: 'gbp', subscription: 'sub_3' }, { userId: null, tier: null }), null);
  assert.equal(stripeInvoiceRevenueRow({ id: 'in_4', amount_paid: 500, currency: 'gbp' }, { userId: null, tier: null }), null);
});

test('revenuecat row: initial purchase and renewal are recorded', () => {
  const base = {
    environment: 'PRODUCTION',
    transaction_id: 'GPA.1234',
    app_user_id: USER,
    price_in_purchased_currency: 4.99,
    currency: 'usd',
    purchased_at_ms: 1798761600000,
  };
  const first = revenueCatRevenueRow({ ...base, type: 'INITIAL_PURCHASE' }, 'premium');
  assert.equal(first?.gross_amount, 499);
  assert.equal(first?.currency, 'USD');
  assert.equal(first?.user_id, USER);
  assert.equal(first?.revenuecat_transaction_id, 'GPA.1234');
  assert.equal(first?.created_at, new Date(1798761600000).toISOString());
  assert.equal(revenueCatRevenueRow({ ...base, type: 'RENEWAL' }, 'unlimited')?.subscription_tier, 'unlimited');
  assert.equal(revenueCatRevenueRow({ ...base, type: 'RENEWAL', currency: 'JPY', price_in_purchased_currency: 800 }, null)?.gross_amount, 800);
});

test('revenuecat row: other events, sandbox, free trials and missing ids are not recorded', () => {
  const base = { type: 'INITIAL_PURCHASE', environment: 'PRODUCTION', transaction_id: 't1', price_in_purchased_currency: 4.99, currency: 'USD' };
  for (const type of ['CANCELLATION', 'EXPIRATION', 'PRODUCT_CHANGE', 'UNCANCELLATION', 'TEMPORARY_ENTITLEMENT_GRANT']) {
    assert.equal(revenueCatRevenueRow({ ...base, type }, 'premium'), null, type);
  }
  assert.equal(revenueCatRevenueRow({ ...base, environment: 'SANDBOX' }, 'premium'), null);
  assert.equal(revenueCatRevenueRow({ ...base, price_in_purchased_currency: 0 }, 'premium'), null);
  assert.equal(revenueCatRevenueRow({ ...base, transaction_id: undefined }, 'premium'), null);
  assert.equal(revenueCatRevenueRow({ ...base, currency: undefined }, 'premium'), null);
});

// ---------- Inserts never break the webhook ----------
// A real Supabase client talking to a fake PostgREST server (fetch stub).

type Req = { method: string; path: string; query: URLSearchParams; body: unknown };
type Route = (req: Req) => Response | Promise<Response>;

function fakeDb(route: Route) {
  const calls: Req[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    const req = { method, path: url.pathname.replace('/rest/v1/', ''), query: url.searchParams, body };
    calls.push(req);
    return route(req);
  }) as typeof fetch;
  return { client: createClient('http://fake.supabase.local', 'service-key'), calls };
}

const realFetch = globalThis.fetch;
const quietly = async (fn: () => Promise<void>) => {
  const orig = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.error = orig;
  }
};

const RC_RENEWAL = { type: 'RENEWAL', environment: 'PRODUCTION', transaction_id: 't1', price_in_purchased_currency: 4.99, currency: 'USD' };

test('insertSubscriptionRevenue: a duplicate (retried webhook) is not an error', async () => {
  const row = revenueCatRevenueRow(RC_RENEWAL, 'premium');
  assert.ok(row);
  try {
    assert.equal(await insertSubscriptionRevenue(fakeDb(() => new Response(null, { status: 201 })).client, row), 'recorded');
    const dup = fakeDb(() => Response.json({ code: '23505', message: 'duplicate key' }, { status: 409 }));
    assert.equal(await insertSubscriptionRevenue(dup.client, row), 'duplicate');
    await quietly(async () => {
      const denied = fakeDb(() => Response.json({ code: '42501', message: 'permission denied' }, { status: 403 }));
      assert.equal(await insertSubscriptionRevenue(denied.client, row), 'failed');
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('recordStripeSubscriptionRevenue: finds the user and tier, and records the payment', async () => {
  try {
    const { client, calls } = fakeDb((req) => {
      if (req.path === 'user_subscriptions') return Response.json([{ user_id: USER }]);
      if (req.path === 'profiles') return Response.json([{ subscription_tier: 'unlimited' }]);
      return new Response(null, { status: 201 });
    });
    await recordStripeSubscriptionRevenue(client, { id: 'in_9', amount_paid: 1999, currency: 'gbp', subscription: 'sub_9' });
    const insert = calls.find((c) => c.path === 'subscription_revenue' && c.method === 'POST');
    assert.ok(insert);
    const body = insert.body as Record<string, unknown>;
    assert.equal(body.user_id, USER);
    assert.equal(body.subscription_tier, 'unlimited');
    assert.equal(body.gross_amount, 1999);
    assert.equal(body.stripe_invoice_id, 'in_9');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the webhook helpers never throw, even when the database is unreachable', async () => {
  try {
    const { client } = fakeDb(() => {
      throw new Error('network down');
    });
    await quietly(async () => {
      await recordStripeSubscriptionRevenue(client, { id: 'in_9', amount_paid: 1999, currency: 'gbp', subscription: 'sub_9' });
      await recordRevenueCatSubscriptionRevenue(client, RC_RENEWAL, 'premium');
    });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('recordStripeSubscriptionRevenue: skips one-off and zero invoices without touching the database', async () => {
  try {
    const { client, calls } = fakeDb(() => Response.json([]));
    await recordStripeSubscriptionRevenue(client, { id: 'in_1', amount_paid: 500, currency: 'gbp' });
    await recordStripeSubscriptionRevenue(client, { id: 'in_2', amount_paid: 0, currency: 'gbp', subscription: 'sub_1' });
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------- Processing fees ----------

test('feeInRowCurrency: same currency, converted with Stripe exchange rate, or not available', () => {
  assert.equal(feeInRowCurrency({ fee: 45, currency: 'gbp', exchange_rate: null }, 'GBP'), 45);
  // $10.00 tip settled in GBP at 0.79: fee 45p is 57 cents.
  assert.equal(feeInRowCurrency({ fee: 45, currency: 'gbp', exchange_rate: 0.79 }, 'USD'), 57);
  assert.equal(feeInRowCurrency({ fee: 45, currency: 'gbp', exchange_rate: null }, 'USD'), null);
  assert.equal(feeInRowCurrency({ fee: -1, currency: 'gbp', exchange_rate: null }, 'GBP'), null);
});

test('feeLookupFrom: never before tracking started, never more than 14 days back', () => {
  assert.equal(feeLookupFrom(new Date('2026-12-30T00:00:00Z')), '2026-12-29T00:00:00.000Z');
  assert.equal(feeLookupFrom(new Date('2027-02-15T00:00:00Z')), '2027-02-01T00:00:00.000Z');
});

test('recordProcessingFees: stores the fee only on rows still empty, and retries rows whose fee is not ready', async () => {
  try {
    const { client, calls } = fakeDb((req) => {
      if (req.method === 'PATCH') return Response.json([]);
      if (req.path === 'platform_revenue') {
        return Response.json([
          { id: 'r1', stripe_payment_intent_id: 'pi_ready', currency: 'USD' },
          { id: 'r2', stripe_payment_intent_id: 'pi_pending', currency: 'USD' },
        ]);
      }
      return Response.json([{ id: 's1', stripe_invoice_id: 'in_1', currency: 'GBP' }]);
    });
    const stripe: StripeFeeReader = {
      paymentIntents: {
        retrieve: async (id) => {
          if (id === 'pi_pending') return { status: 'succeeded', latest_charge: { balance_transaction: 'txn_not_expanded' } };
          if (id === 'pi_sub') return { status: 'succeeded', latest_charge: { balance_transaction: { fee: 35, currency: 'gbp', exchange_rate: null } } };
          return { status: 'succeeded', latest_charge: { balance_transaction: { fee: 45, currency: 'gbp', exchange_rate: 0.79 } } };
        },
      },
      invoicePayments: {
        list: async () => ({ data: [{ status: 'paid', payment: { type: 'payment_intent', payment_intent: 'pi_sub' } }] }),
      },
    };
    const result = await recordProcessingFees(client, stripe, new Date('2027-01-05T00:00:00Z'));
    assert.deepEqual(result, { checked: 3, recorded: 2, not_ready: 1, failed: 0 });

    const reads = calls.filter((c) => c.method === 'GET');
    for (const r of reads) {
      // Only rows with no fee yet, from the last 14 days.
      assert.equal(r.query.get('processing_fee_amount'), 'is.null');
      assert.equal(r.query.get('created_at'), 'gte.2026-12-29T00:00:00.000Z');
    }
    const updates = calls.filter((c) => c.method === 'PATCH');
    assert.deepEqual(
      updates.map((u) => [u.path, u.query.get('id'), u.query.get('processing_fee_amount'), u.body]),
      [
        // $10 tip settled in GBP: 45p converted with Stripe's rate is 57 cents.
        ['platform_revenue', 'eq.r1', 'is.null', { processing_fee_amount: 57 }],
        ['subscription_revenue', 'eq.s1', 'is.null', { processing_fee_amount: 35 }],
      ],
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
