import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import { fakeContentSalesDb } from './helpers/fake-content-sales-db';

// Push notifications build their own client. Point it at a closed local port, never a real project.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
const saleModule = import('@/src/lib/content-sale');
const finalizeModule = import('@/src/lib/content-purchase-finalize');

const buyer = { id: 'buyer', user_metadata: {} } as unknown as User;
const payment = (id = 'pi_1', over: Record<string, unknown> = {}, metadata: Record<string, string> = {}) =>
  ({
    id,
    amount: 200,
    currency: 'usd',
    metadata: {
      buyer_id: 'buyer', creator_id: 'creator', content_id: 't1', content_type: 'track',
      platform_fee_amount: '30', creator_payout_amount: '170', ...metadata,
    },
    ...over,
  }) as unknown as Stripe.PaymentIntent;
const chargeFor = (pi: string, refunded = true) =>
  ({ id: `ch_${pi}`, payment_intent: pi, refunded }) as unknown as Stripe.Charge;

async function webhook(db: SupabaseClient, pi: Stripe.PaymentIntent) {
  const { contentSaleFromPaymentIntent, recordContentSale } = await saleModule;
  return recordContentSale(db, contentSaleFromPaymentIntent(pi)!, 'card');
}
async function browser(db: SupabaseClient, pi: Stripe.PaymentIntent, user = buyer) {
  return (await finalizeModule).finalizeContentPurchaseFromPaymentIntent(db, user, pi, db);
}
async function refund(db: SupabaseClient, charge: Stripe.Charge) {
  return (await saleModule).refundContentSale(db, charge);
}

function assertOneSale(db: ReturnType<typeof fakeContentSalesDb>) {
  assert.equal(db.tables.content_purchases.length, 1);
  assert.equal(db.tables.content_purchases[0].status, 'completed');
  assert.equal(db.balance('creator'), 1.7);
  assert.equal(db.balance('buyer'), 0);
  assert.equal(db.feeCents(), 30);
  assert.equal(db.tables.platform_revenue.length, 1);
  assert.equal(db.tables.audio_tracks[0].total_sales_count, 1);
  assert.equal(db.tables.audio_tracks[0].total_revenue, 2);
}

test('browser only, webhook only: creator credited and fee recorded either way', async () => {
  for (const record of [browser, webhook]) {
    const db = fakeContentSalesDb();
    await record(db.client, payment());
    assertOneSale(db);
  }
});

test('both at once, in either order: one sale, and the buyer always sees success', async () => {
  for (const webhookFirst of [true, false]) {
    const db = fakeContentSalesDb();
    const calls = webhookFirst
      ? [webhook(db.client, payment()), browser(db.client, payment())]
      : [browser(db.client, payment()), webhook(db.client, payment())];
    const results = await Promise.all(calls);
    const fromBrowser = results[webhookFirst ? 1 : 0] as { ok: boolean };
    assert.equal(fromBrowser.ok, true);
    assertOneSale(db);
  }
});

test('one after the other, and repeated webhooks: nothing is counted twice', async () => {
  const db = fakeContentSalesDb();
  await webhook(db.client, payment());
  const result = await browser(db.client, payment());
  assert.deepEqual([result.ok, 'alreadyCompleted' in result && result.alreadyCompleted], [true, true]);
  await webhook(db.client, payment());
  assertOneSale(db);
});

test('payments from the in-app card route, without the older metadata keys, credit the full share', async () => {
  const { contentSaleFromPaymentIntent } = await saleModule;
  assert.equal(contentSaleFromPaymentIntent(payment())!.creatorEarnings, 1.7);
  const older = payment('pi_1', {}, { platform_fee: '0.30', creator_earnings: '1.70' });
  delete older.metadata.platform_fee_amount;
  delete older.metadata.creator_payout_amount;
  assert.equal(contentSaleFromPaymentIntent(older)!.creatorEarnings, 1.7);
  const bare = payment();
  delete bare.metadata.platform_fee_amount;
  delete bare.metadata.creator_payout_amount;
  assert.equal(contentSaleFromPaymentIntent(bare)!.creatorEarnings, 1.7);
});

test('a creator already paid through their own Stripe account is not also credited', async () => {
  const db = fakeContentSalesDb();
  await webhook(db.client, payment('pi_1', { transfer_data: { destination: 'acct_1' } }));
  assert.equal(db.balance('creator'), 0);
  assert.equal(db.feeCents(), 30);
  assert.equal(await refund(db.client, chargeFor('pi_1')), 'refunded');
  assert.equal(db.balance('creator'), 0);
});

test('a wallet hiccup is retried', async () => {
  const db = fakeContentSalesDb({ wallet: 1 });
  await webhook(db.client, payment());
  assertOneSale(db);
});

test('full refund: creator gives back the credit, buyer wallet untouched, access and fee removed', async () => {
  const db = fakeContentSalesDb();
  await webhook(db.client, payment());
  const results = await Promise.all([refund(db.client, chargeFor('pi_1')), refund(db.client, chargeFor('pi_1'))]);
  assert.deepEqual(results.sort(), ['already_refunded', 'refunded']);
  assert.equal(await refund(db.client, chargeFor('pi_1')), 'already_refunded');
  assert.equal(db.tables.content_purchases[0].status, 'refunded');
  assert.equal(db.balance('creator'), 0);
  assert.equal(db.balance('buyer'), 0);
  assert.equal(db.feeCents(), 0);
  assert.equal(db.tables.audio_tracks[0].total_sales_count, 0);
  assert.equal(db.tables.audio_tracks[0].total_revenue, 0);
});

test('a refund that cannot reach the wallet throws, and the retry completes it once', async () => {
  const failures = { wallet: 0 };
  const db = fakeContentSalesDb(failures);
  await webhook(db.client, payment());
  failures.wallet = 1;
  await assert.rejects(refund(db.client, chargeFor('pi_1')));
  assert.equal(db.tables.content_purchases[0].status, 'completed');
  assert.equal(await refund(db.client, chargeFor('pi_1')), 'refunded');
  assert.equal(db.balance('creator'), 0);
});

test('partial refunds and refunds of other payments change nothing', async () => {
  const db = fakeContentSalesDb();
  await webhook(db.client, payment());
  assert.equal(await refund(db.client, chargeFor('pi_1', false)), 'partial_ignored');
  assert.equal(await refund(db.client, chargeFor('pi_ticket')), 'not_a_content_sale');
  assertOneSale(db);
});

test('a refunded buyer can buy again, but cannot reuse a refunded payment', async () => {
  const db = fakeContentSalesDb();
  await webhook(db.client, payment('pi_1'));
  await refund(db.client, chargeFor('pi_1'));
  assert.equal((await browser(db.client, payment('pi_1'))).ok, false);

  assert.equal((await browser(db.client, payment('pi_2'))).ok, true);
  assert.equal(db.tables.content_purchases[0].transaction_id, 'pi_2');
  assert.equal(db.balance('creator'), 1.7);

  await refund(db.client, chargeFor('pi_2'));
  assert.equal((await browser(db.client, payment('pi_1'))).ok, false);
  assert.equal((await browser(db.client, payment('pi_3', { latest_charge: { refunded: true } }))).ok, false);
  assert.equal(db.tables.content_purchases[0].status, 'refunded');
  assert.equal(db.balance('creator'), 0);
});

test('a second payment for something already owned is reported as a double charge', async () => {
  const db = fakeContentSalesDb();
  await browser(db.client, payment('pi_1'));
  const second = await browser(db.client, payment('pi_2'));
  assert.deepEqual([second.ok, 'status' in second && second.status], [false, 409]);
  assertOneSale(db);
});
