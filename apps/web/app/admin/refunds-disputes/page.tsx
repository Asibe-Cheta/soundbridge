'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import ProtectedRoute from '@/src/components/auth/ProtectedRoute';
import { useTheme } from '@/src/contexts/ThemeContext';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';

interface Row {
  id: string;
  payment_id: string;
  kind: 'refund' | 'dispute';
  state: 'open' | 'final' | 'returned';
  amount_minor: number;
  gross_minor: number;
  currency: string;
  provider_fee_minor: number;
  charge_type: string | null;
  creator: string | null;
  wallet_currency: string | null;
  wallet_change: number;
  balance_now: number | null;
  attention: string[];
  handled_at: string | null;
  created_at: string;
}
interface Report {
  attention: number;
  held: number;
  below_zero: { currency: string; wallets: number; owed: number }[];
  total: number;
  page_size: number;
  rows: Row[];
}

const VIEWS = { attention: 'Needs attention', held: 'On hold', all: 'All' } as const;
type View = keyof typeof VIEWS;

const STATUS: Record<Row['kind'], Record<Row['state'], { label: string; color: string }>> = {
  refund: {
    open: { label: 'Refund pending', color: 'bg-amber-100 text-amber-800' },
    final: { label: 'Refunded', color: 'bg-purple-100 text-purple-800' },
    returned: { label: 'Refund failed, money returned', color: 'bg-green-100 text-green-800' },
  },
  dispute: {
    open: { label: 'Dispute open, money on hold', color: 'bg-amber-100 text-amber-800' },
    final: { label: 'Dispute lost', color: 'bg-red-100 text-red-800' },
    returned: { label: 'Dispute won, money returned', color: 'bg-green-100 text-green-800' },
  },
};

const ATTENTION: Record<string, string> = {
  wallet_below_zero: 'Wallet is below zero. New earnings will repay it.',
  waiting_payout_not_covered: 'DO NOT SEND the waiting payout. The wallet no longer covers it.',
  reverse_the_stripe_transfer: 'Paid straight to the creator. Reverse the transfer in Stripe.',
  gift_bundle_already_spent: 'Gift Bundle was partly spent. SoundBridge covers the spent part.',
  no_wallet_credit_found: 'No creator credit found. Normal for subscriptions and AI credits; otherwise check the payment.',
  give_buyer_access_back: 'The buyer lost access to the track. Give it back.',
  not_settled: 'The money was not taken back. Resend the event from Stripe.',
};

const PAYMENT: Record<string, string> = {
  tip: 'Tip', request_room: 'Request Room', gig_payment: 'Gig', event_ticket: 'Event ticket', audio_sale: 'Track', album_sale: 'Album',
};

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(amount);

