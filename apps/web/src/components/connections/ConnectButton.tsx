'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Clock, Loader2, UserPlus, X } from 'lucide-react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';

type State = 'loading' | 'none' | 'pending_sent' | 'pending_received' | 'connected' | 'self' | 'error';

type Props = {
  userId: string;
  userName: string;
  className?: string;
  /** Called when this action made the signed-in user follow the person (send or accept). */
  onFollowed?: () => void;
};

async function postJson(url: string, body?: object) {
  const res = await fetchWithSupabaseAuth(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, json };
}

/**
 * LinkedIn-style Connect button for someone else's profile:
 * Connect → Pending (click to withdraw) · Accept / Ignore when they asked you · Connected.
 */
export function ConnectButton({ userId, userName, className = '', onFollowed }: Props) {
  const [state, setState] = useState<State>('loading');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const onFollowedRef = useRef(onFollowed);
  onFollowedRef.current = onFollowed;

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showToast = (text: string) => {
    setToast(text);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  };
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const load = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetchWithSupabaseAuth(`/api/connections/status/${encodeURIComponent(userId)}`);
      const json = await res.json();
      if (!res.ok || !json?.success) throw new Error(json?.error || 'status failed');
      setRequestId(json.data.request_id ?? null);
      setState(json.data.state);
    } catch {
      setState('error');
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  const connect = async () => {
    setActing(true);
    try {
      const { ok, json } = await postJson('/api/connections/request', { recipient_id: userId });
      if (ok) {
        setRequestId(json?.data?.request?.id ?? null);
        setState('pending_sent');
        onFollowedRef.current?.();
        showToast(`Invitation sent to ${userName}`);
      } else if (json?.error === 'Connection request already exists') {
        await load();
      } else {
        showToast("Couldn't send invitation. Try again.");
      }
    } finally {
      setActing(false);
    }
  };

  const withdraw = async () => {
    if (!requestId) return;
    setActing(true);
    try {
      const { ok } = await postJson(`/api/connections/requests/${encodeURIComponent(requestId)}/cancel`);
      if (ok) {
        setRequestId(null);
        setState('none');
        showToast('Invitation withdrawn');
      } else {
        showToast("Couldn't withdraw. Try again.");
      }
    } finally {
      setConfirmWithdraw(false);
      setActing(false);
    }
  };

  const respond = async (action: 'accept' | 'decline') => {
    if (!requestId) return;
    setActing(true);
    try {
      const { ok } = await postJson(`/api/connections/requests/${encodeURIComponent(requestId)}/${action}`);
      if (ok && action === 'accept') {
        setState('connected');
        onFollowedRef.current?.();
        showToast(`You're now connected with ${userName}`);
      } else if (ok) {
        setRequestId(null);
        setState('none');
      } else {
        showToast("Something went wrong. Try again.");
      }
    } finally {
      setActing(false);
    }
  };

  if (state === 'self' || state === 'error') return null;

  const base = 'flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-60';

  return (
    <div className={className}>
      {toast ? (
        <p role="status" className="mb-2 rounded-lg border border-green-500/30 bg-green-500/10 px-3 py-2 text-xs text-green-300">
          {toast}
        </p>
      ) : null}

      {state === 'loading' ? (
        <button type="button" disabled className={`${base} border border-gray-600 text-gray-400`}>
          <Loader2 className="h-4 w-4 animate-spin" />
        </button>
      ) : state === 'none' ? (
        <button type="button" onClick={connect} disabled={acting} className={`${base} border border-gray-500 text-white hover:bg-gray-700/50`}>
          {acting ? <Loader2 className="h-4 w-4 animate-spin" /> : (<><UserPlus className="h-4 w-4" />Connect</>)}
        </button>
      ) : state === 'pending_sent' ? (
        confirmWithdraw ? (
          <div className="rounded-lg border border-gray-600 bg-gray-900/80 p-3 text-left">
            <p className="mb-3 text-sm text-gray-200">Withdraw your invitation to {userName}?</p>
            <div className="flex gap-2">
              <button type="button" onClick={withdraw} disabled={acting} className="flex-1 rounded-lg bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50">
                {acting ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : 'Withdraw'}
              </button>
              <button type="button" onClick={() => setConfirmWithdraw(false)} disabled={acting} className="flex-1 rounded-lg border border-gray-600 px-3 py-2 text-sm text-gray-300 hover:bg-gray-700">
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmWithdraw(true)} className={`${base} border border-gray-600 bg-gray-700/40 text-gray-300 hover:bg-gray-700/70`} title="Click to withdraw">
            <Clock className="h-4 w-4" />Pending
          </button>
        )
      ) : state === 'pending_received' ? (
        <div className="flex gap-2">
          <button type="button" onClick={() => respond('accept')} disabled={acting} className={`${base} bg-red-600 text-white hover:bg-red-700`}>
            {acting ? <Loader2 className="h-4 w-4 animate-spin" /> : (<><Check className="h-4 w-4" />Accept</>)}
          </button>
          <button type="button" onClick={() => respond('decline')} disabled={acting} className={`${base} border border-gray-600 text-gray-300 hover:bg-gray-700`}>
            <X className="h-4 w-4" />Ignore
          </button>
        </div>
      ) : (
        <button type="button" disabled className={`${base} border border-green-500/40 bg-green-500/10 text-green-300`}>
          <Check className="h-4 w-4" />Connected
        </button>
      )}
    </div>
  );
}
