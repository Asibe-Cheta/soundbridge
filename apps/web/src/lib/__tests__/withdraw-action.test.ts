import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import WithdrawAction from '@/src/components/subscription/WithdrawAction';
import { areWithdrawalsPaused } from '@/src/lib/payouts/withdrawals-status';

const KEYS = ['PAYOUTS_PAUSED', 'PAYOUTS_PAUSED_FINCRA', 'PAYOUTS_PAUSED_STRIPE'] as const;
const original = KEYS.map((k) => process.env[k]);
const setFlags = (...values: (string | undefined)[]) =>
  KEYS.forEach((k, i) => {
    if (values[i] === undefined) delete process.env[k];
    else process.env[k] = values[i];
  });
afterEach(() => setFlags(...original));

test('withdrawals are paused unless the main switch and at least one rail are open', () => {
  const cases: [(string | undefined)[], boolean][] = [
    [[undefined, undefined, undefined], true],
    [['true', 'false', 'false'], true],
    [['false', undefined, undefined], true],
    [['false', 'true', 'true'], true],
    [['false', 'false', 'true'], false],
    [['false', 'true', 'false'], false],
    [['false', 'false', 'false'], false],
  ];
  for (const [flags, expected] of cases) {
    setFlags(...flags);
    assert.equal(areWithdrawalsPaused(), expected, JSON.stringify(flags));
  }
});

const render = (withdrawalsPaused?: boolean) =>
  renderToStaticMarkup(React.createElement(WithdrawAction, { withdrawalsPaused }));

test('paused or unknown shows the notice and no link', () => {
  for (const value of [true, undefined]) {
    assert.match(render(value), /Withdrawals are paused/);
    assert.doesNotMatch(render(value), /href/);
  }
});

test('open links to the wallet', () => {
  assert.match(render(false), /href="\/wallet"/);
  assert.match(render(false), /Open wallet/);
});
