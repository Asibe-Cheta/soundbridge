'use client';

import { useEffect, useState } from 'react';
import { fetchWithSupabaseAuth } from '@/src/lib/fetch-with-supabase-auth';
import type { AdminRole } from '@/src/lib/admin-landing';

export function useAdminRole(): { role: AdminRole | null; loading: boolean; error: string | null } {
  const [role, setRole] = useState<AdminRole | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchWithSupabaseAuth('/api/admin/me');
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
        if (!cancelled) setRole({ isAdmin: Boolean(json.isAdmin), isProductViewerOnly: Boolean(json.isProductViewerOnly) });
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load role');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { role, loading, error };
}
