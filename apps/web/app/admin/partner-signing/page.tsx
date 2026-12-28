'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ProtectedRoute from '@/src/components/auth/ProtectedRoute';
import { useTheme } from '@/src/contexts/ThemeContext';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import { AgreementText } from '@/src/components/partner-signing/AgreementText';
import { SignaturePad } from '@/src/components/partner-signing/SignaturePad';
import { hasEnoughInk, type SignatureStrokes } from '@/src/lib/partner-signing/signature';

type Status = 'sent' | 'viewed' | 'signed' | 'revoked';

type RequestRow = {
  id: string;
  agreement_version: string;
  partner_name: string;
  partner_email: string;
  status: Status;
  created_at: string;
  viewed_at: string | null;
  signed_at: string | null;
  revoked_at: string | null;
  expires_at: string;
  pdf_path: string | null;
  emailed_at: string | null;
};

type AgreementOption = { version: string; title: string; partnerName: string; draft: boolean; text: string };
type Signer = { fullName: string; role: string; companyName: string };

type Detail = {
  request: RequestRow & { agreement_title: string; agreement_text: string; text_hash: string };
  signatures: Array<{
    party: 'soundbridge' | 'partner';
    agreement_version: string;
    text_hash: string;
    signer_name: string;
    signer_role: string;
    company_name: string;
    signed_at: string;
    ip_address: string | null;
    user_agent: string | null;
    signatureUrl: string | null;
  }>;
  pdfUrl: string | null;
};

const STATUS_STYLES: Record<Status, string> = {
  sent: 'bg-blue-500/15 text-blue-400',
  viewed: 'bg-amber-500/15 text-amber-400',
  signed: 'bg-green-500/15 text-green-400',
  revoked: 'bg-gray-500/15 text-gray-400',
};

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '';

function shownStatus(r: RequestRow): string {
  if ((r.status === 'sent' || r.status === 'viewed') && new Date(r.expires_at) <= new Date()) return 'expired';
  return r.status;
}

