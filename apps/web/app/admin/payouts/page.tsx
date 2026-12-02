'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useTheme } from '@/src/contexts/ThemeContext';
import { CheckCircle, Clock, Loader2, RefreshCw, XCircle, ArrowRight } from 'lucide-react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import { FincraApiLogPanel } from '@/src/components/admin/FincraApiLogPanel';
import type { FincraApiExchange } from '@/src/lib/fincra-api-exchange';

type SourceTransaction = {
  id: string;
  created_at: string;
  transaction_type: string;
  type_label: string;
  amount: number;
  currency: string;
  description: string | null;
  from_user_id: string | null;
  from_name: string;
  from_email: string | null;
  to_user_id: string;
  to_name: string;
  to_email: string | null;
  reference_id: string | null;
  stripe_payment_intent_id: string | null;
};

type PendingPayoutRequest = {
  id: string;
  creator_id: string;
  creator_name?: string;
  creator_email?: string;
  amount: number;
  currency: string;
  status: string;
  requested_at?: string;
  bank_name?: string;
  bank_currency?: string;
  bank_account_masked?: string;
  payout_rail?: string;
  stripe_transfer_id?: string | null;
  rejection_reason?: string | null;
  estimated_fincra_amount?: number | null;
  estimated_fincra_currency?: string | null;
  request_source_currency?: string | null;
  payout_ready?: boolean;
  not_ready_reason?: string | null;
};

type ProcessingPayoutRequest = PendingPayoutRequest & {
  stripe_transfer_id: string;
};

type CompletedPayoutRequest = PendingPayoutRequest & {
  completed_at?: string | null;
  processed_at?: string | null;
};

type ProviderPayoutHistoryRow = {
  id: string;
  creator_id: string;
  amount?: number;
  currency?: string;
  /** Fincra / provider reference (same value as stripe_transfer_id in DB). */
  provider_transfer_id?: string | null;
  stripe_transfer_id?: string | null;
  status?: string;
  error_message?: string | null;
  completed_at?: string | null;
  failed_at?: string | null;
  created_at?: string;
};

function payoutRef(h: ProviderPayoutHistoryRow): string {
  return (h.provider_transfer_id || h.stripe_transfer_id || h.id) as string;
}

function formatMoney(amount: number, currency: string) {
  const symbol =
    currency === 'GBP' ? '£' :
    currency === 'EUR' ? '€' :
    currency === 'NGN' ? '₦' :
    currency === 'GHS' ? '₵' :
    currency === 'KES' ? 'KSh' :
    '$';
  return `${symbol}${Number(amount).toFixed(2)}`;
}

