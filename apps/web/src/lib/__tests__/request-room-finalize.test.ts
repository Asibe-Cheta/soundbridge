import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Stripe from 'stripe';
import { finalizeRequestRoomFromSucceededPaymentIntent } from '../request-room-payment-intent-webhook';
import { finalizePayPalCharge, type PayPalPendingCharge } from '../paypal-finalize';
import { refundContentSale } from '../content-sale';
import { fakeRequestRoomDb } from './helpers/fake-request-room-db';

function makePi(overrides: Record<string, unknown> = {}): Stripe.PaymentIntent {
  return {
    id: 'pi_1',
    object: 'payment_intent',
    status: 'succeeded',
    amount: 1000,
    amount_received: 1000,
    currency: 'usd',
    payment_method: { type: 'card' },
    metadata: {
      charge_type: 'request_room_tip',
      session_id: 'session',
      creator_id: 'creator',
      song_request: 'Song',
      tipper_name: 'Fan',
      lead_email: 'fan@example.test',
      gdpr_consent: 'true',
    },
    ...overrides,
  } as unknown as Stripe.PaymentIntent;
}

const paypalCharge: PayPalPendingCharge = {
  id: 'charge', charge_type: 'request_room_tip', creator_id: 'creator', payer_id: null, amount: 10, currency: 'USD',
  platform_fee: 1.5, creator_earnings: 8.5, metadata: { session_id: 'session', song_request: 'Song' },
  status: 'captured', paypal_order_id: 'order', paypal_capture_id: 'capture_1',
};

type Db = ReturnType<typeof fakeRequestRoomDb>;

function assertCreditedOnce({ tables }: Db) {
  assert.deepEqual(tables.wallet_transactions.map((r) => [r.user_id, r.amount, r.currency]), [['creator', 8.5, 'USD']]);
  assert.deepEqual(tables.platform_revenue.map((r) => [r.gross, r.fee]), [[1000, 150]]);
  assert.equal(tables.request_room_requests.length, 1);
  assert.equal(tables.request_room_sessions[0].total_tips_collected, 10);
  assert.equal(tables.request_room_sessions[0].total_requests_received, 1);
}

function assertNothingRecorded({ tables }: Db) {
  assert.equal(tables.wallet_transactions.length, 0);
  assert.equal(tables.platform_revenue.length, 0);
  assert.equal(tables.request_room_requests.length, 0);
}

test('same webhook delivered twice, one after the other', async () => {
  const db = fakeRequestRoomDb();
  assert.equal((await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client)).ok, true);
  assert.equal((await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client)).ok, true);
  assertCreditedOnce(db);
  assert.equal(db.tables.request_room_leads.length, 1);
});

test('same webhook delivered at the same time (both Stripe endpoints)', async () => {
  const db = fakeRequestRoomDb();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client)));
  assert.ok(results.every((r) => r.ok));
  assertCreditedOnce(db);
});

test('PayPal: capture route and webhook process the same payment together', async () => {
  const db = fakeRequestRoomDb();
  await Promise.all([1, 2].map(() => finalizePayPalCharge(db.client, paypalCharge, 'capture_1')));
  assertCreditedOnce(db);
});

for (const step of ['wallet', 'revenue', 'request'] as const) {
  test(`${step} step fails, then Stripe retries: nothing half-saved, then credited once`, async () => {
    const db = fakeRequestRoomDb({ [step]: 1 });
    const first = await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client);
    assert.deepEqual(first, { ok: false, reason: 'finalize_transaction_failed', retry: true });
    assertNothingRecorded(db);
    assert.equal(db.tables.tip_finalize_failures.length, 1);
    assert.equal((await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client)).ok, true);
    assertCreditedOnce(db);
  });
}

test('old half-finished payment (request saved, credit missing) is credited once on retry', async () => {
  const db = fakeRequestRoomDb();
  db.tables.request_room_requests.push({ session_id: 'session', creator_id: 'creator', payment_intent_id: 'pi_1' });
  Object.assign(db.tables.request_room_sessions[0], { total_tips_collected: 10, total_requests_received: 1 });
  await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client);
  assertCreditedOnce(db);
});

test('reverse (credit saved, request and revenue missing) is completed without a second credit', async () => {
  const db = fakeRequestRoomDb();
  db.tables.wallet_transactions.push({ user_id: 'creator', amount: 8.5, currency: 'USD', reference_id: 'pi_1' });
  await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client);
  assertCreditedOnce(db);
});

for (const status of ['requires_payment_method', 'canceled', 'processing', 'requires_capture']) {
  test(`payment status ${status}: no credit`, async () => {
    const db = fakeRequestRoomDb();
    const result = await finalizeRequestRoomFromSucceededPaymentIntent(makePi({ status, amount_received: 0 }), db.client);
    assert.equal(result.ok, false);
    assertNothingRecorded(db);
  });
}

for (const [name, wrong] of Object.entries({
  'amount received differs from the amount charged': { amount_received: 500 },
  'nothing received': { amount_received: 0 },
  'currency is not USD': { currency: 'ngn' },
})) {
  test(`${name}: held for a person, then the correct event credits once`, async () => {
    const db = fakeRequestRoomDb();
    const result = await finalizeRequestRoomFromSucceededPaymentIntent(makePi(wrong), db.client);
    assert.equal(result.ok, false);
    assert.equal(result.retry, false);
    assertNothingRecorded(db);
    assert.equal(db.tables.tip_finalize_failures.length, 1);
    await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client);
    assertCreditedOnce(db);
  });
}

// Refunds do not take money back from Request Room creators today (tips are the same). This
// pins what a refund does now: no second credit, and a late webhook after it adds nothing.
test('refund after credit: still exactly one credit and one revenue row', async () => {
  const db = fakeRequestRoomDb();
  Object.assign(db.tables, { content_purchases: [] });
  await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client);
  const charge = { id: 'ch_1', payment_intent: 'pi_1', refunded: true } as unknown as Stripe.Charge;
  assert.equal(await refundContentSale(db.client, charge), 'not_a_content_sale');
  await finalizeRequestRoomFromSucceededPaymentIntent(makePi(), db.client);
  assertCreditedOnce(db);
});

test('the fee matches the tip formula to the cent', async () => {
  for (const [gross, earnings] of [[100, 0.85], [150, 1.28], [430, 3.66], [999, 8.49]]) {
    const db = fakeRequestRoomDb();
    await finalizeRequestRoomFromSucceededPaymentIntent(makePi({ amount: gross, amount_received: gross }), db.client);
    const tip = gross / 100;
    const tipFee = Math.round(tip * 0.15 * 100) / 100;
    assert.equal(db.tables.wallet_transactions[0].amount, earnings);
    assert.equal(earnings, Math.round((tip - tipFee) * 100) / 100);
  }
});
