import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripeInvoiceSubscriptionId } from '../subscription-revenue';

test('reads the old invoice.subscription field', () => {
  assert.equal(stripeInvoiceSubscriptionId({ id: 'in_1', subscription: 'sub_old' }), 'sub_old');
});

test('reads the basil parent.subscription_details field', () => {
  assert.equal(
    stripeInvoiceSubscriptionId({
      id: 'in_2',
      parent: { subscription_details: { subscription: 'sub_new', metadata: {} } },
    }),
    'sub_new',
  );
});

test('reads an expanded subscription object', () => {
  assert.equal(
    stripeInvoiceSubscriptionId({ id: 'in_3', parent: { subscription_details: { subscription: { id: 'sub_obj' } } } }),
    'sub_obj',
  );
});

test('a one-off invoice has no subscription id', () => {
  assert.equal(stripeInvoiceSubscriptionId({ id: 'in_4', parent: null }), null);
  assert.equal(stripeInvoiceSubscriptionId({ id: 'in_5', subscription: null, parent: { subscription_details: null } }), null);
});
