'use client';

import { useEffect, useState } from 'react';
import { AgreementText } from '@/src/components/partner-signing/AgreementText';
import { SignaturePad } from '@/src/components/partner-signing/SignaturePad';
import { canSign, signerFieldsProblem } from '@/src/lib/partner-signing/rules';
import { hasEnoughInk, type SignatureStrokes } from '@/src/lib/partner-signing/signature';

type Agreement = {
  title: string;
  version: string;
  partnerName: string;
  text: string;
  textHash: string;
  soundbridge: { fullName: string; role: string; companyName: string; signedAt: string };
};

type State =
  | { kind: 'loading' }
  | { kind: 'invalid' }
  | { kind: 'slow_down' }
  | { kind: 'ready'; agreement: Agreement }
  | { kind: 'done'; agreement: Agreement; signedAt: string; emailed: boolean; downloadUrl: string | null };

const card = 'rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 sm:p-8';
const input =
  'w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-base focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))]';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function SignClient({ token }: { token: string }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [strokes, setStrokes] = useState<SignatureStrokes>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/sign/${encodeURIComponent(token)}`, { cache: 'no-store' });
        if (cancelled) return;
        if (res.status === 429) return setState({ kind: 'slow_down' });
        if (!res.ok) return setState({ kind: 'invalid' });
        const agreement = (await res.json()) as Agreement;
        if (!cancelled) setState({ kind: 'ready', agreement });
      } catch {
        if (!cancelled) setState({ kind: 'invalid' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const fields = { fullName, role, companyName, agreed };
  const ready = canSign(fields, strokes) && !submitting;
  const hint = signerFieldsProblem(fields) ?? (hasEnoughInk(strokes) ? null : 'Please draw your signature in the box.');

  const sign = async () => {
    if (state.kind !== 'ready' || !ready) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/sign/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, textHash: state.agreement.textHash, signature: strokes }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 404) return setState({ kind: 'invalid' });
      if (!res.ok) return setError(data.error || 'Could not sign. Please try again.');
      setState({ kind: 'done', agreement: state.agreement, signedAt: new Date().toISOString(), emailed: data.emailed === true, downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : null });
    } catch {
      setError('Could not sign. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (state.kind === 'loading') {
    return <div className={`${card} text-center text-sm text-[hsl(var(--muted-foreground))]`}>Loading the agreement...</div>;
  }

  if (state.kind === 'invalid' || state.kind === 'slow_down') {
    return (
      <div className={`${card} text-center`}>
        <h1 className="text-lg font-semibold">
          {state.kind === 'slow_down' ? 'Please wait a moment' : 'This link is not active'}
        </h1>
        <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
          {state.kind === 'slow_down'
            ? 'Too many attempts were made from your connection. Please wait a few minutes and reload the page.'
            : 'This signing link has expired, has been withdrawn, or has already been used. If you need a new one, please contact SoundBridge at contact@soundbridge.live.'}
        </p>
      </div>
    );
  }

  if (state.kind === 'done') {
    return (
      <div className={`${card} text-center`}>
        <h1 className="text-xl font-semibold">Agreement signed</h1>
        <p className="mt-3 text-sm text-[hsl(var(--muted-foreground))]">
          Thank you, {fullName.trim()}. {state.agreement.title} was signed on {formatDate(state.signedAt)}.
        </p>
        {state.downloadUrl ? (
          <>
            <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
              Download your signed copy below and keep it for your records. The download works for 1 hour.
            </p>
            <a
              href={state.downloadUrl}
              className="mt-4 inline-block rounded-lg bg-[hsl(var(--primary))] px-5 py-3 text-base font-semibold text-[hsl(var(--primary-foreground))]"
            >
              Download signed copy
            </a>
          </>
        ) : (
          <p className="mt-2 text-sm text-[hsl(var(--muted-foreground))]">
            Your signature is recorded. SoundBridge will send you a signed copy.
          </p>
        )}
        {state.emailed && (
          <p className="mt-3 text-sm text-[hsl(var(--muted-foreground))]">A copy has also been emailed to you.</p>
        )}
        <p className="mt-3 text-sm text-[hsl(var(--muted-foreground))]">This link can no longer be used.</p>
      </div>
    );
  }

  const { agreement } = state;
  return (
    <div className="space-y-5">
      <header>
        <p className="text-xs font-medium uppercase tracking-wide text-[hsl(var(--muted-foreground))]">SoundBridge Live Ltd</p>
        <h1 className="mt-1 text-xl font-semibold sm:text-2xl">{agreement.title}</h1>
        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">Version {agreement.version}</p>
      </header>

      <section className={card} aria-label="Agreement text">
        <AgreementText text={agreement.text} />
      </section>

      <section className={card} aria-label="Signed for SoundBridge">
        <h2 className="text-base font-semibold">Signed for {agreement.soundbridge.companyName}</h2>
        <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
          {agreement.soundbridge.fullName}, {agreement.soundbridge.role}, on {formatDate(agreement.soundbridge.signedAt)}
        </p>
      </section>

      <section className={`${card} space-y-4`} aria-label="Your signature">
        <h2 className="text-base font-semibold">Sign for {agreement.partnerName}</h2>

        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">Full name</span>
          <input className={input} value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" maxLength={200} />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">Role</span>
          <input className={input} value={role} onChange={(e) => setRole(e.target.value)} autoComplete="organization-title" maxLength={200} placeholder="For example, Director" />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-sm font-medium">Company legal name</span>
          <input className={input} value={companyName} onChange={(e) => setCompanyName(e.target.value)} autoComplete="organization" maxLength={200} />
        </label>

        <SignaturePad strokes={strokes} onChange={setStrokes} disabled={submitting} />

        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I have read and agree to this agreement</span>
        </label>

        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          When you sign, we record your name, role, company, signature, the date and time, your IP address and your browser
          details, as evidence of signing. You can download a signed copy straight after signing.
        </p>

        {error && <p className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-500">{error}</p>}

        <button
          type="button"
          onClick={sign}
          disabled={!ready}
          className="w-full rounded-lg bg-[hsl(var(--primary))] px-4 py-3 text-base font-semibold text-[hsl(var(--primary-foreground))] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? 'Signing...' : 'Sign'}
        </button>
        {!ready && !submitting && hint && <p className="text-center text-xs text-[hsl(var(--muted-foreground))]">{hint}</p>}
      </section>
    </div>
  );
}
