/**
 * One push per phone for broadcasts. The same Expo token can sit on several accounts
 * (someone signed in to two accounts on one phone). We send once per token, to the account
 * that signed in most recently, which is the one actually using the phone, so their in-app
 * copy and any per-user record land on the right account.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type TokenRow = { id: string; expo_push_token: string };

/** Pure: keep one row per token, preferring the latest sign-in; unknown times lose; ties keep list order. */
export function pickOnePerDevice<T extends TokenRow>(rows: T[], lastSignIn: Map<string, number>): T[] {
  const best = new Map<string, T>();
  for (const row of rows) {
    const current = best.get(row.expo_push_token);
    if (!current) {
      best.set(row.expo_push_token, row);
      continue;
    }
    const a = lastSignIn.get(current.id) ?? -Infinity;
    const b = lastSignIn.get(row.id) ?? -Infinity;
    if (b > a) best.set(row.expo_push_token, row);
  }
  // Keep the original order of the chosen rows.
  const chosen = new Set(best.values());
  return rows.filter((r) => chosen.has(r));
}

/**
 * Looks up last sign-in only for accounts that share a token (usually a handful), with the
 * service client. If a lookup fails, that account just counts as "unknown" and the rest
 * still works.
 */
export async function onePerDevice<T extends TokenRow>(supabase: SupabaseClient<any>, rows: T[]): Promise<T[]> {
  const byToken = new Map<string, string[]>();
  for (const r of rows) byToken.set(r.expo_push_token, [...(byToken.get(r.expo_push_token) ?? []), r.id]);
  const sharedIds = [...byToken.values()].filter((ids) => ids.length > 1).flat();

  const lastSignIn = new Map<string, number>();
  for (let i = 0; i < sharedIds.length; i += 10) {
    const results = await Promise.all(
      sharedIds.slice(i, i + 10).map(async (id) => {
        try {
          const { data } = await supabase.auth.admin.getUserById(id);
          const at = data?.user?.last_sign_in_at ? Date.parse(data.user.last_sign_in_at) : NaN;
          return [id, at] as const;
        } catch {
          return [id, NaN] as const;
        }
      }),
    );
    for (const [id, at] of results) if (Number.isFinite(at)) lastSignIn.set(id, at);
  }
  return pickOnePerDevice(rows, lastSignIn);
}
