import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arePayoutsPaused, isRailPaused, railPausedResponse, payoutsPausedResponse } from '../payouts/payouts-paused';

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const originals: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) {
    originals[key] = process.env[key];
    if (vars[key] === undefined) delete process.env[key];
    else process.env[key] = vars[key];
  }
  try {
    return fn();
  } finally {
    for (const key of Object.keys(originals)) {
      if (originals[key] === undefined) delete process.env[key];
      else process.env[key] = originals[key];
    }
  }
}

test('arePayoutsPaused defaults to paused when PAYOUTS_PAUSED is unset', () => {
  withEnv({ PAYOUTS_PAUSED: undefined }, () => {
    assert.equal(arePayoutsPaused(), true);
  });
});

test('arePayoutsPaused is only unpaused by the literal string "false"', () => {
  withEnv({ PAYOUTS_PAUSED: 'FALSE' }, () => assert.equal(arePayoutsPaused(), true));
  withEnv({ PAYOUTS_PAUSED: '0' }, () => assert.equal(arePayoutsPaused(), true));
  withEnv({ PAYOUTS_PAUSED: 'false' }, () => assert.equal(arePayoutsPaused(), false));
});

test('isRailPaused defaults each rail to paused independently when its own var is unset', () => {
  withEnv({ PAYOUTS_PAUSED_FINCRA: undefined, PAYOUTS_PAUSED_STRIPE: undefined }, () => {
    assert.equal(isRailPaused('fincra'), true);
    assert.equal(isRailPaused('stripe'), true);
  });
});

test('isRailPaused lets one rail open while the other stays paused', () => {
  withEnv({ PAYOUTS_PAUSED_FINCRA: 'false', PAYOUTS_PAUSED_STRIPE: undefined }, () => {
    assert.equal(isRailPaused('fincra'), false);
    assert.equal(isRailPaused('stripe'), true);
  });
  withEnv({ PAYOUTS_PAUSED_FINCRA: undefined, PAYOUTS_PAUSED_STRIPE: 'false' }, () => {
    assert.equal(isRailPaused('fincra'), true);
    assert.equal(isRailPaused('stripe'), false);
  });
});

test('isRailPaused is unaffected by the old blanket PAYOUTS_PAUSED var', () => {
  withEnv({ PAYOUTS_PAUSED: 'false', PAYOUTS_PAUSED_FINCRA: undefined, PAYOUTS_PAUSED_STRIPE: undefined }, () => {
    assert.equal(isRailPaused('fincra'), true);
    assert.equal(isRailPaused('stripe'), true);
  });
});

test('railPausedResponse returns 503 and names the paused rail', async () => {
  const fincraRes = railPausedResponse('fincra');
  assert.equal(fincraRes.status, 503);
  const fincraBody = await fincraRes.json();
  assert.equal(fincraBody.success, false);
  assert.match(fincraBody.error, /Fincra/);

  const stripeRes = railPausedResponse('stripe');
  const stripeBody = await stripeRes.json();
  assert.match(stripeBody.error, /Stripe/);
});

test('payoutsPausedResponse (the original blanket switch) is untouched -- still 503', async () => {
  const res = payoutsPausedResponse();
  assert.equal(res.status, 503);
});
