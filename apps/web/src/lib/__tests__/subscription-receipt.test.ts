import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  receiptBillingCycle,
  receiptDiscount,
  receiptTransactionReference,
} from '../subscription-receipt';

const DAY = 86400;

test('billing cycle: a one-month period is Monthly', () => {
  assert.equal(receiptBillingCycle({ period: { start: 1_767_225_600, end: 1_767_225_600 + 31 * DAY } }), 'Monthly');
});

test('billing cycle: a one-year period is Annual', () => {
  assert.equal(receiptBillingCycle({ period: { start: 1_767_225_600, end: 1_767_225_600 + 365 * DAY } }), 'Annual');
});

test('billing cycle: no line falls back to Monthly', () => {
  assert.equal(receiptBillingCycle(undefined), 'Monthly');
});

test('discount: shows the coupon name and the total discount', () => {
  const invoice = {
    discounts: [{ coupon: { name: 'Launch offer' } }],
    total_discount_amounts: [{ amount: 150 }, { amount: 50 }],
  };
  assert.equal(receiptDiscount(invoice), 'Launch offer - £2.00');
});

test('discount: unexpanded discount ids fall back to the word Discount', () => {
  assert.equal(
    receiptDiscount({ discounts: ['di_1'], total_discount_amounts: [{ amount: 300 }] }),
    'Discount - £3.00'
  );
});

test('discount: none when nothing was taken off', () => {
  assert.equal(receiptDiscount({ discounts: [], total_discount_amounts: [] }), null);
  assert.equal(receiptDiscount({ discounts: [], total_discount_amounts: null }), null);
});

test('transaction reference: the PaymentIntent id from the payments list', () => {
  const invoice = {
    id: 'in_1',
    payments: { data: [{ payment: { payment_intent: 'pi_123' } }] },
  };
  assert.equal(receiptTransactionReference(invoice), 'pi_123');
});

test('transaction reference: falls back to the invoice id', () => {
  assert.equal(receiptTransactionReference({ id: 'in_2' }), 'in_2');
});
