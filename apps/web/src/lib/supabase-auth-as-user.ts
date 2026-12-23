/**
 * Calls Supabase Auth's MFA endpoints as the signed-in user (their own access token), from the server.
 * Used so every code check passes through our server, where it is rate-limited and logged.
 */
export async function authAsUser(
  accessToken: string,
  path: string,
  init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown },
): Promise<{ ok: boolean; status: number; data: any }> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) throw new Error('Supabase environment variables are not configured');
  const response = await fetch(`${url}/auth/v1${path}`, {
    method: init.method,
    headers: { apikey: anon, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}
