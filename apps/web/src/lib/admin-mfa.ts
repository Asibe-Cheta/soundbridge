/**
 * SB-5: authenticator codes for the web admin, using Supabase's built-in TOTP MFA.
 *
 * One switch: ADMIN_MFA_ENFORCED must be exactly 'true'. Anything else (or unset) = off, and then
 * nothing here blocks anything or touches the database: every admin route behaves as before.
 *
 * When on:
 *  - requireAdmin() refuses sessions that were not checked with a code (Supabase level aal2).
 *  - requireRecentAdminCode() refuses risky actions unless THIS session had a successful code
 *    through /api/admin/mfa/verify in the last 10 minutes, by our own server-side record.
 *
 * Codes and secrets are never logged or stored by us.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const ADMIN_CODE_WINDOW_MINUTES = 10;

export const ADMIN_MFA_ERRORS = {
  /** Signed in, has an authenticator, but this session has not entered a code yet. */
  required: 'mfa_required',
  /** Signed in as admin, but no authenticator is set up. Cannot be fixed from the site while on. */
  enrolmentRequired: 'mfa_enrolment_required',
  /** A risky action needs a code from the last 10 minutes. */
  stepUpRequired: 'mfa_step_up_required',
} as const;

export type AdminMfaEventKind =
  | 'enrolled'
  | 'factor_removed'
  | 'code_ok'
  | 'code_failed'
  | 'step_up_required';

export type FreshMfaResult = { ok: true } | { ok: false; status: number; error: string; action?: string };

export function isAdminMfaEnforced(env: Record<string, string | undefined> = process.env): boolean {
  return env.ADMIN_MFA_ENFORCED === 'true';
}

/**
 * Reads the claims of an access token that getUser() has ALREADY checked with the Auth server.
 * Never use this on a token that has not been checked: it does not verify the signature itself.
 */
export function readCheckedTokenClaims(token: string | null | undefined): { aal: string | null; sessionId: string | null } {
  try {
    const payload = token?.split('.')[1];
    if (!payload) return { aal: null, sessionId: null };
    const json = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return {
      aal: typeof json.aal === 'string' ? json.aal : null,
      sessionId: typeof json.session_id === 'string' ? json.session_id : null,
    };
  } catch {
    return { aal: null, sessionId: null };
  }
}

export type TotpFactor = { id: string; friendly_name?: string | null; factor_type: string; status: string; created_at?: string };

export async function listTotpFactors(service: SupabaseClient, userId: string): Promise<TotpFactor[] | null> {
  const { data, error } = await service.auth.admin.mfa.listFactors({ userId });
  if (error) {
    console.error('[admin-mfa] could not list factors for', userId, error.message);
    return null;
  }
  return ((data?.factors ?? []) as TotpFactor[]).filter((f) => f.factor_type === 'totp');
}

export async function hasVerifiedTotpFactor(service: SupabaseClient, userId: string): Promise<boolean | null> {
  const factors = await listTotpFactors(service, userId);
  return factors === null ? null : factors.some((f) => f.status === 'verified');
}

/** Records one event. Never throws, never blocks the request, never receives a code. */
export async function logAdminMfaEvent(
  service: SupabaseClient,
  entry: { userId: string; sessionId: string | null; action: string; event: AdminMfaEventKind },
): Promise<void> {
  try {
    const { error } = await service.from('admin_mfa_events').insert({
      user_id: entry.userId,
      session_id: entry.sessionId,
      action: entry.action,
      event: entry.event,
    });
    if (error) console.error('[admin-mfa] log failed:', entry.event, entry.action, error.message);
  } catch (error) {
    console.error('[admin-mfa] log failed:', entry.event, entry.action, (error as Error).message);
  }
}

/**
 * Put straight after requireAdmin() in every risky route. Off = always ok, with no database call.
 */
export async function requireRecentAdminCode(
  admin: { userId: string; sessionId: string | null; serviceClient: SupabaseClient },
  action: string,
  now: Date = new Date(),
): Promise<FreshMfaResult> {
  if (!isAdminMfaEnforced()) return { ok: true };

  const refuse = async (): Promise<FreshMfaResult> => {
    await logAdminMfaEvent(admin.serviceClient, { userId: admin.userId, sessionId: admin.sessionId, action, event: 'step_up_required' });
    return { ok: false, status: 403, error: ADMIN_MFA_ERRORS.stepUpRequired, action };
  };
  if (!admin.sessionId) return refuse();

  const since = new Date(now.getTime() - ADMIN_CODE_WINDOW_MINUTES * 60 * 1000).toISOString();
  const { data, error } = await admin.serviceClient
    .from('admin_mfa_events')
    .select('id')
    .eq('user_id', admin.userId)
    .eq('session_id', admin.sessionId)
    .eq('event', 'code_ok')
    .gte('created_at', since)
    .limit(1);

  if (error) {
    console.error('[admin-mfa] step-up lookup failed:', action, error.message);
    return { ok: false, status: 500, error: 'Could not check your admin code. Please try again.' };
  }
  return data && data.length > 0 ? { ok: true } : refuse();
}
