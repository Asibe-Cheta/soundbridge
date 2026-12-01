import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POST as createPayoutPOST } from '../../../app/api/payouts/create/route';
import { POST as createStripePayoutPOST } from '../../../app/api/stripe/connect/create-payout/route';

// Both routes must be permanently retired -- a fixed response regardless of
// PAYOUTS_PAUSED/PAYOUTS_PAUSED_STRIPE/PAYOUTS_PAUSED_FINCRA, so flipping any
// pause flag back to 'false' can never reopen them.

test('POST /api/payouts/create always returns 410, even with every pause flag set to "false"', async () => {
  process.env.PAYOUTS_PAUSED = 'false';
  process.env.PAYOUTS_PAUSED_FINCRA = 'false';
  process.env.PAYOUTS_PAUSED_STRIPE = 'false';
  try {
    const res = await createPayoutPOST();
    assert.equal(res.status, 410);
    const body = await res.json();
    assert.match(body.error, /retired/i);
  } finally {
    delete process.env.PAYOUTS_PAUSED;
    delete process.env.PAYOUTS_PAUSED_FINCRA;
    delete process.env.PAYOUTS_PAUSED_STRIPE;
  }
});

test('POST /api/stripe/connect/create-payout always returns 410, even with every pause flag set to "false"', async () => {
  process.env.PAYOUTS_PAUSED = 'false';
  process.env.PAYOUTS_PAUSED_FINCRA = 'false';
  process.env.PAYOUTS_PAUSED_STRIPE = 'false';
  try {
    const res = await createStripePayoutPOST();
    assert.equal(res.status, 410);
    const body = await res.json();
    assert.match(body.error, /retired/i);
  } finally {
    delete process.env.PAYOUTS_PAUSED;
    delete process.env.PAYOUTS_PAUSED_FINCRA;
    delete process.env.PAYOUTS_PAUSED_STRIPE;
  }
});
