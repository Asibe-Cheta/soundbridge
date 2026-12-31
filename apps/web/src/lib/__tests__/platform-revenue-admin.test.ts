import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlatformRevenueReport,
  platformRevenueReportToCsv,
  type PlatformRevenueRow,
} from '../platform-revenue-admin';

const period = {
  preset: '30d' as const,
  from: new Date('2026-12-01T00:00:00.000Z'),
  to: new Date('2026-12-31T23:59:59.999Z'),
  label: 'Last 30 days',
};

function row(id: string, charge_type: string, currency: string, gross: number): PlatformRevenueRow {
  const fee = Math.round(gross * 0.15);
  return {
    id,
    charge_type,
    gross_amount: gross,
    platform_fee_amount: fee,
    platform_fee_percent: 15,
    creator_payout_amount: gross - fee,
    stripe_payment_intent_id: null,
    reference_id: null,
    creator_user_id: null,
    currency,
    created_at: '2026-12-10T10:00:00.000Z',
  };
}

test('period totals are kept apart per currency', () => {
  const report = buildPlatformRevenueReport(
    [row('a', 'tip', 'GBP', 1000), row('b', 'tip', 'usd', 2000), row('c', 'event_ticket', 'GBP', 500)],
    period,
  );
  assert.deepEqual(report.totals.by_currency, {
    GBP: { transaction_count: 2, gross_total: 15, platform_fee_total: 2.25, creator_payout_total: 12.75 },
    USD: { transaction_count: 1, gross_total: 20, platform_fee_total: 3, creator_payout_total: 17 },
  });
});

test('per-currency totals add up exactly in minor units', () => {
  const rows = Array.from({ length: 10 }, (_, i) => row(`r${i}`, 'tip', 'GBP', 10));
  const report = buildPlatformRevenueReport(rows, period);
  assert.equal(report.totals.by_currency.GBP.gross_total, 1);
  assert.equal(report.by_charge_type[0].by_currency.GBP.gross_total, 1);
});

test('category breakdown is still there, with amounts per currency', () => {
  const report = buildPlatformRevenueReport(
    [row('a', 'tip', 'GBP', 1000), row('b', 'tip', 'USD', 2000)],
    period,
  );
  const tips = report.by_charge_type.find((b) => b.charge_type === 'tip');
  assert.ok(tips);
  assert.equal(tips.transaction_count, 2);
  assert.equal(tips.by_currency.GBP.gross_total, 10);
  assert.equal(tips.by_currency.USD.gross_total, 20);
});

test('CSV summaries are per currency and never mix currencies', () => {
  const report = buildPlatformRevenueReport(
    [row('a', 'tip', 'GBP', 1000), row('b', 'tip', 'USD', 2000)],
    period,
  );
  const csv = platformRevenueReportToCsv(report);
  assert.match(csv, /# Summary by category\ncategory,currency,transactions,gross_total,platform_fee_total,creator_payout_total\nTips,GBP,1,10,1.5,8.5\nTips,USD,1,20,3,17\n/);
  assert.match(csv, /# Period totals by currency\ncurrency,transactions,gross_total,platform_fee_total,creator_payout_total\nGBP,1,10,1.5,8.5\nUSD,1,20,3,17$/);
  assert.doesNotMatch(csv, /\n(all|Tips),2,30/);
});

test('an empty period has no currency totals', () => {
  const report = buildPlatformRevenueReport([], period);
  assert.deepEqual(report.totals.by_currency, {});
  assert.equal(report.by_charge_type.length, 0);
});
