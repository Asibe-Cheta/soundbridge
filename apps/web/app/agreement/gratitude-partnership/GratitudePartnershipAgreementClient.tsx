'use client';

import Image from 'next/image';
import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  GRATITUDE_PARTNERSHIP_AGREEMENT_TEXT,
  GRATITUDE_PARTNERSHIP_CONFIG,
} from './gratitudePartnershipLegalText';

const C = GRATITUDE_PARTNERSHIP_CONFIG;

type SignedState = {
  fullName: string;
  agreedAt: string;
  bankAccountLast4: string;
};

export function GratitudePartnershipAgreementClient() {
  const [fullName, setFullName] = useState('');
  const [organisation, setOrganisation] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [typedSignature, setTypedSignature] = useState('');

  const [bankAccountName, setBankAccountName] = useState('');
  const [bankName, setBankName] = useState('');
  const [bankAccountNumber, setBankAccountNumber] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signed, setSigned] = useState<SignedState | null>(null);

  const canSign =
    fullName.trim().length > 1 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) &&
    phone.trim().length > 6 &&
    agreed &&
    typedSignature.trim().length > 1 &&
    bankAccountName.trim().length > 1 &&
    bankName.trim().length > 1 &&
    /^\d{10}$/.test(bankAccountNumber.trim());

  const handleSign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSign || submitting) return;

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/agreement/gratitude-partnership', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: fullName.trim(),
          organisation: organisation.trim() || null,
          email: email.trim(),
          phone: phone.trim(),
          agreed,
          typedSignature: typedSignature.trim(),
          bankAccountName: bankAccountName.trim(),
          bankName: bankName.trim(),
          bankAccountNumber: bankAccountNumber.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setError(data?.error || 'Could not save your signature. Please try again.');
        return;
      }
      setSigned({
        fullName: data.fullName,
        agreedAt: data.agreedAt,
        bankAccountLast4: data.bankAccountLast4,
      });
    } catch {
      setError('Could not save your signature. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  if (signed) {
    const signedDate = new Date(signed.agreedAt).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
    return (
      <article className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-sm sm:p-8">
        <div className="flex flex-col items-center py-6 text-center">
          <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-[hsl(var(--primary))]">
            <CheckCircle2 className="h-7 w-7 text-[hsl(var(--primary-foreground))]" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            Thanks {signed.fullName.split(' ')[0]}, you&apos;re all signed up!
          </h1>
          <p className="mt-2 max-w-sm text-sm text-[hsl(var(--muted-foreground))]">
            A copy of this agreement has been emailed to you. SoundBridge will be in touch about
            the speaking slot and flyers before the event.
          </p>

          <div className="mt-8 w-full max-w-xs rounded-xl border border-dashed border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] px-5 py-4">
            <p className="font-serif text-2xl italic">{signed.fullName}</p>
            <p className="mt-1 text-xs font-medium uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
              Signed {signedDate}
            </p>
          </div>

          <p className="mt-6 text-xs text-[hsl(var(--muted-foreground))]">
            Financial support will be paid to the account ending{' '}
            <span className="font-medium text-[hsl(var(--foreground))]">{signed.bankAccountLast4}</span>.
          </p>

          <button
            type="button"
            onClick={() => window.print()}
            className="mt-8 w-full max-w-xs rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-3 text-sm font-semibold transition hover:bg-[hsl(var(--muted))] print:hidden"
          >
            Save / print confirmation
          </button>
        </div>
      </article>
    );
  }

  return (
    <article className="rounded-2xl border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-5 shadow-sm sm:p-8">
      <header className="mb-8 text-center">
        <div className="mb-4 flex justify-center">
          <Image
            src="/images/logos/logo-trans-lockup.png"
            alt="SoundBridge"
            width={180}
            height={48}
            className="h-10 w-auto"
            priority
          />
        </div>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Partnership Agreement</h1>
        <p className="mx-auto mt-2 max-w-md text-sm text-[hsl(var(--muted-foreground))]">
          Partnership agreement between SoundBridge and {C.organiserName} (@{C.organiserUsername})
          for the {C.eventName} event. Please read through this, and if you&apos;re happy with it,
          fill in your details and sign at the bottom.
        </p>
      </header>

      <section className="space-y-6">
        <div className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] p-4 sm:p-5">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
            Event
          </h2>
          <dl className="grid gap-2 text-sm">
            <div className="flex items-baseline justify-between gap-3 border-b border-[hsl(var(--border))] pb-2">
              <dt className="text-[hsl(var(--muted-foreground))]">Event</dt>
              <dd className="font-medium">{C.eventName} live recording concert</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 border-b border-[hsl(var(--border))] pb-2 pt-1">
              <dt className="text-[hsl(var(--muted-foreground))]">When</dt>
              <dd className="font-medium">
                {C.eventDateLabel}, {C.eventTimeLabel}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 pt-1">
              <dt className="text-[hsl(var(--muted-foreground))]">Where</dt>
              <dd className="font-medium">
                {C.venue}, {C.eventCity}
              </dd>
            </div>
          </dl>
        </div>

        <div className="overflow-hidden rounded-xl border border-[hsl(var(--border))]">
          <Image
            src="/images/events/gratitude-flyer.png"
            alt={`${C.eventName} event flyer`}
            width={1179}
            height={1465}
            className="h-auto w-full"
          />
        </div>

        <div
          className="rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.35)] p-4 text-sm leading-relaxed sm:p-5"
          aria-label="Agreement text"
        >
          {GRATITUDE_PARTNERSHIP_AGREEMENT_TEXT.split('\n\n').map((para, i) => (
            <p key={i} className="mb-3 whitespace-pre-wrap last:mb-0">
              {para}
            </p>
          ))}
        </div>
      </section>

      <form onSubmit={handleSign} className="mt-8 space-y-5 border-t border-[hsl(var(--border))] pt-6">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
          Your details
        </h2>

        <label className="block text-sm">
          <span className="mb-1 block text-[hsl(var(--muted-foreground))]">Full name</span>
          <input
            className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            autoComplete="name"
          />
        </label>

        <label className="block text-sm">
          <span className="mb-1 block text-[hsl(var(--muted-foreground))]">Organisation (optional)</span>
          <input
            className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]"
            value={organisation}
            onChange={(e) => setOrganisation(e.target.value)}
            autoComplete="organization"
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block text-[hsl(var(--muted-foreground))]">Email</span>
            <input
              type="email"
              className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-[hsl(var(--muted-foreground))]">Phone</span>
            <input
              type="tel"
              className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              autoComplete="tel"
            />
          </label>
        </div>

        <h2 className="text-sm font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
          Payment details (for the NGN 100,000 financial support)
        </h2>
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          Stored securely, used only to pay this contribution. Never shown in full again after you
          submit.
        </p>

        <label className="block text-sm">
          <span className="mb-1 block text-[hsl(var(--muted-foreground))]">Account name</span>
          <input
            className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]"
            value={bankAccountName}
            onChange={(e) => setBankAccountName(e.target.value)}
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block text-[hsl(var(--muted-foreground))]">Bank name</span>
            <input
              className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-[hsl(var(--muted-foreground))]">Account number (10 digits)</span>
            <input
              inputMode="numeric"
              maxLength={10}
              className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 text-sm text-[hsl(var(--foreground))]"
              value={bankAccountNumber}
              onChange={(e) => setBankAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
            />
          </label>
        </div>

        <h2 className="text-sm font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
          Sign the agreement
        </h2>

        <label className="block text-sm">
          <span className="mb-1 block text-[hsl(var(--muted-foreground))]">
            Type your full name to sign
          </span>
          <input
            className="w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-3 py-2.5 font-serif text-base italic text-[hsl(var(--foreground))]"
            value={typedSignature}
            onChange={(e) => setTypedSignature(e.target.value)}
            placeholder={`e.g. ${C.organiserName}`}
          />
        </label>

        <label className="flex cursor-pointer items-start gap-2.5 text-sm text-[hsl(var(--muted-foreground))]">
          <input
            type="checkbox"
            checked={agreed}
            onChange={(e) => setAgreed(e.target.checked)}
            className="mt-0.5 h-4 w-4 flex-shrink-0 rounded border-[hsl(var(--border))] accent-[hsl(var(--primary))]"
          />
          I have read and agree to this agreement
        </label>

        {error ? (
          <p
            className="rounded-lg border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-200"
            role="alert"
          >
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={!canSign || submitting}
          className="w-full rounded-xl bg-[hsl(var(--primary))] px-4 py-3 text-sm font-semibold text-[hsl(var(--primary-foreground))] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submitting ? 'Signing…' : 'Sign Agreement'}
        </button>
      </form>
    </article>
  );
}