export default function RefundsDisputesPage() {
  const dark = useTheme().theme === 'dark';
  const [view, setView] = useState<View>('attention');
  const [page, setPage] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchWithSupabaseAuth(`/api/admin/payment-reversals?view=${view}&page=${page}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setReport(data);
    } catch (e) {
      setReport(null);
      setError((e as Error).message || 'Could not load refunds and disputes');
    } finally {
      setLoading(false);
    }
  }, [view, page]);
  useEffect(() => { load(); }, [load]);

  const setHandled = async (row: Row, handled: boolean) => {
    setSaving(row.id);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payment-reversals', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: row.id, handled }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      await load();
    } catch (e) {
      setError((e as Error).message || 'Could not save');
    } finally {
      setSaving('');
    }
  };

  const card = dark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200';
  const text = dark ? 'text-white' : 'text-gray-900';
  const muted = dark ? 'text-gray-400' : 'text-gray-600';
  const button = `px-3 py-2 rounded text-sm disabled:opacity-50 ${dark ? 'bg-gray-700 hover:bg-gray-600 text-white' : 'bg-gray-200 hover:bg-gray-300 text-gray-800'}`;

  return (
    <ProtectedRoute>
      <div className="p-6 max-w-7xl mx-auto">
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h1 className={`text-2xl font-semibold ${text}`}>Refunds &amp; Disputes</h1>
            <p className={`text-sm mt-1 ${muted}`}>What was taken back from creators, and what needs a person. Nothing here moves money.</p>
          </div>
          <button className={`${button} inline-flex items-center gap-2`} onClick={load}><RefreshCw className="h-4 w-4" /> Refresh</button>
        </div>

        {report && (
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
            {[
              ['Needs attention', String(report.attention)],
              ['Disputes on hold', String(report.held)],
              ['Owed by wallets below zero', report.below_zero.map((b) => `${money(b.owed, b.currency)} (${b.wallets} wallet${b.wallets === 1 ? '' : 's'})`).join(', ') || 'None'],
            ].map(([label, value]) => (
              <div key={label} className={`rounded-lg border p-4 ${card}`}>
                <dt className={`text-xs ${muted}`}>{label}</dt>
                <dd className={`text-lg font-semibold ${text}`}>{value}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="flex gap-2 mb-4">
          {(Object.keys(VIEWS) as View[]).map((v) => (
            <button key={v} aria-pressed={v === view} onClick={() => { setView(v); setPage(0); }}
              className={v === view ? 'px-3 py-2 rounded text-sm bg-blue-600 text-white' : button}>{VIEWS[v]}</button>
          ))}
        </div>

        {error && <p role="alert" className="mb-4 text-sm text-red-500">{error}</p>}
        {loading && !report && <p className={`text-sm ${muted}`}>Loading…</p>}

        {report && (
          <div className={`overflow-x-auto rounded-lg border ${card} ${loading ? 'opacity-60' : ''}`}>
            <table className="w-full text-sm">
              <thead className={`text-left ${muted} ${dark ? 'bg-gray-900/40' : 'bg-gray-50'}`}>
                <tr>{['Date', 'Payment', 'Creator', 'Status', 'Taken from wallet', 'Balance now', 'What to do'].map((h) => <th key={h} className="p-3 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {report.rows.map((r) => {
                  const status = STATUS[r.kind][r.state];
                  return (
                    <tr key={r.id} className={`border-t align-top ${text} ${dark ? 'border-gray-700' : 'border-gray-200'}`}>
                      <td className="p-3 whitespace-nowrap">{new Date(r.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                      <td className="p-3 whitespace-nowrap">
                        {money(r.amount_minor / 100, r.currency)}
                        {r.amount_minor < r.gross_minor && <span className={muted}> of {money(r.gross_minor / 100, r.currency)}</span>}
                        <a href={`https://dashboard.stripe.com/payments/${r.payment_id}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-blue-500 hover:underline">
                          {PAYMENT[r.charge_type ?? ''] ?? 'Other'}, open in Stripe <ExternalLink className="h-3 w-3" />
                        </a>
                      </td>
                      <td className="p-3">{r.creator ? `@${r.creator}` : 'None'}</td>
                      <td className="p-3">
                        <span className={`inline-block px-2 py-0.5 rounded text-xs ${status.color}`}>{status.label}</span>
                        {r.provider_fee_minor > 0 && <div className={`text-xs mt-1 ${muted}`}>Stripe charged SoundBridge a dispute fee</div>}
                      </td>
                      <td className="p-3 whitespace-nowrap">{r.wallet_currency ? money(-r.wallet_change || 0, r.wallet_currency) : 'Nothing'}</td>
                      <td className={`p-3 whitespace-nowrap ${Number(r.balance_now) < 0 ? 'text-red-500 font-semibold' : ''}`}>{r.wallet_currency ? money(r.balance_now ?? 0, r.wallet_currency) : 'None'}</td>
                      <td className="p-3 min-w-[16rem]">
                        {r.attention.map((a) => <div key={a} className={a === 'waiting_payout_not_covered' ? 'text-red-500 font-semibold' : ''}>{ATTENTION[a] ?? a}</div>)}
                        {r.attention.length === 0 ? <span className={muted}>Nothing</span> : (
                          <button className={`${button} mt-2 !py-1`} disabled={saving === r.id} onClick={() => setHandled(r, !r.handled_at)}>
                            {r.handled_at ? 'Handled (undo)' : 'Mark as handled'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {report.rows.length === 0 && <p className={`p-8 text-center text-sm ${muted}`}>{view === 'attention' ? 'Nothing needs attention.' : 'No records yet.'}</p>}
          </div>
        )}

        {report && report.total > report.page_size && (
          <div className={`flex items-center justify-between mt-4 text-sm ${muted}`}>
            <button className={button} disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {page + 1} of {Math.ceil(report.total / report.page_size)}</span>
            <button className={button} disabled={(page + 1) * report.page_size >= report.total} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </div>
    </ProtectedRoute>
  );
}
