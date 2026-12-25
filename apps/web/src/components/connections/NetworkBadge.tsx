'use client';

import React, { useEffect, useState } from 'react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import { badgeLabel } from '@/src/lib/connection-status';

/**
 * Number of connection invitations waiting for the signed-in user ("1"…"20", then "20+").
 * Refreshes when the page changes (`refreshKey`) and when the tab regains focus.
 */
export function usePendingInvitations(enabled: boolean, refreshKey?: string) {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!enabled) {
      setCount(0);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetchWithSupabaseAuth('/api/connections/requests/pending?page=1&limit=1');
        const json = await res.json();
        if (!cancelled && res.ok) setCount(Number(json?.data?.total ?? 0));
      } catch {
        // Badge is a hint only; leave the last value.
      }
    };
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled, refreshKey]);

  return count;
}

export function NetworkBadge({ count }: { count: number }) {
  const label = badgeLabel(count);
  if (!label) return null;
  return (
    <span
      aria-label={`${label} connection invitations`}
      style={{
        background: '#DC2626',
        color: 'white',
        borderRadius: '9999px',
        fontSize: '0.7rem',
        fontWeight: 700,
        lineHeight: 1,
        padding: '0.2rem 0.45rem',
        minWidth: '1.2rem',
        textAlign: 'center',
      }}
    >
      {label}
    </span>
  );
}
