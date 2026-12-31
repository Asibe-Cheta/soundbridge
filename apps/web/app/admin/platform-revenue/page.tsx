'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ProtectedRoute from '@/src/components/auth/ProtectedRoute';
import { useTheme } from '@/src/contexts/ThemeContext';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import {
  CHARGE_TYPE_LABELS,
  type CurrencyTotals,
  type PlatformRevenueReport,
} from '@/src/lib/platform-revenue-admin';
import { orderCurrencies } from '@/src/lib/financial-statements';
import { Download, RefreshCw, TrendingUp, DollarSign, PieChart, ArrowRight } from 'lucide-react';
import { ProfilePreviewModal, type ProfilePreviewData } from '@/src/components/admin/ProfilePreviewModal';
import { FinancialStatements } from '@/src/components/admin/financial/FinancialStatements';

type PeriodKey = '7d' | '30d' | 'month' | 'year' | 'custom';

const PERIOD_OPTIONS: { value: PeriodKey; label: string }[] = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'month', label: 'This month' },
  { value: 'year', label: 'This year' },
  { value: 'custom', label: 'Custom range' },
];

function money(n: number, currency = 'USD') {
  const c = (currency || 'USD').toUpperCase();
  const symbols: Record<string, string> = { GBP: '£', USD: '$', EUR: '€', NGN: '₦' };
  const body = n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return symbols[c] ? `${symbols[c]}${body}` : `${body} ${c}`;
}

type TotalField = 'gross_total' | 'platform_fee_total' | 'creator_payout_total';

/** One amount per currency, never added across currencies, e.g. "£12.00 and $30.00". */
function moneyByCurrency(byCurrency: Record<string, CurrencyTotals>, field: TotalField) {
  const codes = orderCurrencies(Object.keys(byCurrency));
  if (codes.length === 0) return money(0, 'GBP');
  return codes.map((c) => money(byCurrency[c][field], c)).join(' and ');
}