export default function AdminPartnerSigningPage() {
  const { theme } = useTheme();
  const dark = theme === 'dark';
  const section = `rounded-xl border p-5 sm:p-6 ${dark ? 'bg-gray-800 border-gray-700' : 'bg-white border-gray-200'}`;
  const muted = dark ? 'text-gray-400' : 'text-gray-500';
  const heading = dark ? 'text-white' : 'text-gray-900';
  const inputClass = `w-full rounded-lg border px-3 py-2 text-sm ${dark ? 'bg-gray-900 border-gray-700 text-white' : 'bg-white border-gray-300 text-gray-900'}`;
  const border = dark ? 'border-gray-700' : 'border-gray-200';

  const [rows, setRows] = useState<RequestRow[]>([]);
  const [agreements, setAgreements] = useState<AgreementOption[]>([]);
  const [signer, setSigner] = useState<Signer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [version, setVersion] = useState('');
  const [partnerName, setPartnerName] = useState('');
  const [partnerEmail, setPartnerEmail] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [strokes, setStrokes] = useState<SignatureStrokes>([]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [newLink, setNewLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [detail, setDetail] = useState<Detail | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const selected = useMemo(() => agreements.find((a) => a.version === version) ?? null, [agreements, version]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/partner-signing');
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setRows(json.requests ?? []);
      setAgreements(json.agreements ?? []);
      setSigner(json.soundbridgeSigner ?? null);
      setVersion((v) => v || json.agreements?.[0]?.version || '');
      setPartnerName((n) => n || json.agreements?.[0]?.partnerName || '');
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Failed to load');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const canCreate =
    !!selected && !selected.draft && partnerName.trim() !== '' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(partnerEmail.trim()) && agreed && hasEnoughInk(strokes) && !creating;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate) return;
    setCreating(true);
    setCreateError(null);
    setNewLink(null);
    setCopied(false);
    try {
      const res = await fetchWithSupabaseAuth('/api/admin/partner-signing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agreementVersion: version, partnerName: partnerName.trim(), partnerEmail: partnerEmail.trim(), agreed, signature: strokes }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
      setNewLink(json.signingUrl);
      setStrokes([]);
      setAgreed(false);
      await load();
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'Could not create the signing request');
    } finally {
      setCreating(false);
    }
  };

  const openDetail = useCallback(async (id: string) => {
    setActionMessage(null);
    const res = await fetchWithSupabaseAuth(`/api/admin/partner-signing/${id}`);
    const json = await res.json();
    if (res.ok) setDetail(json);
    else setActionMessage(json.error || 'Could not load');
  }, []);

  // Opened from the bell notification: show that request straight away.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('request');
    if (id && /^[0-9a-f-]{36}$/i.test(id)) openDetail(id);
  }, [openDetail]);

  const act = async (action: 'revoke' | 'resend') => {
    if (!detail) return;
    if (action === 'revoke' && !window.confirm('Withdraw this signing link? It will stop working straight away.')) return;
    setBusy(true);
    setActionMessage(null);
    try {
      const res = await fetchWithSupabaseAuth(`/api/admin/partner-signing/${detail.request.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const json = await res.json().catch(() => ({}));
      if (action === 'resend') {
        setActionMessage(json.pdfSaved && json.emailed ? 'PDF made and emailed to both parties.' : `Not fully sent (${json.error || res.status}).`);
      } else if (!res.ok) {
        setActionMessage(json.error || 'Could not withdraw');
      }
      await load();
      await openDetail(detail.request.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ProtectedRoute>
      <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
        <div>
          <h1 className={`text-2xl font-bold ${heading}`}>Partner signing</h1>
          <p className={`mt-1 text-sm ${muted}`}>
            Sign for SoundBridge, then send the partner their private link. Links work for 30 days and only once. When both parties have signed, the partner can download the signed PDF straight away, and you can download it here. It is also emailed to both when email is working.
          </p>
        </div>
        {loadError && <p className="text-sm text-red-400">{loadError}</p>}

        <form onSubmit={create} className={`${section} space-y-4`}>
          <h2 className={`text-base font-semibold ${heading}`}>New signing request</h2>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="block">
              <span className={`mb-1 block text-xs font-medium ${muted}`}>Agreement</span>
              <select
                className={inputClass}
                value={version}
                onChange={(e) => {
                  setVersion(e.target.value);
                  const a = agreements.find((x) => x.version === e.target.value);
                  if (a) setPartnerName(a.partnerName);
                }}
              >
                {agreements.map((a) => (
                  <option key={a.version} value={a.version}>
                    {a.version}
                    {a.draft ? ' (draft, cannot be sent yet)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className={`mb-1 block text-xs font-medium ${muted}`}>Partner name</span>
              <input className={inputClass} value={partnerName} onChange={(e) => setPartnerName(e.target.value)} maxLength={200} />
            </label>
            <label className="block">
              <span className={`mb-1 block text-xs font-medium ${muted}`}>Partner email (a signed copy is emailed here when email is working)</span>
              <input type="email" className={inputClass} value={partnerEmail} onChange={(e) => setPartnerEmail(e.target.value)} maxLength={320} />
            </label>
          </div>

          {selected?.draft && (
            <p className={`rounded-lg px-3 py-2 text-sm ${dark ? 'bg-amber-500/10 text-amber-300' : 'bg-amber-50 text-amber-700'}`}>
              This agreement is still marked as a draft. Add the final text and set draft to false before sending it.
            </p>
          )}

          {selected && (
            <details className={`rounded-lg border ${border} p-3`}>
              <summary className={`cursor-pointer text-sm font-medium ${heading}`}>Read the agreement: {selected.title}</summary>
              <div className={`mt-3 max-h-96 overflow-y-auto ${heading}`}>
                <AgreementText text={selected.text} />
              </div>
            </details>
          )}

          <div className={`rounded-lg border ${border} p-4 ${heading}`}>
            <p className="mb-3 text-sm">
              Signing for SoundBridge as{' '}
              <strong>
                {signer ? `${signer.fullName}, ${signer.role}, ${signer.companyName}` : '...'}
              </strong>
            </p>
            <SignaturePad strokes={strokes} onChange={setStrokes} disabled={creating} label="Signature for SoundBridge" />
            <label className="mt-3 flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
              <span>I have read and agree to this agreement, for SoundBridge Live Ltd</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={!canCreate}
            className="rounded-lg bg-gradient-to-r from-primary-red to-accent-pink px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {creating ? 'Signing...' : 'Sign for SoundBridge and create link'}
          </button>
          {createError && <p className="text-sm text-red-400">{createError}</p>}

          {newLink && (
            <div className={`rounded-lg border p-3 ${dark ? 'border-amber-700 bg-amber-500/10' : 'border-amber-300 bg-amber-50'}`}>
              <p className={`mb-1 text-xs font-semibold ${dark ? 'text-amber-300' : 'text-amber-700'}`}>
                Copy this link now. It will not be shown again.
              </p>
              <div className="flex items-center gap-2">
                <input readOnly className={`${inputClass} flex-1`} value={newLink} onFocus={(e) => e.currentTarget.select()} />
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(newLink).catch(() => undefined);
                    setCopied(true);
                  }}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium ${border} ${heading}`}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}
        </form>

        <div className={section}>
          <h2 className={`mb-4 text-base font-semibold ${heading}`}>All signing requests</h2>
          {rows.length === 0 ? (
            <p className={`text-sm ${muted}`}>None yet.</p>
          ) : (
            <div className="space-y-2">
              {rows.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => openDetail(r.id)}
                  className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-left ${border} ${detail?.request.id === r.id ? 'ring-2 ring-pink-500/50' : ''}`}
                >
                  <span className={`text-sm font-medium ${heading}`}>
                    {r.partner_name} <span className={`font-normal ${muted}`}>({r.agreement_version})</span>
                  </span>
                  <span className={`text-xs ${muted}`}>
                    Created {when(r.created_at)}
                    {r.signed_at ? `, signed ${when(r.signed_at)}` : `, expires ${when(r.expires_at)}`}
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[r.status]}`}>{shownStatus(r)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {detail && (
          <div className={`${section} space-y-4 ${heading}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">{detail.request.agreement_title}</h2>
                <p className={`text-xs ${muted}`}>
                  Version {detail.request.agreement_version}. Text SHA-256: <span className="break-all font-mono">{detail.request.text_hash}</span>
                </p>
                <p className={`text-xs ${muted}`}>
                  Partner email {detail.request.partner_email}. {detail.request.emailed_at ? `Signed copy emailed ${when(detail.request.emailed_at)}.` : ''}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {detail.pdfUrl && (
                  <a href={detail.pdfUrl} className={`rounded-lg border px-3 py-2 text-sm font-medium ${border}`}>
                    Download signed PDF
                  </a>
                )}
                {detail.request.status === 'signed' && (
                  <button type="button" disabled={busy} onClick={() => act('resend')} className={`rounded-lg border px-3 py-2 text-sm font-medium ${border} disabled:opacity-50`}>
                    {detail.pdfUrl ? 'Make PDF and email again' : 'Make PDF and email'}
                  </button>
                )}
                {(detail.request.status === 'sent' || detail.request.status === 'viewed') && (
                  <button type="button" disabled={busy} onClick={() => act('revoke')} className="rounded-lg border border-red-500/50 px-3 py-2 text-sm font-medium text-red-400 disabled:opacity-50">
                    Withdraw link
                  </button>
                )}
              </div>
            </div>
            {actionMessage && <p className={`text-sm ${muted}`}>{actionMessage}</p>}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {(['soundbridge', 'partner'] as const).map((party) => {
                const s = detail.signatures.find((x) => x.party === party);
                return (
                  <div key={party} className={`rounded-lg border p-3 ${border}`}>
                    <p className="text-sm font-semibold">{party === 'soundbridge' ? 'SoundBridge' : 'Partner'}</p>
                    {s ? (
                      <>
                        {s.signatureUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={s.signatureUrl} alt={`Signature of ${s.signer_name}`} className="my-2 w-full max-w-xs rounded bg-white" />
                        )}
                        <p className="text-sm">
                          {s.signer_name}, {s.signer_role}, {s.company_name}
                        </p>
                        <p className={`text-xs ${muted}`}>Signed {when(s.signed_at)}</p>
                        <p className={`break-all text-xs ${muted}`}>
                          IP {s.ip_address ?? 'unknown'}. {s.user_agent ?? ''}
                        </p>
                      </>
                    ) : (
                      <p className={`text-sm ${muted}`}>Not signed yet.</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </ProtectedRoute>
  );
}
