'use client';

import { useState } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { CANCELLATION_REASONS } from '@/src/lib/event-ticket-refunds';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';

type Reason = keyof typeof CANCELLATION_REASONS;

/** Organiser cancels their own upcoming event. Every buyer is refunded in full by the server. */
export function CancelEventDialog({ event, onClose, onCancelled }: {
  event: { id: string; title: string };
  onClose: () => void;
  onCancelled: (message: string) => void;
}) {
  const [reason, setReason] = useState<Reason | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!reason || !confirmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetchWithSupabaseAuth(`/api/events/${encodeURIComponent(event.id)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationReason: reason }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(typeof body?.error === 'string' ? body.error : 'Could not cancel this event. Please try again.');
      } else if (body?.success === false) {
        // Cancelled, but some refunds did not go through. Pressing again retries only those.
        setError(`The event is cancelled, but ${body.refunds?.failed ?? 'some'} refund(s) did not go through. Press the button again to retry them, or email contact@soundbridge.live.`);
      } else {
        const n = body?.refunds?.total ?? 0;
        onCancelled(n > 0
          ? `“${event.title}” is cancelled. ${n} ${n === 1 ? 'buyer is' : 'buyers are'} being refunded in full and will be told by email.`
          : `“${event.title}” is cancelled.`);
      }
    } catch {
      setError('Could not reach SoundBridge. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="cancel-event-title"
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/70 p-4"
      onClick={() => !busy && onClose()}>
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#1a1030] p-6 text-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 id="cancel-event-title" className="text-xl font-semibold">Cancel this event?</h2>
            <p className="mt-1 text-sm text-gray-300 break-words">{event.title}</p>
          </div>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose} className="text-gray-400 hover:text-white disabled:opacity-40">
            <X size={22} />
          </button>
        </div>

        <ul className="mb-5 space-y-1 rounded-xl bg-white/5 p-4 text-sm text-gray-200">
          <li>• Everyone who bought a ticket gets a full refund to the card they paid with.</li>
          <li>• Buyers and people who said they’re going are told it’s cancelled.</li>
          <li>• Tickets stop working, and nobody can buy new ones.</li>
          <li>• This cannot be undone.</li>
        </ul>

        <fieldset className="mb-5" disabled={busy}>
          <legend className="mb-2 text-sm font-semibold">Why are you cancelling?</legend>
          <div className="space-y-2">
            {(Object.entries(CANCELLATION_REASONS) as [Reason, string][]).map(([value, label]) => (
              <label key={value} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${reason === value ? 'border-pink-500 bg-pink-500/10' : 'border-white/10 hover:border-white/25'}`}>
                <input type="radio" name="cancel-reason" value={value} checked={reason === value} onChange={() => setReason(value)} className="accent-pink-500" />
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        <label className="mb-5 flex cursor-pointer items-start gap-3 text-sm text-gray-200">
          <input type="checkbox" checked={confirmed} disabled={busy} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 accent-pink-500" />
          I understand every buyer will be refunded and this cannot be undone.
        </label>

        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-lg bg-red-500/10 p-3 text-sm text-red-300">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> <span>{error}</span>
          </div>
        )}

        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button type="button" onClick={onClose} disabled={busy} className="btn-secondary disabled:opacity-40">Keep event</button>
          <button type="button" onClick={submit} disabled={!reason || !confirmed || busy}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40">
            {busy ? <><Loader2 size={16} className="animate-spin" /> Cancelling and refunding…</> : 'Cancel event and refund buyers'}
          </button>
        </div>
      </div>
    </div>
  );
}
