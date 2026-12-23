'use client';

/**
 * SB-5 admin Security page: your own authenticator apps for admin codes, and the recent code log.
 */
import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Loader2, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { CodeBoxes } from '@/src/components/admin/CodeBoxes';
import ProtectedRoute from '@/src/components/auth/ProtectedRoute';
import { useTheme } from '@/src/contexts/ThemeContext';
import { useAdminRole } from '@/src/hooks/useAdminRole';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import { createClient } from '@/src/lib/supabase-browser';

type Factor = { id: string; name: string; added: string | null };
type Status = { enforced: boolean; codeChecked: boolean; factors: Factor[] };
type Pending = { factorId: string; qrCode: string; secret: string };
type LogRow = { id: number; user_id: string; action: string; event: string; created_at: string };

const EVENT_LABELS: Record<string, string> = {
  enrolled: 'Authenticator added',
  factor_removed: 'Authenticator removed',
  code_ok: 'Code accepted',
  code_failed: 'Wrong code',
  step_up_required: 'Fresh code asked for',
};

function when(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function AdminSecurityPage() {
  const { theme } = useTheme();
  const dark = theme === 'dark';
  const { role } = useAdminRole();
  const [status, setStatus] = useState<Status | null>(null);
  const [log, setLog] = useState<LogRow[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetchWithSupabaseAuth('/api/admin/mfa/factors');
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage({ kind: 'error', text: json?.error || 'Could not load your authenticators.' });
      return;
    }
    setStatus(json);
  }, []);

  const loadLog = useCallback(async () => {
    const res = await fetchWithSupabaseAuth('/api/admin/mfa/events');
    const json = await res.json().catch(() => ({}));
    if (res.ok) setLog(json.events ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (role?.isAdmin) void loadLog();
  }, [role?.isAdmin, loadLog]);

  const start = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/mfa/factors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: json?.error || 'Could not start adding an authenticator.' });
        return;
      }
      setPending(json);
      setCode(null);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (entered: string | null) => {
    if (!pending || busy || !entered) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/mfa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: entered, factorId: pending.factorId, action: 'mfa_factor_add' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.session) {
        setMessage({ kind: 'error', text: json?.error || 'That code did not work. Try the newest one.' });
        setCode(null);
        setResetKey((k) => k + 1);
        return;
      }
      await createClient().auth.setSession({ access_token: json.session.access_token, refresh_token: json.session.refresh_token });
      setPending(null);
      setName('');
      setMessage({ kind: 'ok', text: 'Authenticator added. Admin codes from it will now work.' });
      await load();
      if (role?.isAdmin) await loadLog();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (factor: Factor) => {
    if (!window.confirm(`Remove "${factor.name}"? Codes from it will stop working.`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetchWithSupabaseAuth(`/api/admin/mfa/factors?id=${encodeURIComponent(factor.id)}`, { method: 'DELETE' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: json?.error || 'Could not remove it.' });
        return;
      }
      setMessage({ kind: 'ok', text: 'Authenticator removed.' });
      await load();
      if (role?.isAdmin) await loadLog();
    } finally {
      setBusy(false);
    }
  };

  const card = `rounded-xl border p-5 ${dark ? 'border-gray-700 bg-gray-800 text-gray-100' : 'border-gray-200 bg-white text-gray-900'}`;
  const muted = dark ? 'text-gray-400' : 'text-gray-600';
  const input = `w-full rounded-lg border px-3 py-2 ${dark ? 'border-gray-600 bg-gray-900 text-gray-100' : 'border-gray-300 bg-white text-gray-900'}`;
  const factors = status?.factors ?? [];

  return (
    <ProtectedRoute>
      <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-8">
        <header>
          <h1 className={`flex items-center gap-2 text-2xl font-bold ${dark ? 'text-white' : 'text-gray-900'}`}>
            <KeyRound className="h-6 w-6 text-red-600" aria-hidden /> Security
          </h1>
          <p className={`mt-1 text-sm ${muted}`}>
            Admin pages can ask for a 6-digit code from an authenticator app (for example Google Authenticator or 1Password).
            Add two devices, so losing one phone does not lock you out.
          </p>
        </header>

        {message && (
          <div role="status" className={`rounded-lg px-4 py-3 text-sm ${message.kind === 'ok' ? 'bg-green-100 text-green-900' : 'bg-red-100 text-red-900'}`}>
            {message.text}
          </div>
        )}

        <section className={card}>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-lg font-semibold">Admin codes</h2>
            <button type="button" onClick={() => void load()} className={`rounded p-1 ${muted}`} aria-label="Refresh">
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
          {status ? (
            <ul className="space-y-1 text-sm">
              <li>
                Switch (ADMIN_MFA_ENFORCED): <strong>{status.enforced ? 'On: codes are required' : 'Off: codes are not required yet'}</strong>
              </li>
              <li>
                This sign-in: <strong>{status.codeChecked ? 'code entered' : 'no code entered yet'}</strong>
              </li>
            </ul>
          ) : (
            <p className={`text-sm ${muted}`}>Loading…</p>
          )}
        </section>

        <section className={card}>
          <h2 className="mb-3 text-lg font-semibold">Your authenticators ({factors.length} of 2)</h2>
          {factors.length === 0 ? (
            <p className={`text-sm ${muted}`}>None yet.</p>
          ) : (
            <ul className="divide-y divide-gray-200 dark:divide-gray-700">
              {factors.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-5 w-5 text-green-600" aria-hidden />
                    <div>
                      <div className="font-medium">{f.name}</div>
                      <div className={`text-xs ${muted}`}>Added {when(f.added)}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void remove(f)}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-700 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden /> Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          {!pending && factors.length < 2 && (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                placeholder={factors.length === 0 ? 'Name, e.g. My phone' : 'Name, e.g. Backup phone'}
                className={input}
                aria-label="Authenticator name"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void start()}
                className="whitespace-nowrap rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Add authenticator
              </button>
            </div>
          )}

          {pending && (
            <div className="mt-4 space-y-3">
              <p className="text-sm">1. In your authenticator app, add an account and scan this code.</p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={pending.qrCode} alt="QR code to scan with your authenticator app" className="h-48 w-48 rounded bg-white p-2" />
              <p className={`text-sm ${muted}`}>
                Can&apos;t scan? Type this key instead: <code className="break-all font-mono">{pending.secret}</code>
              </p>
              <p className="text-sm">2. Enter the 6-digit code the app shows.</p>
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void confirm(code);
                }}
              >
                <div className="sm:flex sm:justify-start">
                  <CodeBoxes resetKey={resetKey} disabled={busy} invalid={message?.kind === 'error'} onChange={setCode} onComplete={(c) => void confirm(c)} />
                </div>
                <div className="flex gap-2">
                  <button
                    type="submit"
                    disabled={busy || !code}
                    aria-busy={busy}
                    className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                  >
                    {busy ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Checking…</> : 'Confirm'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => setPending(null)} className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50">
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>

        {role?.isAdmin && (
          <section className={card}>
            <h2 className="mb-3 text-lg font-semibold">Recent code log</h2>
            {!log ? (
              <p className={`text-sm ${muted}`}>Loading…</p>
            ) : log.length === 0 ? (
              <p className={`text-sm ${muted}`}>Nothing yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className={muted}>
                    <tr>
                      <th className="py-2 pr-4 font-medium">When</th>
                      <th className="py-2 pr-4 font-medium">What</th>
                      <th className="py-2 pr-4 font-medium">Action</th>
                      <th className="py-2 font-medium">Admin id</th>
                    </tr>
                  </thead>
                  <tbody>
                    {log.map((row) => (
                      <tr key={row.id} className="border-t border-gray-200 dark:border-gray-700">
                        <td className="py-2 pr-4 whitespace-nowrap">{when(row.created_at)}</td>
                        <td className={`py-2 pr-4 ${row.event === 'code_failed' ? 'text-red-600' : ''}`}>{EVENT_LABELS[row.event] ?? row.event}</td>
                        <td className="py-2 pr-4 font-mono text-xs">{row.action}</td>
                        <td className="py-2 font-mono text-xs">{row.user_id.slice(0, 8)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>
    </ProtectedRoute>
  );
}
