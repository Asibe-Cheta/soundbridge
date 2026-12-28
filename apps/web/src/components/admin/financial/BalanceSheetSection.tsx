'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import { formatMinor, orderCurrencies, type BalanceSheet, type MoneyByCurrency } from '@/src/lib/financial-statements';
import { PRIMARY_BUTTON, SECONDARY_BUTTON, SMALL_BUTTON, type AdminStyles } from './styles';

const EXPLAINER =
  'A snapshot of what SoundBridge holds and owes right now, not for a specific period. Cash and balances are what SoundBridge has. Amounts owed to creators is a debt SoundBridge owes them, money that passed through the platform but belongs to them, not SoundBridge.';

const FINCRA_CURRENCIES = ['NGN', 'USD', 'GBP'];

function amounts(m: MoneyByCurrency | null | undefined): string {
  const codes = orderCurrencies(Object.keys(m ?? {}));
  if (!m || codes.length === 0) return formatMinor(0, 'GBP');
  return codes.map((c) => formatMinor(m[c], c)).join(' and ');
}

function formatDay(iso: string | null): string {
  if (!iso) return 'never';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function BalanceSheetSection({ styles }: { styles: AdminStyles }) {
  const { text, muted, card, border, rowBorder, input } = styles;
  const [sheet, setSheet] = useState<BalanceSheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editingFincra, setEditingFincra] = useState(false);
  const [fincraAmount, setFincraAmount] = useState('');
  const [fincraCurrency, setFincraCurrency] = useState('NGN');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetchWithSupabaseAuth('/api/admin/financial-statements/balance-sheet');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to load the balance sheet');
      setSheet(body.balance_sheet);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load the balance sheet');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const saveFincra = async (e: React.FormEvent) => {
    e.preventDefault();
    const amount = Number(fincraAmount.replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount < 0) {
      setError('Enter the Fincra balance as a number, for example 250000.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/solvency/fincra-balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount, currency: fincraCurrency }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Failed to save the Fincra balance');
      setEditingFincra(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the Fincra balance');
    } finally {
      setSaving(false);
    }
  };

  const row = (label: string, value: React.ReactNode, note?: React.ReactNode, bold = false) => (
    <tr className={rowBorder}>
      <td className="px-4 py-3 align-top">
        <div className={`${text} ${bold ? 'font-bold' : 'font-medium'}`}>{label}</div>
        {note && <div className={`text-xs mt-1 max-w-xl ${muted}`}>{note}</div>}
      </td>
      <td className={`px-4 py-3 text-right align-top whitespace-nowrap ${text} ${bold ? 'font-bold' : 'font-medium'}`}>
        {value}
      </td>
    </tr>
  );

  const fincra = sheet?.cash.fincra ?? null;
  const owed = sheet?.owed_to_creators;
  const internalCodes = Object.keys(owed?.internal_accounts_excluded ?? {});

  return (
    <div className={`mt-8 rounded-lg border overflow-hidden ${card}`}>
      <div className={`px-4 py-3 border-b flex justify-between items-start gap-4 ${border}`}>
        <div>
          <h2 className={`font-semibold ${text}`}>Balance Sheet (as of today)</h2>
          <p className={`text-xs mt-1 max-w-2xl ${muted}`}>{EXPLAINER}</p>
        </div>
        <button type="button" onClick={load} disabled={loading} className={SMALL_BUTTON}>
          Refresh
        </button>
      </div>

      {error && <div className="mx-4 mt-4 p-3 bg-red-900/30 border border-red-500 rounded-lg text-red-300 text-sm">{error}</div>}
      {loading && !sheet && <p className={`px-4 py-6 ${muted}`}>Loading...</p>}

      {sheet && owed && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <tbody>
              <tr>
                <td colSpan={2} className={`px-4 pt-4 pb-1 text-xs font-semibold uppercase tracking-wide ${muted}`}>
                  Cash and balances held
                </td>
              </tr>
              {row(
                'Stripe balance',
                sheet.cash.stripe ? amounts(sheet.cash.stripe) : 'Not available',
                sheet.cash.stripe_error ?? 'Read live from Stripe: available plus pending.',
              )}
              {row(
                'Fincra balance (manually entered)',
                fincra ? formatMinor(fincra.amount, fincra.currency) : 'Not entered yet',
                <>
                  <p>
                    Entered by hand, last updated {formatDay(fincra?.updated_at ?? null)}. Update it after every Fincra
                    top-up. The daily solvency check uses the same figure.
                  </p>
                  {editingFincra ? (
                    <form onSubmit={saveFincra} className="mt-2 flex flex-wrap gap-2 items-end">
                      <input
                        type="text"
                        inputMode="decimal"
                        value={fincraAmount}
                        onChange={(e) => setFincraAmount(e.target.value)}
                        placeholder="Amount"
                        className={`${input} w-36`}
                      />
                      <select value={fincraCurrency} onChange={(e) => setFincraCurrency(e.target.value)} className={input}>
                        {FINCRA_CURRENCIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <button type="submit" disabled={saving} className={PRIMARY_BUTTON}>
                        Save
                      </button>
                      <button type="button" onClick={() => setEditingFincra(false)} className={SECONDARY_BUTTON}>
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setFincraAmount(fincra ? String(fincra.amount / 100) : '');
                        setFincraCurrency(fincra?.currency ?? 'NGN');
                        setEditingFincra(true);
                      }}
                      className={`mt-2 ${SMALL_BUTTON}`}
                    >
                      Update Fincra balance
                    </button>
                  )}
                </>,
              )}
              {row('Total cash and balances', amounts(sheet.cash.total), undefined, true)}

              <tr>
                <td colSpan={2} className={`px-4 pt-6 pb-1 text-xs font-semibold uppercase tracking-wide ${muted}`}>
                  Amounts owed to creators (running total, not yet paid out)
                </td>
              </tr>
              {row(
                'Creator wallet balances',
                amounts(owed.wallet_balances),
                <p>
                  What creators can withdraw right now, from their wallets. This already takes away every completed
                  payout, so it is the money SoundBridge still owes them.
                  {internalCodes.length > 0 && (
                    <> SoundBridge team and test accounts are left out ({amounts(owed.internal_accounts_excluded)}).</>
                  )}
                </p>,
                true,
              )}
              {row(
                'For comparison: all creator shares ever recorded, minus completed payouts',
                amounts(owed.comparison.difference),
                <p>
                  {amounts(owed.comparison.all_time_creator_share)} recorded as creator shares, minus{' '}
                  {amounts(owed.comparison.paid_out)} paid out. This differs from the wallet balances because many
                  payments go straight to the creator&apos;s own Stripe account at the time of payment, and those never
                  pass through a SoundBridge wallet or payout. Fincra payouts in naira cannot be set against dollar
                  shares.
                </p>,
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