function formatDate(iso: string) {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export default function AdminPlatformRevenuePage() {
  const { theme } = useTheme();
  const dark = theme === 'dark';
  const card = dark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200';
  const text = dark ? 'text-white' : 'text-gray-900';
  const muted = dark ? 'text-gray-400' : 'text-gray-600';

  const [period, setPeriod] = useState<PeriodKey>('30d');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [useYear, setUseYear] = useState(false);
  const [report, setReport] = useState<PlatformRevenueReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [txPage, setTxPage] = useState(0);
  const [tipsPage, setTipsPage] = useState(0);
  const [previewProfile, setPreviewProfile] = useState<ProfilePreviewData | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const txPageSize = 25;
  const tipsPageSize = 25;

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    if (useYear && year) {
      p.set('year', year);
    } else if (period === 'custom') {
      p.set('period', 'custom');
      if (fromDate) p.set('from', fromDate);
      if (toDate) p.set('to', toDate);
    } else {
      p.set('period', period);
    }
    return p.toString();
  }, [period, fromDate, toDate, year, useYear]);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await fetchWithSupabaseAuth(`/api/admin/platform-revenue?${queryString}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Failed to load revenue report');
      }
      setReport(await res.json());
      setTxPage(0);
      setTipsPage(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = async () => {
    const res = await fetchWithSupabaseAuth(`/api/admin/platform-revenue?${queryString}&export=csv`);
    if (!res.ok) {
      alert('CSV export failed');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `platform-revenue-${period}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const allTxs = report?.transactions ?? [];
  const txs = categoryFilter === 'all' ? allTxs : allTxs.filter((t) => t.category === categoryFilter);
  const txSlice = txs.slice(txPage * txPageSize, (txPage + 1) * txPageSize);
  const txPages = Math.max(1, Math.ceil(txs.length / txPageSize));

  // Tips detail only applies to tip-type categories — hidden entirely once the filter
  // picks a non-tip category (event tickets, gigs, etc.), filtered to just one source
  // (registered-user tips vs the public tip room) when picking either of those two.
  const showTipsSection = categoryFilter === 'all' || categoryFilter === 'tip' || categoryFilter === 'tip_room';
  const allTips = report?.tips ?? [];
  const tips = categoryFilter === 'tip' || categoryFilter === 'tip_room'
    ? allTips.filter((t) => t.source === categoryFilter)
    : allTips;
  const tipsSlice = tips.slice(tipsPage * tipsPageSize, (tipsPage + 1) * tipsPageSize);
  const tipsPages = Math.max(1, Math.ceil(tips.length / tipsPageSize));

  return (
    <ProtectedRoute>
      <div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div>
            <h1 className={`text-2xl font-bold ${text}`}>Platform revenue</h1>
            <p className={`mt-1 text-sm ${muted}`}>
              Gross volume (fan payments) and SoundBridge&apos;s 15% platform fees by category. Data from{' '}
              <code className="text-xs">platform_revenue</code> (recorded at payment time).
            </p>
          </div>

          <div>
            <div className={`mt-6 p-4 rounded-lg border ${card} flex flex-wrap gap-4 items-end`}>
              <div>
                <label className={`block text-xs mb-1 ${muted}`}>Period</label>
                <select
                  value={useYear ? 'year-picker' : period}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'year-picker') {
                      setUseYear(true);
                    } else {
                      setUseYear(false);
                      setPeriod(v as PeriodKey);
                    }
                  }}
                  className={`px-3 py-2 rounded-lg border text-sm ${dark ? 'bg-gray-700 border-gray-600 text-white' : 'bg-white border-gray-300'}`}
                >
                  {PERIOD_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                  <option value="year-picker">Specific year…</option>
                </select>
              </div>
              <div>
                <label className={`block text-xs mb-1 ${muted}`}>Category</label>
                <select
                  value={categoryFilter}
                  onChange={(e) => {
                    setCategoryFilter(e.target.value);
                    setTxPage(0);
                    setTipsPage(0);
                  }}
                  className={`px-3 py-2 rounded-lg border text-sm ${dark ? 'bg-gray-700 border-gray-600 text-white' : 'bg-white border-gray-300'}`}
                >
                  <option value="all">All categories</option>
                  {(report?.by_charge_type ?? []).map((row) => (
                    <option key={row.charge_type} value={row.charge_type}>
                      {row.label} ({row.transaction_count})
                    </option>
                  ))}
                </select>
              </div>
              {useYear && (
                <div>
                  <label className={`block text-xs mb-1 ${muted}`}>Year</label>
                  <input
                    type="number"
                    min={2020}
                    max={2100}
                    value={year}
                    onChange={(e) => setYear(e.target.value)}
                    className={`px-3 py-2 rounded-lg border text-sm w-28 ${dark ? 'bg-gray-700 border-gray-600 text-white' : 'bg-white border-gray-300'}`}
                  />
                </div>
              )}
              {period === 'custom' && !useYear && (
                <>
                  <div>
                    <label className={`block text-xs mb-1 ${muted}`}>From</label>
                    <input
                      type="date"
                      value={fromDate}
                      onChange={(e) => setFromDate(e.target.value)}
                      className={`px-3 py-2 rounded-lg border text-sm ${dark ? 'bg-gray-700 border-gray-600 text-white' : 'bg-white border-gray-300'}`}
                    />
                  </div>
                  <div>
                    <label className={`block text-xs mb-1 ${muted}`}>To</label>
                    <input
                      type="date"
                      value={toDate}
                      onChange={(e) => setToDate(e.target.value)}
                      className={`px-3 py-2 rounded-lg border text-sm ${dark ? 'bg-gray-700 border-gray-600 text-white' : 'bg-white border-gray-300'}`}
                    />
                  </div>
                </>
              )}
              <button
                type="button"
                onClick={load}
                disabled={loading}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm flex items-center gap-2 disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                Apply
              </button>
              <button
                type="button"
                onClick={exportCsv}
                disabled={loading || !report}
                className="px-4 py-2 bg-gray-600 text-white rounded-lg hover:bg-gray-700 text-sm flex items-center gap-2 disabled:opacity-50"
              >
                <Download className="h-4 w-4" />
                Export CSV
              </button>
            </div>
            {report?.period?.label && (
              <p className={`mt-2 text-sm ${muted}`}>Showing: {report.period.label}</p>
            )}
          </div>

          {error && (
            <div className="mt-4 p-4 bg-red-900/30 border border-red-500 rounded-lg text-red-300 text-sm">{error}</div>
          )}

          {loading && <p className={`mt-8 ${muted}`}>Loading…</p>}

          {!loading && report && (
            <>
              <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className={`p-5 rounded-lg border ${card}`}>
                  <div className="flex items-center gap-2 text-blue-400 mb-2">
                    <DollarSign className="h-5 w-5" />
                    <span className="text-sm font-medium">Gross volume (all payments)</span>
                  </div>
                  <p className={`text-2xl font-bold ${text}`}>{moneyByCurrency(report.totals.by_currency, 'gross_total')}</p>
                  <p className={`text-xs mt-1 ${muted}`}>
                    {report.totals.transaction_count} transactions — tips, gigs, tickets, audio (before your 15% is
                    taken out of this in accounting)
                  </p>
                </div>
                <div className={`p-5 rounded-lg border ${card}`}>
                  <div className="flex items-center gap-2 text-green-400 mb-2">
                    <TrendingUp className="h-5 w-5" />
                    <span className="text-sm font-medium">Platform revenue (15% fees)</span>
                  </div>
                  <p className={`text-2xl font-bold ${text}`}>{moneyByCurrency(report.totals.by_currency, 'platform_fee_total')}</p>
                  <p className={`text-xs mt-1 ${muted}`}>Realised SoundBridge share in this period</p>
                </div>
                <div className={`p-5 rounded-lg border ${card}`}>
                  <div className="flex items-center gap-2 text-purple-400 mb-2">
                    <PieChart className="h-5 w-5" />
                    <span className="text-sm font-medium">Creator share (85%)</span>
                  </div>
                  <p className={`text-2xl font-bold ${text}`}>{moneyByCurrency(report.totals.by_currency, 'creator_payout_total')}</p>
                  <p className={`text-xs mt-1 ${muted}`}>Credited to creator wallets (booked)</p>
                </div>
              </div>

              <div className={`mt-8 rounded-lg border overflow-hidden ${card}`}>
                <div className={`px-4 py-3 border-b ${dark ? 'border-gray-700' : 'border-gray-200'}`}>
                  <h2 className={`font-semibold ${text}`}>By category</h2>
                  <p className={`text-xs ${muted}`}>
                    Gross = total paid by fans. Platform fee = your 15% cut from that category.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className={dark ? 'bg-gray-900/50' : 'bg-gray-50'}>
                      <tr>
                        <th className={`text-left px-4 py-2 ${muted}`}>Category</th>
                        <th className={`text-right px-4 py-2 ${muted}`}>Transactions</th>
                        <th className={`text-right px-4 py-2 ${muted}`}>Gross volume</th>
                        <th className={`text-right px-4 py-2 ${muted}`}>Platform fee (15%)</th>
                        <th className={`text-right px-4 py-2 ${muted}`}>Creator share (85%)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.by_charge_type.length === 0 ? (
                        <tr>
                          <td colSpan={5} className={`px-4 py-8 text-center ${muted}`}>
                            No transactions in this period
                          </td>
                        </tr>
                      ) : (
                        report.by_charge_type.map((row) => (
                          <tr key={row.charge_type} className={dark ? 'border-t border-gray-700' : 'border-t border-gray-100'}>
                            <td className={`px-4 py-3 font-medium ${text}`}>{row.label}</td>
                            <td className={`px-4 py-3 text-right ${text}`}>{row.transaction_count}</td>
                            <td className={`px-4 py-3 text-right ${text}`}>{moneyByCurrency(row.by_currency, 'gross_total')}</td>
                            <td className="px-4 py-3 text-right text-green-400">{moneyByCurrency(row.by_currency, 'platform_fee_total')}</td>
                            <td className={`px-4 py-3 text-right ${muted}`}>{moneyByCurrency(row.by_currency, 'creator_payout_total')}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {report.by_charge_type.length > 0 && (
                      <tfoot className={dark ? 'bg-gray-900/80' : 'bg-gray-100'}>
                        <tr>
                          <td className={`px-4 py-3 font-bold ${text}`}>Total</td>
                          <td className={`px-4 py-3 text-right font-bold ${text}`}>{report.totals.transaction_count}</td>
                          <td className={`px-4 py-3 text-right font-bold ${text}`}>{moneyByCurrency(report.totals.by_currency, 'gross_total')}</td>
                          <td className="px-4 py-3 text-right font-bold text-green-400">
                            {moneyByCurrency(report.totals.by_currency, 'platform_fee_total')}
                          </td>
                          <td className={`px-4 py-3 text-right font-bold ${muted}`}>
                            {moneyByCurrency(report.totals.by_currency, 'creator_payout_total')}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </div>

              <FinancialStatements queryString={queryString} dark={dark} />

              {showTipsSection && (
              <div className={`mt-8 rounded-lg border overflow-hidden ${card}`}>
                <div className={`px-4 py-3 border-b flex justify-between items-center ${dark ? 'border-gray-700' : 'border-gray-200'}`}>
                  <div>
                    <h2 className={`font-semibold ${text}`}>Tips detail</h2>
                    <p className={`text-xs ${muted}`}>
                      {categoryFilter === 'tip'
                        ? 'Registered-user tips only, this period'
                        : categoryFilter === 'tip_room'
                          ? 'Tip Room (fan-page guest) tips only, this period'
                          : 'Who tipped whom in this period — includes registered users and fan-page guests'}
                    </p>
                  </div>
                  <span className={`text-xs ${muted}`}>
                    Page {tipsPage + 1} of {tipsPages} ({tips.length} tips)
                  </span>
                </div>
                <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead className={`sticky top-0 ${dark ? 'bg-gray-900' : 'bg-gray-50'}`}>
                      <tr>
                        <th className={`text-left px-3 py-2 ${muted}`}>When</th>
                        <th className={`text-left px-3 py-2 ${muted}`}>From (tipper)</th>
                        <th className={`text-left px-3 py-2 w-8 ${muted}`} />
                        <th className={`text-left px-3 py-2 ${muted}`}>To (creator)</th>
                        <th className={`text-right px-3 py-2 ${muted}`}>Gross</th>
                        <th className={`text-right px-3 py-2 ${muted}`}>Platform fee</th>
                        <th className={`text-right px-3 py-2 ${muted}`}>Creator share</th>
                        <th className={`text-left px-3 py-2 ${muted}`}>Cur</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tipsSlice.length === 0 ? (
                        <tr>
                          <td colSpan={8} className={`px-4 py-8 text-center ${muted}`}>
                            No tips in this period
                          </td>
                        </tr>
                      ) : (
                        tipsSlice.map((tip) => (
                          <tr
                            key={tip.id}
                            className={dark ? 'border-t border-gray-700' : 'border-t border-gray-100'}
                          >
                            <td className={`px-3 py-2 whitespace-nowrap ${muted}`}>
                              {formatDate(tip.created_at)}
                            </td>
                            <td className={`px-3 py-2 ${text}`}>
                              {tip.from_username ? (
                                <button
                                  type="button"
                                  className="font-medium text-left hover:underline"
                                  onClick={() =>
                                    setPreviewProfile({
                                      name: tip.from_name,
                                      username: tip.from_username,
                                      avatarUrl: tip.from_avatar_url,
                                      bio: tip.from_bio,
                                      email: tip.from_email,
                                    })
                                  }
                                >
                                  {tip.from_name}
                                </button>
                              ) : (
                                <div className="font-medium">{tip.from_name}</div>
                              )}
                              {tip.from_email && !tip.is_anonymous && (
                                <div className={`text-xs ${muted}`}>{tip.from_email}</div>
                              )}
                              {tip.message && (
                                <div className={`text-xs mt-0.5 italic ${muted}`} title={tip.message}>
                                  “{tip.message.length > 48 ? `${tip.message.slice(0, 48)}…` : tip.message}”
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-center">
                              <ArrowRight className={`h-4 w-4 inline ${muted}`} />
                            </td>
                            <td className={`px-3 py-2 ${text}`}>
                              {tip.to_username ? (
                                <button
                                  type="button"
                                  className="font-medium text-left hover:underline"
                                  onClick={() =>
                                    setPreviewProfile({
                                      name: tip.to_name,
                                      username: tip.to_username,
                                      avatarUrl: tip.to_avatar_url,
                                      bio: tip.to_bio,
                                      email: tip.to_email,
                                    })
                                  }
                                >
                                  {tip.to_name}
                                </button>
                              ) : (
                                <div className="font-medium">{tip.to_name}</div>
                              )}
                              {tip.to_email && <div className={`text-xs ${muted}`}>{tip.to_email}</div>}
                            </td>
                            <td className={`px-3 py-2 text-right ${text}`}>
                              {money(tip.gross_amount, tip.currency)}
                            </td>
                            <td className="px-3 py-2 text-right text-green-400">
                              {money(tip.platform_fee_amount, tip.currency)}
                            </td>
                            <td className={`px-3 py-2 text-right ${muted}`}>
                              {money(tip.creator_payout_amount, tip.currency)}
                            </td>
                            <td className={`px-3 py-2 ${muted}`}>{tip.currency}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {tipsPages > 1 && (
                  <div className={`px-4 py-3 flex gap-2 border-t ${dark ? 'border-gray-700' : 'border-gray-200'}`}>
                    <button
                      type="button"
                      disabled={tipsPage === 0}
                      onClick={() => setTipsPage((p) => p - 1)}
                      className="px-3 py-1 text-sm rounded bg-gray-600 text-white disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={tipsPage >= tipsPages - 1}
                      onClick={() => setTipsPage((p) => p + 1)}
                      className="px-3 py-1 text-sm rounded bg-gray-600 text-white disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
              )}

              <div className={`mt-8 rounded-lg border overflow-hidden ${card}`}>
                <div className={`px-4 py-3 border-b flex justify-between items-center ${dark ? 'border-gray-700' : 'border-gray-200'}`}>
                  <div>
                    <h2 className={`font-semibold ${text}`}>Transaction detail</h2>
                    <p className={`text-xs ${muted}`}>
                      Each row = one payment with date and fee breakdown
                      {categoryFilter !== 'all' && ` — filtered to ${CHARGE_TYPE_LABELS[categoryFilter] ?? categoryFilter}`}
                    </p>
                  </div>
                  <span className={`text-xs ${muted}`}>
                    Page {txPage + 1} of {txPages} ({txs.length} rows)
                  </span>
                </div>
                <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className={`sticky top-0 ${dark ? 'bg-gray-900' : 'bg-gray-50'}`}>
                      <tr>
                        <th className={`text-left px-3 py-2 ${muted}`}>Date</th>
                        <th className={`text-left px-3 py-2 ${muted}`}>Category</th>
                        <th className={`text-right px-3 py-2 ${muted}`}>Gross</th>
                        <th className={`text-right px-3 py-2 ${muted}`}>Fee %</th>
                        <th className={`text-right px-3 py-2 ${muted}`}>Platform fee</th>
                        <th className={`text-right px-3 py-2 ${muted}`}>Creator</th>
                        <th className={`text-left px-3 py-2 ${muted}`}>Cur</th>
                      </tr>
                    </thead>
                    <tbody>
                      {txSlice.map((t) => (
                        <tr key={t.id} className={dark ? 'border-t border-gray-700' : 'border-t border-gray-100'}>
                          <td className={`px-3 py-2 whitespace-nowrap ${muted}`}>{formatDate(t.created_at)}</td>
                          <td className={`px-3 py-2 ${text}`}>{t.label}</td>
                          <td className={`px-3 py-2 text-right ${text}`}>{money(t.gross_display, t.currency)}</td>
                          <td className={`px-3 py-2 text-right ${muted}`}>{t.platform_fee_percent ?? 15}%</td>
                          <td className="px-3 py-2 text-right text-green-400">
                            {money(t.platform_fee_display, t.currency)}
                          </td>
                          <td className={`px-3 py-2 text-right ${muted}`}>
                            {money(t.creator_payout_display, t.currency)}
                          </td>
                          <td className={`px-3 py-2 ${muted}`}>{t.currency}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {txPages > 1 && (
                  <div className={`px-4 py-3 flex gap-2 border-t ${dark ? 'border-gray-700' : 'border-gray-200'}`}>
                    <button
                      type="button"
                      disabled={txPage === 0}
                      onClick={() => setTxPage((p) => p - 1)}
                      className="px-3 py-1 text-sm rounded bg-gray-600 text-white disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={txPage >= txPages - 1}
                      onClick={() => setTxPage((p) => p + 1)}
                      className="px-3 py-1 text-sm rounded bg-gray-600 text-white disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      <ProfilePreviewModal profile={previewProfile} onClose={() => setPreviewProfile(null)} />
    </ProtectedRoute>
  );
}
