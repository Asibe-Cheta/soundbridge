'use client';

/**
 * SB-5 admin code box. Watches admin requests (and the agreement countersign). When the server says
 * an authenticator code is needed, it asks for one, checks it, and repeats the original request once
 * with the upgraded sign-in. With ADMIN_MFA_ENFORCED off the server never asks, so this never shows.
 */
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import { createClient } from '@/src/lib/supabase-browser';
import {
  createSharedPrompt,
  describeAdminAction,
  isAdminCodeUrl,
  readAdminCodeError,
  withNewToken,
} from '@/src/lib/admin-code-client';

type Ask = { action: string | null; resolve: (token: string | null) => void };

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export function AdminCodePrompt() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const realFetch = useRef<typeof fetch | null>(null);

  useEffect(() => {
    const original = window.fetch;
    realFetch.current = original;
    const prompt = createSharedPrompt(
      (action) => new Promise<string | null>((resolve) => setAsk({ action, resolve })),
    );

    const patched: typeof fetch = async (input, init) => {
      const url = requestUrl(input);
      if (!isAdminCodeUrl(url, window.location.origin)) return original(input, init);

      // Keep a copy in case the request has to be sent again.
      const retryInput = input instanceof Request ? input.clone() : input;
      const response = await original(input, init);
      if (response.status !== 403) return response;

      const body = await response.clone().json().catch(() => null);
      const needed = readAdminCodeError(response.status, body);
      if (!needed) return response;
      if (needed.error === 'mfa_enrolment_required') {
        setNeedsSetup(true);
        return response;
      }
      const token = await prompt.ask(needed.action);
      if (!token) return response;
      if (retryInput instanceof Request) {
        return original(new Request(retryInput, withNewToken({ headers: retryInput.headers }, token)));
      }
      return original(retryInput, withNewToken(init, token));
    };

    window.fetch = patched;
    return () => {
      if (window.fetch === patched) window.fetch = original;
    };
  }, []);

  const close = useCallback(() => {
    ask?.resolve(null);
    setAsk(null);
    setCode('');
    setError(null);
  }, [ask]);

  const submit = useCallback(async () => {
    if (!ask || busy) return;
    setBusy(true);
    setError(null);
    try {
      const supabase = createClient();
      const { data } = await supabase.auth.getSession();
      const current = data.session?.access_token;
      if (!current) {
        setError('You are signed out. Please sign in again.');
        return;
      }
      const res = await (realFetch.current ?? fetch)('/api/admin/mfa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${current}` },
        credentials: 'include',
        body: JSON.stringify({ code, action: ask.action ?? undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.session?.access_token) {
        setError(json?.error || 'That code did not work. Please try again.');
        setCode('');
        return;
      }
      await supabase.auth.setSession({
        access_token: json.session.access_token,
        refresh_token: json.session.refresh_token,
      });
      ask.resolve(json.session.access_token);
      setAsk(null);
      setCode('');
    } catch {
      setError('Could not check the code. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }, [ask, busy, code]);

  if (!ask && !needsSetup) return null;

  const what = describeAdminAction(ask?.action ?? null);

  return (
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="admin-code-title">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 text-gray-900 shadow-xl dark:bg-gray-800 dark:text-gray-100">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-red-600" aria-hidden />
            <h2 id="admin-code-title" className="text-lg font-semibold">
              {needsSetup && !ask ? 'Set up your authenticator' : 'Enter your admin code'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => (ask ? close() : setNeedsSetup(false))}
            className="rounded p-1 text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-700"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {needsSetup && !ask ? (
          <p className="text-sm leading-6">
            Admin pages now need a code from an authenticator app, and this account does not have one yet.
            Ask the founder to switch admin codes off for a moment so you can add one on the{' '}
            <Link href="/admin/security" className="font-medium text-red-600 underline">Security</Link> page.
          </p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <p className="mb-4 text-sm leading-6 text-gray-600 dark:text-gray-300">
              {what
                ? `To ${what}, enter the 6-digit code from your authenticator app. One code covers this kind of action for 10 minutes.`
                : 'Enter the 6-digit code from your authenticator app to keep using admin pages.'}
            </p>
            <input
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]*"
              maxLength={7}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
              className="mb-3 w-full rounded-lg border border-gray-300 bg-white px-3 py-3 text-center font-mono text-2xl tracking-[0.4em] text-gray-900 focus:border-red-500 focus:outline-none dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
              aria-label="6-digit code"
            />
            {error && <p className="mb-3 text-sm text-red-600" role="alert">{error}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={close}
                className="flex-1 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium dark:border-gray-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || code.length !== 6}
                className="flex-1 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                {busy ? 'Checking…' : 'Confirm'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