export default function AdminPayoutsPage() {
  const { theme } = useTheme();
  const dark = theme === 'dark';

  const [pending, setPending] = useState<PendingPayoutRequest[]>([]);
  const [processing, setProcessing] = useState<ProcessingPayoutRequest[]>([]);
  const [failedRequests, setFailedRequests] = useState<PendingPayoutRequest[]>([]);
  const [historyCompleted, setHistoryCompleted] = useState<CompletedPayoutRequest[]>([]);
  const [historyFailed, setHistoryFailed] = useState<ProviderPayoutHistoryRow[]>([]);
  const [sourceTransactions, setSourceTransactions] = useState<SourceTransaction[]>([]);
  const [sourceTxTotal, setSourceTxTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  type ActionBusyKind = 'approve' | 'manual' | 'reject' | 'fund' | 'retry' | 'deduct' | 'sync';
  const [actionBusy, setActionBusy] = useState<{ id: string; kind: ActionBusyKind } | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  type BatchResult = {
    processed: number;
    unsupported: Array<{ payout_request_id: string; reason: string }>;
    submissionErrors: Array<{
      payout_request_id: string;
      error: string;
      fincra_api_log?: FincraApiExchange | null;
    }>;
  };
  const [lastBatchResult, setLastBatchResult] = useState<BatchResult | null>(null);
  const [fincraApiLog, setFincraApiLog] = useState<FincraApiExchange | null>(null);
  const [revealedBankDetails, setRevealedBankDetails] = useState<Record<string, {
    account_holder_name: string | null;
    bank_name: string | null;
    account_number: string;
    routing_number: string;
    bank_currency: string | null;
  }>>({});
  const [revealBusyId, setRevealBusyId] = useState<string | null>(null);
  const cardClass = dark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200';
  const textClass = dark ? 'text-white' : 'text-gray-900';
  const mutedClass = dark ? 'text-gray-400' : 'text-gray-500';

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [pendingRes, processingRes, failedRequestsRes, completedRes, failedRes, sourceTxRes] = await Promise.all([
        fetchWithSupabaseAuth('/api/admin/payouts?pending_requests=1&limit=50&offset=0'),
        fetchWithSupabaseAuth('/api/admin/payouts?pending_requests=1&status=processing&limit=50&offset=0'),
        fetchWithSupabaseAuth('/api/admin/payouts?pending_requests=1&status=failed&limit=50&offset=0'),
        fetchWithSupabaseAuth('/api/admin/payouts?pending_requests=1&status=completed&limit=50&offset=0'),
        fetchWithSupabaseAuth('/api/admin/payouts?status=failed&limit=50&offset=0'),
        fetchWithSupabaseAuth('/api/admin/payouts/source-transactions?limit=75&offset=0'),
      ]);

      if (!pendingRes.ok) throw new Error('Failed to load pending payout requests');

      const pendingJson = await pendingRes.json();
      setPending(pendingJson.payout_requests ?? []);

      if (processingRes.ok) {
        const processingJson = await processingRes.json();
        const list = (processingJson.payout_requests ?? []).filter(
          (p: PendingPayoutRequest) => p.stripe_transfer_id
        ) as ProcessingPayoutRequest[];
        setProcessing(list);
      }

      if (failedRequestsRes.ok) {
        const failedRequestsJson = await failedRequestsRes.json();
        setFailedRequests(failedRequestsJson.payout_requests ?? []);
      }

      if (completedRes.ok) {
        const completedJson = await completedRes.json();
        setHistoryCompleted(completedJson.payout_requests ?? []);
      }

      if (failedRes.ok) {
        const failedJson = await failedRes.json();
        setHistoryFailed(failedJson.payouts ?? []);
      }

      if (sourceTxRes.ok) {
        const sourceJson = await sourceTxRes.json();
        setSourceTransactions(sourceJson.transactions ?? []);
        setSourceTxTotal(sourceJson.total ?? 0);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load payout data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const approve = async (payoutRequestId: string) => {
    setActionBusy({ id: payoutRequestId, kind: 'approve' });
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout_request_id: payoutRequestId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (json.fincra_api_log) setFincraApiLog(json.fincra_api_log as FincraApiExchange);
        throw new Error(json.message || json.error || 'Failed to approve payout');
      }
      if (json.fincra_api_log) setFincraApiLog(json.fincra_api_log as FincraApiExchange);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to approve payout');
    } finally {
      setActionBusy(null);
    }
  };

  const applyWalletDeduction = async (payoutRequestId: string) => {
    const ok = window.confirm(
      'Apply wallet deduction for this completed payout?\n\n' +
        'Use when the creator was paid but their in-app balance was never reduced (repair). ' +
        'Safe to run more than once — it will not double-charge if already deducted.'
    );
    if (!ok) return;
    setActionBusy({ id: payoutRequestId, kind: 'deduct' });
    setError(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts/apply-wallet-deduction', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout_request_id: payoutRequestId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || json.message || 'Wallet deduction failed');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Wallet deduction failed');
    } finally {
      setActionBusy(null);
    }
  };

  const manualMarkPaid = async (payoutRequestId: string) => {
    const ok = window.confirm(
      'Mark this payout as manually paid?\n\n' +
        'Use when you sent funds outside the automated rail (e.g. manual bank transfer). ' +
        'This deducts the creator wallet first, then marks the request completed — it does not call Fincra.'
    );
    if (!ok) return;
    setActionBusy({ id: payoutRequestId, kind: 'manual' });
    setError(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts/manual-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout_request_id: payoutRequestId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || json.message || 'Failed to mark as paid');
      if (json.warning) setError(`${json.warning}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to mark as manually paid');
    } finally {
      setActionBusy(null);
    }
  };

  const revealBankDetails = async (payoutRequestId: string) => {
    const ok = window.confirm(
      'View this creator’s full bank details?\n\nThis is logged (who viewed it and when) — only do this when you’re about to send a manual payment.'
    );
    if (!ok) return;
    setRevealBusyId(payoutRequestId);
    setError(null);
    try {
      const res = await fetchWithSupabaseAuth(`/api/admin/payouts/${payoutRequestId}/bank-details`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Failed to load bank details');
      setRevealedBankDetails((prev) => ({ ...prev, [payoutRequestId]: json }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load bank details');
    } finally {
      setRevealBusyId(null);
    }
  };

  const processAllPending = async () => {
    setBatchBusy(true);
    setError(null);
    setLastBatchResult(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ max: 1000 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to process batch');
      await load();
      setLastBatchResult({
        processed: data.processed?.length ?? 0,
        unsupported: data.unsupported ?? [],
        submissionErrors: (data.submissionErrors ?? []).map(
          (e: { payout_request_id?: string; error?: string; fincra_api_log?: FincraApiExchange }) => ({
            payout_request_id: String(e.payout_request_id ?? ''),
            error: String(e.error ?? ''),
            fincra_api_log: e.fincra_api_log ?? null,
          }),
        ),
      });
      const firstErr = (data.submissionErrors ?? []).find(
        (e: { fincra_api_log?: FincraApiExchange }) => e.fincra_api_log,
      );
      if (firstErr?.fincra_api_log) setFincraApiLog(firstErr.fincra_api_log);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to process batch');
    } finally {
      setBatchBusy(false);
    }
  };

  const reject = async (payoutRequestId: string) => {
    const reason = window.prompt('Rejection reason (shown internally):');
    if (!reason || !reason.trim()) return;
    setActionBusy({ id: payoutRequestId, kind: 'reject' });
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout_request_id: payoutRequestId, rejection_reason: reason.trim() }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error || 'Failed to reject payout');
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to reject payout');
    } finally {
      setActionBusy(null);
    }
  };

  const fundProcessing = async (payoutRequestId: string) => {
    setActionBusy({ id: payoutRequestId, kind: 'fund' });
    setError(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts/fund', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout_request_id: payoutRequestId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to fund transfer');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to fund transfer');
    } finally {
      setActionBusy(null);
    }
  };

  const syncFincraStatus = async (payoutRequestId: string) => {
    setActionBusy({ id: payoutRequestId, kind: 'sync' });
    setError(null);
    setFincraApiLog(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts/sync-fincra-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout_request_id: payoutRequestId }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.fincra_api_log) setFincraApiLog(data.fincra_api_log);
      if (!res.ok) {
        throw new Error(data.error || data.message || 'Failed to sync Fincra status');
      }
      if (data.updated) {
        setError(null);
      } else if (data.message && !data.already_completed) {
        setError(data.message);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to sync Fincra status');
    } finally {
      setActionBusy(null);
    }
  };

  const retryFailed = async (payoutRequestId: string) => {
    setActionBusy({ id: payoutRequestId, kind: 'retry' });
    setError(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/payouts/retry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payout_request_id: payoutRequestId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || 'Failed to re-queue');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to re-queue payout');
    } finally {
      setActionBusy(null);
    }
  };

  const completedCount = useMemo(() => historyCompleted.length, [historyCompleted]);
  const failedCount = useMemo(() => historyFailed.length, [historyFailed]);
  /** Pending requests denominated in USD (batch source currency is often USD). */
  const pendingUsdTotal = useMemo(
    () =>
      pending
        .filter((p) => String(p.currency || '').toUpperCase() === 'USD')
        .reduce((sum, p) => sum + Number(p.amount ?? 0), 0),
    [pending]
  );

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className={`text-2xl font-semibold ${textClass}`}>Payouts</h1>
        <div className="flex items-center gap-2">
          <button
            className={`inline-flex items-center gap-2 px-3 py-2 rounded text-sm ${dark ? 'bg-gray-700 hover:bg-gray-600 text-white' : 'bg-gray-200 hover:bg-gray-300 text-gray-800'}`}
            onClick={load}
            disabled={loading}
          >
            <RefreshCw className="h-4 w-4" /> Refresh
          </button>
          <button
            className={`inline-flex items-center gap-2 px-3 py-2 rounded text-sm font-medium ${
              dark ? 'bg-blue-600 hover:bg-blue-500 text-white' : 'bg-blue-600 hover:bg-blue-500 text-white'
            } disabled:opacity-60`}
            onClick={processAllPending}
            disabled={batchBusy || pending.length === 0}
            title={pending.length === 0 ? 'No pending payouts' : 'Send all pending Fincra (NGN/GHS/KES) payout requests'}
          >
            {batchBusy ? 'Processing…' : 'Process all pending'}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-4 rounded-lg bg-red-900/20 border border-red-500/50 text-red-400 text-sm">
          {error}
        </div>
      )}

      {fincraApiLog && (
        <div className="mb-6">
          <FincraApiLogPanel
            log={fincraApiLog}
            title="Latest Fincra payout request / response"
            dark={dark}
            onDismiss={() => setFincraApiLog(null)}
          />
        </div>
      )}

      {lastBatchResult && (
        <div className={`mb-6 rounded-lg border p-4 ${cardClass}`}>
          <div className="flex items-center justify-between mb-3">
            <h2 className={`text-lg font-semibold ${textClass}`}>Last batch result</h2>
            <button
              type="button"
              onClick={() => setLastBatchResult(null)}
              className={`text-sm ${mutedClass} hover:underline`}
            >
              Dismiss
            </button>
          </div>
          {lastBatchResult.processed > 0 && (
            <p className={`text-sm ${mutedClass} mb-3`}>
              <CheckCircle className="h-4 w-4 inline text-green-400 mr-1" />
              {lastBatchResult.processed} payout{lastBatchResult.processed !== 1 ? 's' : ''} submitted via Fincra.
            </p>
          )}
          {lastBatchResult.unsupported.length > 0 && (
            <div className="mb-3">
              <p className={`text-sm font-medium ${textClass} mb-2`}>Skipped (unsupported or incomplete)</p>
              <ul className="list-disc list-inside space-y-1 text-sm">
                {lastBatchResult.unsupported.map((u) => {
                  const row = pending.find((p) => p.id === u.payout_request_id);
                  const name = row?.creator_name ?? row?.creator_email ?? u.payout_request_id;
                  return (
                    <li key={u.payout_request_id} className={dark ? 'text-amber-300' : 'text-amber-700'}>
                      <strong>{name}</strong> (request {u.payout_request_id.slice(0, 8)}…): {u.reason}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {lastBatchResult.submissionErrors.length > 0 && (
            <div>
              <p className={`text-sm font-medium ${textClass} mb-2`}>Failed (Fincra / API error)</p>
              <ul className="list-disc list-inside space-y-2 text-sm">
                {lastBatchResult.submissionErrors.map((se, idx) => {
                  const row = pending.find((p) => p.id === se.payout_request_id);
                  const name = row?.creator_name ?? row?.creator_email ?? se.payout_request_id.slice(0, 8) + '…';
                  return (
                    <li key={idx} className={dark ? 'text-red-300' : 'text-red-700'}>
                      <strong>{name}</strong>: {se.error}
                      {se.fincra_api_log ? (
                        <button
                          type="button"
                          className={`ml-2 text-xs underline ${mutedClass}`}
                          onClick={() => setFincraApiLog(se.fincra_api_log!)}
                        >
                          View Fincra log
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className={`rounded-lg border p-4 ${cardClass}`}>
          <div className={`text-sm ${mutedClass}`}>Pending payout requests</div>
          <div className="text-3xl font-semibold text-white">{pending.length}</div>
          {pendingUsdTotal > 0 && (
            <div className={`text-xs mt-2 ${mutedClass}`}>
              Total pending (USD requests): {formatMoney(pendingUsdTotal, 'USD')}
            </div>
          )}
        </div>
        <div className={`rounded-lg border p-4 ${cardClass}`}>
          <div className={`text-sm ${mutedClass}`}>Processing queue</div>
          <div className="text-3xl font-semibold text-white">{processing.length}</div>
          <div className={`text-xs mt-2 ${mutedClass}`}>Payout requests currently marked processing (Fincra transfer id on file).</div>
        </div>
        <div className={`rounded-lg border p-4 ${cardClass}`}>
          <div className={`text-sm ${mutedClass}`}>Successful payouts</div>
          <div className="flex items-center gap-2 mt-2">
            <CheckCircle className="h-6 w-6 text-green-400" />
            <span className="text-3xl font-semibold text-white">{completedCount}</span>
          </div>
          <div className={`text-xs mt-2 ${mutedClass}`}>Completed — funds sent and wallet deducted.</div>
        </div>
        <div className={`rounded-lg border p-4 ${cardClass}`}>
          <div className={`text-sm ${mutedClass}`}>Failed payouts</div>
          <div className="flex items-center gap-2 mt-2">
            <XCircle className="h-6 w-6 text-red-400" />
            <span className="text-3xl font-semibold text-white">{failedCount}</span>
          </div>
        </div>
      </div>

      <div className={`rounded-lg border overflow-hidden mb-6 ${cardClass}`}>
        <div className="p-4 border-b flex items-center justify-between">
          <div>
            <h2 className={`text-lg font-semibold ${textClass}`}>Earnings source (tips &amp; transactions)</h2>
            <p className={`text-xs mt-1 ${mutedClass}`}>
              Who paid whom — wallet credits that fund creator balances before withdrawal. Showing latest{' '}
              {sourceTransactions.length}
              {sourceTxTotal > sourceTransactions.length ? ` of ${sourceTxTotal}` : ''}.
            </p>
          </div>
        </div>
        {loading ? (
          <div className="p-8 text-center text-gray-500">Loading…</div>
        ) : sourceTransactions.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No tip or sale transactions recorded yet.</div>
        ) : (
          <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className={`sticky top-0 ${dark ? 'bg-gray-700/90' : 'bg-gray-50'}`}>
                <tr>
                  <th className="text-left p-3 font-medium">Date</th>
                  <th className="text-left p-3 font-medium">Type</th>
                  <th className="text-left p-3 font-medium">From (payer)</th>
                  <th className="text-left p-3 font-medium w-8" />
                  <th className="text-left p-3 font-medium">To (creator)</th>
                  <th className="text-right p-3 font-medium">Amount</th>
                  <th className="text-left p-3 font-medium">Reference</th>
                </tr>
              </thead>
              <tbody>
                {sourceTransactions.map((tx) => (
                  <tr
                    key={tx.id}
                    className={`border-t ${dark ? 'border-gray-700 hover:bg-gray-700/30' : 'border-gray-100 hover:bg-gray-50'}`}
                  >
                    <td className={`p-3 whitespace-nowrap ${mutedClass}`}>
                      {new Date(tx.created_at).toLocaleString()}
                    </td>
                    <td className="p-3">
                      <span className="inline-flex px-2 py-0.5 rounded text-xs font-medium bg-purple-900/30 text-purple-200 border border-purple-700/40">
                        {tx.type_label}
                      </span>
                    </td>
                    <td className="p-3">
                      <div className="font-medium text-white">{tx.from_name}</div>
                      {tx.from_email && (
                        <div className={`${mutedClass} text-xs`}>{tx.from_email}</div>
                      )}
                    </td>
                    <td className="p-3 text-center">
                      <ArrowRight className={`h-4 w-4 inline ${mutedClass}`} />
                    </td>
                    <td className="p-3">
                      <div className="font-medium text-white">{tx.to_name}</div>
                      {tx.to_email && <div className={`${mutedClass} text-xs`}>{tx.to_email}</div>}
                    </td>
                    <td className="p-3 text-right font-medium text-white whitespace-nowrap">
                      {formatMoney(tx.amount, tx.currency)}
                    </td>
                    <td className="p-3">
                      {tx.stripe_payment_intent_id ? (
                        <code className={`text-xs ${dark ? 'text-cyan-300' : 'text-cyan-700'}`} title={tx.stripe_payment_intent_id}>
                          {tx.stripe_payment_intent_id.slice(0, 14)}…
                        </code>
                      ) : tx.reference_id ? (
                        <code className={`text-xs ${mutedClass}`} title={tx.reference_id}>
                          {tx.reference_id.slice(0, 8)}…
                        </code>
                      ) : (
                        <span className={mutedClass}>—</span>
                      )}
                      {tx.description && (
                        <div className={`${mutedClass} text-xs mt-0.5 max-w-[200px] truncate`} title={tx.description}>
                          {tx.description}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={`rounded-lg border overflow-hidden mb-6 ${cardClass}`}>
        <div className="p-4 border-b flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle className="h-5 w-5 text-green-400" />
            <h2 className={`text-lg font-semibold ${textClass}`}>Successful payouts</h2>
          </div>
          <span className={`text-sm ${mutedClass}`}>
            {completedCount} completed — Fincra transfer confirmed, creator wallet deducted
          </span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-gray-500">Loading…</div>
        ) : historyCompleted.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No successful payouts yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={dark ? 'bg-gray-700/50' : 'bg-gray-50'}>
                <tr>
                  <th className="text-left p-3 font-medium">Creator</th>
                  <th className="text-left p-3 font-medium">Amount</th>
                  <th className="text-left p-3 font-medium">Completed</th>
                  <th className="text-left p-3 font-medium">Fincra transfer ID</th>
                  <th className="text-left p-3 font-medium">Status</th>
                  <th className="w-36 text-right p-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {historyCompleted.map((h) => (
                  <tr
                    key={h.id}
                    className={`border-t ${dark ? 'border-gray-700 hover:bg-gray-700/30' : 'border-gray-100 hover:bg-gray-50'}`}
                  >
                    <td className="p-3">
                      <div className="font-medium text-white">{h.creator_name || h.creator_email || 'Unknown creator'}</div>
                      {h.creator_email && <div className={`${mutedClass} text-xs`}>{h.creator_email}</div>}
                    </td>
                    <td className="p-3">
                      <div className="font-medium text-white">{formatMoney(h.amount, h.currency)}</div>
                      {h.estimated_fincra_amount != null && h.estimated_fincra_currency && (
                        <div className={`${mutedClass} text-xs mt-0.5`}>
                          ≈ {formatMoney(h.estimated_fincra_amount, h.estimated_fincra_currency)} via Fincra
                        </div>
                      )}
                    </td>
                    <td className="p-3">
                      <div className={mutedClass}>
                        {h.completed_at
                          ? new Date(h.completed_at).toLocaleString()
                          : h.processed_at
                            ? new Date(h.processed_at).toLocaleString()
                            : h.requested_at
                              ? new Date(h.requested_at).toLocaleString()
                              : '—'}
                      </div>
                    </td>
                    <td className="p-3">
                      <code className={`text-xs ${dark ? 'text-cyan-300' : 'text-cyan-700'}`} title={h.stripe_transfer_id ?? undefined}>
                        {h.stripe_transfer_id || '—'}
                      </code>
                    </td>
                    <td className="p-3">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-green-900/40 text-green-300 border border-green-700/50">
                        <CheckCircle className="h-3 w-3" />
                        Successful
                      </span>
                    </td>
                    <td className="p-3 text-right">
                      <button
                        type="button"
                        disabled={actionBusy !== null && actionBusy.id === h.id}
                        onClick={() => applyWalletDeduction(h.id)}
                        className="px-2 py-1 rounded text-xs font-medium bg-amber-700/80 hover:bg-amber-600 text-white disabled:opacity-60"
                        title="Repair: deduct creator wallet if this payout never updated their balance"
                      >
                        {actionBusy?.id === h.id && actionBusy.kind === 'deduct'
                          ? 'Updating…'
                          : 'Fix wallet balance'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={`rounded-lg border overflow-hidden mb-6 ${cardClass}`}>
        <div className="p-4 border-b flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className={`h-5 w-5 ${mutedClass}`} />
            <h2 className={`text-lg font-semibold ${textClass}`}>Pending requests</h2>
          </div>
          <span className={`text-sm ${mutedClass}`}>Approve via Fincra, or mark paid manually if you sent funds outside the platform rail</span>
        </div>

        {loading ? (
          <div className="p-8 text-center text-gray-500">Loading…</div>
        ) : pending.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No pending payout requests.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={dark ? 'bg-gray-700/50' : 'bg-gray-50'}>
                <tr>
                  <th className="text-left p-3 font-medium">Creator</th>
                  <th className="text-left p-3 font-medium">Amount</th>
                  <th className="text-left p-3 font-medium">Requested</th>
                  <th className="text-left p-3 font-medium">Bank</th>
                  <th className="text-left p-3 font-medium">Rail</th>
                  <th className="min-w-[280px] text-right p-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {pending.map((p) => (
                  <tr
                    key={p.id}
                    className={`border-t ${dark ? 'border-gray-700 hover:bg-gray-700/30' : 'border-gray-100 hover:bg-gray-50'}`}
                  >
                    <td className="p-3">
                      <div className="font-medium text-white">{p.creator_name || p.creator_email || 'Unknown creator'}</div>
                      {p.creator_email && <div className={`${mutedClass} text-xs`}>{p.creator_email}</div>}
                    </td>
                    <td className="p-3">
                      <div className="font-medium text-white">{formatMoney(p.amount, p.currency)}</div>
                      {p.estimated_fincra_amount != null && p.estimated_fincra_currency && (
                        <div className={`${mutedClass} text-xs mt-0.5`}>
                          ≈ {formatMoney(p.estimated_fincra_amount, p.estimated_fincra_currency)} via Fincra
                        </div>
                      )}
                    </td>
                    <td className="p-3">
                      <div className={mutedClass}>{p.requested_at ? new Date(p.requested_at).toLocaleString() : '—'}</div>
                    </td>
                    <td className="p-3">
                      <div className="text-white">{p.bank_name || '—'}</div>
                      <div className={`${mutedClass} text-xs`}>
                        {p.bank_account_masked ? `${p.bank_account_masked} (${p.bank_currency || ''})` : p.bank_currency || ''}
                      </div>
                      {revealedBankDetails[p.id] ? (
                        <div className={`mt-1.5 text-xs rounded border p-2 ${dark ? 'border-amber-700/50 bg-amber-900/20 text-amber-200' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
                          <div>{revealedBankDetails[p.id].account_holder_name}</div>
                          <div className="font-mono">{revealedBankDetails[p.id].account_number}</div>
                          <div className="font-mono">{revealedBankDetails[p.id].routing_number}</div>
                        </div>
                      ) : (
                        <button
                          disabled={revealBusyId === p.id}
                          onClick={() => revealBankDetails(p.id)}
                          className={`mt-1 text-xs underline ${mutedClass} hover:text-amber-400 disabled:opacity-60`}
                          title="View full bank details — logged"
                        >
                          {revealBusyId === p.id ? 'Loading…' : 'View full details'}
                        </button>
                      )}
                    </td>
                    <td className="p-3">
                      <span className="inline-block px-2 py-0.5 rounded text-xs bg-gray-700/50 text-gray-200">
                        {p.payout_rail || '—'}
                      </span>
                      {p.payout_ready === false && (
                        <div className="mt-1 text-xs text-amber-400 max-w-[220px]" title={p.not_ready_reason ?? undefined}>
                          Not ready: {p.not_ready_reason ?? 'unknown reason'}
                        </div>
                      )}
                    </td>
                    <td className="p-3 text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        <button
                          disabled={(actionBusy !== null && actionBusy.id === p.id) || p.payout_ready === false}
                          onClick={() => approve(p.id)}
                          title={p.payout_ready === false ? (p.not_ready_reason ?? 'Not ready') : undefined}
                          className={`px-3 py-1.5 rounded text-xs font-medium ${
                            dark
                              ? 'bg-green-600 hover:bg-green-500 text-white'
                              : 'bg-green-600 hover:bg-green-500 text-white'
                          } disabled:opacity-60`}
                        >
                          {actionBusy?.id === p.id && actionBusy.kind === 'approve' ? 'Approving…' : 'Approve & Send'}
                        </button>
                        <button
                          disabled={actionBusy !== null && actionBusy.id === p.id}
                          onClick={() => manualMarkPaid(p.id)}
                          className={`px-3 py-1.5 rounded text-xs font-medium ${
                            dark
                              ? 'bg-slate-600 hover:bg-slate-500 text-white'
                              : 'bg-slate-600 hover:bg-slate-500 text-white'
                          } disabled:opacity-60`}
                          title="Use when funds were sent manually (bank transfer, etc.) — no Fincra API call"
                        >
                          {actionBusy?.id === p.id && actionBusy.kind === 'manual' ? 'Saving…' : 'Mark as manually paid'}
                        </button>
                        <button
                          disabled={actionBusy !== null && actionBusy.id === p.id}
                          onClick={() => reject(p.id)}
                          className={`px-3 py-1.5 rounded text-xs font-medium ${
                            dark
                              ? 'bg-red-600 hover:bg-red-500 text-white'
                              : 'bg-red-600 hover:bg-red-500 text-white'
                          } disabled:opacity-60`}
                        >
                          {actionBusy?.id === p.id && actionBusy.kind === 'reject' ? 'Rejecting…' : 'Reject'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={`rounded-lg border overflow-hidden mb-6 ${cardClass}`}>
        <div className="p-4 border-b flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Loader2 className={`h-5 w-5 ${mutedClass}`} />
            <h2 className={`text-lg font-semibold ${textClass}`}>In Progress (processing)</h2>
          </div>
          <span className={`text-sm ${mutedClass}`}>
            After Fincra sends funds, click Sync from Fincra to move to History (or wait for webhook)
          </span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-gray-500">Loading…</div>
        ) : processing.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No payouts in processing.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={dark ? 'bg-gray-700/50' : 'bg-gray-50'}>
                <tr>
                  <th className="text-left p-3 font-medium">Creator</th>
                  <th className="text-left p-3 font-medium">Amount</th>
                  <th className="text-left p-3 font-medium">Requested</th>
                  <th className="text-left p-3 font-medium">Provider transfer ID</th>
                  <th className="w-56 text-right p-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {processing.map((p) => (
                  <tr
                    key={p.id}
                    className={`border-t ${dark ? 'border-gray-700 hover:bg-gray-700/30' : 'border-gray-100 hover:bg-gray-50'}`}
                  >
                    <td className="p-3">
                      <div className="font-medium text-white">{p.creator_name || p.creator_email || 'Unknown creator'}</div>
                      {p.creator_email && <div className={`${mutedClass} text-xs`}>{p.creator_email}</div>}
                    </td>
                    <td className="p-3">
                      <div className="font-medium text-white">{formatMoney(p.amount, p.currency)}</div>
                    </td>
                    <td className="p-3">
                      <div className={mutedClass}>{p.requested_at ? new Date(p.requested_at).toLocaleString() : '—'}</div>
                    </td>
                    <td className="p-3">
                      <code className={`text-xs ${dark ? 'text-cyan-300' : 'text-cyan-700'}`} title={p.stripe_transfer_id}>
                        {p.stripe_transfer_id}
                      </code>
                    </td>
                    <td className="p-3 text-right">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        <button
                          disabled={actionBusy !== null && actionBusy.id === p.id}
                          onClick={() => syncFincraStatus(p.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium ${
                            dark
                              ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                          } disabled:opacity-60`}
                        >
                          {actionBusy?.id === p.id && actionBusy.kind === 'sync' ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Syncing…
                            </>
                          ) : (
                            'Sync from Fincra'
                          )}
                        </button>
                        <button
                          disabled={actionBusy !== null && actionBusy.id === p.id}
                          onClick={() => fundProcessing(p.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium ${
                            dark
                              ? 'bg-amber-600 hover:bg-amber-500 text-white'
                              : 'bg-amber-600 hover:bg-amber-500 text-white'
                          } disabled:opacity-60`}
                          title="Stripe/Wise funding only — no-op for Fincra"
                        >
                          {actionBusy?.id === p.id && actionBusy.kind === 'fund' ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Funding…
                            </>
                          ) : (
                            'Retry / Fund'
                          )}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={`rounded-lg border overflow-hidden mb-6 ${cardClass}`}>
        <div className="p-4 border-b flex items-center justify-between">
          <div className="flex items-center gap-2">
            <XCircle className={`h-5 w-5 ${mutedClass}`} />
            <h2 className={`text-lg font-semibold ${textClass}`}>Failed requests</h2>
          </div>
          <span className={`text-sm ${mutedClass}`}>Provider or bank reported failure — Retry re-queues as pending</span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-gray-500">Loading…</div>
        ) : failedRequests.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No failed payout requests.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={dark ? 'bg-gray-700/50' : 'bg-gray-50'}>
                <tr>
                  <th className="text-left p-3 font-medium">Creator</th>
                  <th className="text-left p-3 font-medium">Amount</th>
                  <th className="text-left p-3 font-medium">Requested</th>
                  <th className="text-left p-3 font-medium">Reason</th>
                  <th className="w-32 text-right p-3 font-medium">Action</th>
                </tr>
              </thead>
              <tbody>
                {failedRequests.map((p) => (
                  <tr
                    key={p.id}
                    className={`border-t ${dark ? 'border-gray-700 hover:bg-gray-700/30' : 'border-gray-100 hover:bg-gray-50'}`}
                  >
                    <td className="p-3">
                      <div className="font-medium text-white">{p.creator_name || p.creator_email || 'Unknown creator'}</div>
                      {p.creator_email && <div className={`${mutedClass} text-xs`}>{p.creator_email}</div>}
                    </td>
                    <td className="p-3">
                      <div className="font-medium text-white">{formatMoney(p.amount, p.currency)}</div>
                    </td>
                    <td className="p-3">
                      <div className={mutedClass}>{p.requested_at ? new Date(p.requested_at).toLocaleString() : '—'}</div>
                    </td>
                    <td className="p-3 max-w-xs">
                      <div className={`text-xs truncate ${mutedClass}`} title={p.rejection_reason ?? undefined}>
                        {p.rejection_reason || '—'}
                      </div>
                    </td>
                    <td className="p-3 text-right">
                      <button
                        disabled={actionBusy !== null && actionBusy.id === p.id}
                        onClick={() => retryFailed(p.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium ${
                          dark
                            ? 'bg-green-600 hover:bg-green-500 text-white'
                            : 'bg-green-600 hover:bg-green-500 text-white'
                        } disabled:opacity-60`}
                      >
                        {actionBusy?.id === p.id && actionBusy.kind === 'retry' ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Re-queuing…
                          </>
                        ) : (
                          'Retry'
                        )}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className={`rounded-lg border overflow-hidden ${cardClass}`}>
        <div className="p-4 border-b">
          <h2 className={`text-lg font-semibold ${textClass}`}>Failed payout history</h2>
          <p className={`text-sm ${mutedClass}`}>Older failed rows from payout_requests (see Failed requests above for re-queue).</p>
        </div>

        <div className="p-4">
          {historyFailed.length === 0 ? (
            <div className={`${mutedClass} text-sm`}>No failed payouts in history.</div>
          ) : (
            <div className="space-y-2">
              {historyFailed.map((h) => (
                <div key={h.id} className={`p-3 rounded-lg border ${dark ? 'bg-gray-800/40 border-gray-700' : 'bg-gray-50 border-gray-200'}`}>
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-white font-medium">
                        {formatMoney(h.amount ?? 0, h.currency ?? 'NGN')}
                      </div>
                      <div className={`${mutedClass} text-xs truncate`}>
                        Ref: {payoutRef(h)}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-red-900/40 text-red-300 border border-red-700/50">
                        <XCircle className="h-3 w-3" />
                        Failed
                      </span>
                      <div className={`${mutedClass} text-xs`}>
                        {h.failed_at ? new Date(h.failed_at).toLocaleString() : '—'}
                      </div>
                    </div>
                  </div>
                  {h.error_message && (
                    <div className="mt-2 text-xs text-red-300 break-words">
                      {h.error_message}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

    </div>
  );
}

