import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePayoutNotReadyReason } from '../payouts/payout-readiness';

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

/**
 * Regression guard: POST /api/admin/payouts used to filter unverified
 * Fincra bank accounts out with a `.eq('is_verified', true)` SQL clause
 * before this function ever ran. That filter was removed (it was also
 * silently hiding not-yet-verified Stripe Connect accounts behind a generic
 * "no bank account" error instead of a useful reason), and the route now
 * calls this exact function for the Fincra branch too -- see
 * app/api/admin/payouts/route.ts's `computePayoutNotReadyReason('Fincra', bank)`
 * call right after the bank lookup. These two tests are what prove an
 * unverified Fincra account is still refused, now that the enforcement
 * moved from SQL into this function.
 */
test('Fincra: unverified bank account with no other fields set (shape returned by a query with no is_verified filter) -> still not ready', () => {
  assert.equal(
    computePayoutNotReadyReason('Fincra', { is_verified: false, stripe_account_id: null, stripe_requirements_due: null }),
    'Bank account not verified',
  );
});

test('Fincra: is_verified undefined (e.g. a bank row missing the column in a stale select) -> fails closed, not ready', () => {
  assert.equal(computePayoutNotReadyReason('Fincra', {}), 'Bank account not verified');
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
