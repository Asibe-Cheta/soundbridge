'use client';

import React from 'react';
import {
  formatMinor,
  netIncomeLabel,
  type IncomeStatement,
  type MoneyByCurrency,
} from '@/src/lib/financial-statements';
import type { AdminStyles } from './styles';

const EXPLAINERS = {
  gross:
    "The total amount of money that moved through SoundBridge this period, across tips, ticket sales, audio sales and gig bookings. This is not SoundBridge's revenue, most of it belongs to creators. It shows how much activity the platform is generating.",
  revenue:
    "The money SoundBridge actually earns: SoundBridge's 15% share of tips, ticket sales, audio sales and gig bookings, plus all subscription payments, which are fully SoundBridge's own.",
  owed:
    'The remaining 85% from tips, ticket sales, audio sales and gig bookings. This money belongs to creators and is paid out to them. It is a debt SoundBridge owes, not a cost or an expense.',
  processing:
    "What Stripe charges to move this money. This is SoundBridge's real cost of doing business on each transaction.",
  grossProfit:
    "SoundBridge Revenue minus Payment Processing Costs. What's left before paying for everything else the business needs, like hosting, tools and marketing.",
  expenses: 'Everything else it costs to run SoundBridge: hosting, software, marketing, legal, and so on.',
  net: 'Gross Profit minus Operating Expenses. The real answer to whether the business made or lost money this period.',
};

function formatTrackingStart(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function IncomeStatementSection({
  statement,
  periodLabel,
  styles,
}: {
  statement: IncomeStatement;
  periodLabel: string;
  styles: AdminStyles;
}) {
  const { text, muted, card, border, rowBorder, headBg } = styles;
  const currencies = statement.currencies;
  const netLabel = netIncomeLabel(statement.net_income);

  const cells = (amounts: MoneyByCurrency, opts: { bold?: boolean; netAbsolute?: boolean } = {}) =>
    currencies.map((c) => {
      const v = amounts[c] ?? 0;
      // Under a "Net Loss" heading the loss is shown as a plain positive number.
      const shown = opts.netAbsolute ? Math.abs(v) : v;
      return (
        <td key={c} className={`px-4 py-3 text-right align-top whitespace-nowrap ${text} ${opts.bold ? 'font-bold' : 'font-medium'}`}>
          {formatMinor(shown, c)}
        </td>
      );
    });

  const mainRow = (
    key: string,
    label: string,
    explainer: string,
    amounts: MoneyByCurrency,
    opts: { bold?: boolean; netAbsolute?: boolean; note?: React.ReactNode } = {},
  ) => (
    <tr key={key} className={rowBorder}>
      <td className="px-4 py-3 align-top">
        <div className={`${text} ${opts.bold ? 'font-bold' : 'font-medium'}`}>{label}</div>
        <p className={`text-xs mt-1 max-w-xl ${muted}`}>{explainer}</p>
        {opts.note}
      </td>
      {cells(amounts, opts)}
    </tr>
  );

  const subRow = (key: string, label: string, amounts: MoneyByCurrency) => (
    <tr key={key}>
      <td className={`pl-8 pr-4 py-1 text-xs ${muted}`}>{label}</td>
      {currencies.map((c) => (
        <td key={c} className={`px-4 py-1 text-right text-xs whitespace-nowrap ${muted}`}>
          {formatMinor(amounts[c] ?? 0, c)}
        </td>
      ))}
    </tr>
  );

  const fees = statement.processing_fees;
  const processingNote = (
    <div className={`text-xs mt-2 max-w-xl ${muted}`}>
      {fees.period_includes_untracked_dates && (
        <p>
          Stripe fees have only been recorded since {formatTrackingStart(fees.tracking_start)}. Payments before that date
          show no fee, so for this period this figure is lower than the real cost.
        </p>
      )}
      {fees.payments_without_fee > 0 && (
        <p className="mt-1">
          {fees.payments_without_fee} payment{fees.payments_without_fee === 1 ? '' : 's'} in this period{' '}
          {fees.payments_without_fee === 1 ? 'has' : 'have'} no fee recorded. New payments get their fee within about 15
          minutes. App Store and Google Play fees on mobile subscriptions are not included.
        </p>
      )}
    </div>
  );

  return (
    <div className={`mt-8 rounded-lg border overflow-hidden ${card}`}>
      <div className={`px-4 py-3 border-b ${border}`}>
        <h2 className={`font-semibold ${text}`}>Income Statement</h2>
        <p className={`text-xs ${muted}`}>
          {periodLabel}. Each currency is shown in its own column. Amounts are not converted or added together.
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className={headBg}>
            <tr>
              <th className={`text-left px-4 py-2 ${muted}`}>Line</th>
              {currencies.map((c) => (
                <th key={c} className={`text-right px-4 py-2 ${muted}`}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {mainRow('gross', 'Gross Transaction Volume', EXPLAINERS.gross, statement.gross_transaction_volume)}
            {mainRow('revenue', 'SoundBridge Revenue', EXPLAINERS.revenue, statement.soundbridge_revenue)}
            {subRow('revenue-fees', '15% share of marketplace payments', statement.marketplace_fees)}
            {subRow('revenue-subs', 'Subscriptions', statement.subscription_revenue)}
            {mainRow('owed', 'Amounts Owed to Creators', EXPLAINERS.owed, statement.amounts_owed_to_creators)}
            {mainRow('processing', 'Payment Processing Costs', EXPLAINERS.processing, statement.payment_processing_costs, {
              note: processingNote,
            })}
            {mainRow('gross-profit', 'Gross Profit', EXPLAINERS.grossProfit, statement.gross_profit, { bold: true })}
            {mainRow('expenses', 'Operating Expenses', EXPLAINERS.expenses, statement.operating_expenses, {
              note:
                statement.operating_expenses_by_category.length === 0 ? (
                  <p className={`text-xs mt-2 ${muted}`}>No operating expenses entered for this period yet.</p>
                ) : undefined,
            })}
            {statement.operating_expenses_by_category.map((row) => subRow(`exp-${row.category}`, row.label, row.amounts))}
            {mainRow('net', netLabel, EXPLAINERS.net, statement.net_income, {
              bold: true,
              netAbsolute: netLabel === 'Net Loss',
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
