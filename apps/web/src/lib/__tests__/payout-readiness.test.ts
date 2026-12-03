import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePayoutNotReadyReason, resolveTipDestinationStripeAccountId } from '../payouts/payout-readiness';

test('no bank account at all -> not ready, regardless of rail', () => {
  assert.equal(computePayoutNotReadyReason('Fincra', null), 'No bank account on file');
  assert.equal(computePayoutNotReadyReason('Stripe Connect', null), 'No bank account on file');
});

test('Fincra: verified bank account -> ready', () => {
  assert.equal(computePayoutNotReadyReason('Fincra', { is_verified: true }), null);
});

test('Fincra: unverified bank account -> not ready', () => {
  assert.equal(computePayoutNotReadyReason('Fincra', { is_verified: false }), 'Bank account not verified');
});

test('Stripe: no stripe_account_id -> not ready, even if is_verified is somehow true', () => {
  assert.equal(
    computePayoutNotReadyReason('Stripe Connect', { is_verified: true, stripe_account_id: null }),
    'Stripe Connect account not created',
  );
});

test('Stripe: account exists but not verified, with no requirements listed -> generic message', () => {
  assert.equal(
    computePayoutNotReadyReason('Stripe Connect', { stripe_account_id: 'acct_123', is_verified: false, stripe_requirements_due: [] }),
    'Stripe verification incomplete',
  );
});

test('Stripe: account exists but not verified, with requirements listed -> names them', () => {
  assert.equal(
    computePayoutNotReadyReason('Stripe Connect', {
      stripe_account_id: 'acct_123',
      is_verified: false,
      stripe_requirements_due: ['individual.verification.document', 'external_account'],
    }),
    'Stripe verification incomplete: individual.verification.document, external_account',
  );
});

test('Stripe: account exists and verified -> ready', () => {
  assert.equal(
    computePayoutNotReadyReason('Stripe Connect', { stripe_account_id: 'acct_123', is_verified: true }),
    null,
  );
});

// resolveTipDestinationStripeAccountId: used by create-tip to decide whether
// to take the destination-charge branch (pay the creator directly) or fall
// back to a platform charge + wallet credit.

test('resolveTipDestinationStripeAccountId: no bank row -> undefined (fall back to platform charge)', () => {
  assert.equal(resolveTipDestinationStripeAccountId(null), undefined);
});

test('resolveTipDestinationStripeAccountId: stripe_account_id set but not verified -> undefined', () => {
  assert.equal(
    resolveTipDestinationStripeAccountId({ stripe_account_id: 'acct_123', is_verified: false }),
    undefined,
  );
});

test('resolveTipDestinationStripeAccountId: stripe_account_id set, verified, but requirements still due -> undefined', () => {
  assert.equal(
    resolveTipDestinationStripeAccountId({
      stripe_account_id: 'acct_123',
      is_verified: false,
      stripe_requirements_due: ['external_account'],
    }),
    undefined,
  );
});

test('resolveTipDestinationStripeAccountId: verified and ready -> returns the stripe_account_id', () => {
  assert.equal(
    resolveTipDestinationStripeAccountId({ stripe_account_id: 'acct_123', is_verified: true }),
    'acct_123',
  );
});

test('resolveTipDestinationStripeAccountId: no stripe_account_id at all -> undefined', () => {
  assert.equal(
    resolveTipDestinationStripeAccountId({ stripe_account_id: null, is_verified: true }),
    undefined,
  );
});
