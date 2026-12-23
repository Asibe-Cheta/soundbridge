/**
 * SB-5: what the /api/admin/mfa/* routes do, kept here so it can be tested without a server.
 * Each function returns { status, body } for the route to send back. Codes are never logged.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ADMIN_CODE_WINDOW_MINUTES,
  ADMIN_MFA_ERRORS,
  isAdminMfaEnforced,
  listTotpFactors,
  logAdminMfaEvent,
  readCheckedTokenClaims,
  requireRecentAdminCode,
} from '@/src/lib/admin-mfa';

export type MfaAdmin = {
  userId: string;
  sessionId: string | null;
  aal: string | null;
  accessToken: string | null;
  serviceClient: SupabaseClient<any>;
};

export type AuthAsUserFn = (
  accessToken: string,
  path: string,
  init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown },
) => Promise<{ ok: boolean; status: number; data: any }>;

export type MfaReply = { status: number; body: Record<string, unknown> };

export const MAX_CODE_FAILURES = 5;
const reply = (status: number, body: Record<string, unknown>): MfaReply => ({ status, body });
const ACTION_RE = /^[a-z_]{1,40}$/;

/**
 * Supabase Auth sends the QR code as raw SVG markup (its browser library adds a data: prefix, but we
 * call the REST API directly). Turn it into an image address every browser can show: percent-encoded,
 * so characters like # and < do not break it in Safari.
 */
export function qrCodeImageSrc(raw: unknown): string {
  let svg = String(raw ?? '').trim();
  if (/^data:image\/svg\+xml;base64,/i.test(svg)) return svg;
  const prefixed = svg.match(/^data:image\/svg\+xml(?:;[^,]*)?,/i);
  if (prefixed) {
    svg = svg.slice(prefixed[0].length);
    try {
      if (/%[0-9a-f]{2}/i.test(svg) && !svg.includes('<')) svg = decodeURIComponent(svg);
    } catch {
      /* keep as is */
    }
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** POST /api/admin/mfa/verify */
export async function verifyAdminCode(
  admin: MfaAdmin,
  input: { code?: unknown; action?: unknown; factorId?: unknown },
  authAsUser: AuthAsUserFn,
  now: Date = new Date(),
): Promise<MfaReply> {
  if (!admin.accessToken) return reply(401, { error: 'Please sign in again.' });
  const code = String(input.code ?? '').replace(/\s+/g, '');
  const action = typeof input.action === 'string' && ACTION_RE.test(input.action) ? input.action : 'sign_in';
  if (!/^\d{6}$/.test(code)) return reply(400, { error: 'Enter the 6-digit code from your authenticator app.' });

  const since = new Date(now.getTime() - ADMIN_CODE_WINDOW_MINUTES * 60 * 1000).toISOString();
  const { count, error: countError } = await admin.serviceClient
    .from('admin_mfa_events')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', admin.userId)
    .eq('event', 'code_failed')
    .gte('created_at', since);
  if (countError) return reply(500, { error: 'Could not check your code. Please try again.' });
  if ((count ?? 0) >= MAX_CODE_FAILURES) {
    return reply(429, { error: `Too many wrong codes. Wait ${ADMIN_CODE_WINDOW_MINUTES} minutes and try again.` });
  }

  const factors = await listTotpFactors(admin.serviceClient, admin.userId);
  if (factors === null) return reply(500, { error: 'Could not check your code. Please try again.' });
  // A just-added (unconfirmed) authenticator is confirmed here too, by naming it.
  const candidates =
    typeof input.factorId === 'string'
      ? factors.filter((f) => f.id === input.factorId)
      : factors.filter((f) => f.status === 'verified');
  if (candidates.length === 0) {
    return reply(404, { error: 'No authenticator is set up on this account.', code: ADMIN_MFA_ERRORS.enrolmentRequired });
  }

  // Two devices each have their own secret, so try each one.
  for (const factor of candidates) {
    const challenge = await authAsUser(admin.accessToken, `/factors/${factor.id}/challenge`, { method: 'POST' });
    if (!challenge.ok || !challenge.data?.id) continue;
    const verified = await authAsUser(admin.accessToken, `/factors/${factor.id}/verify`, {
      method: 'POST',
      body: { challenge_id: challenge.data.id, code },
    });
    if (!verified.ok || !verified.data?.access_token) continue;

    const session = verified.data;
    const sessionId = readCheckedTokenClaims(session.access_token).sessionId ?? admin.sessionId;
    if (factor.status !== 'verified') {
      await logAdminMfaEvent(admin.serviceClient, { userId: admin.userId, sessionId, action, event: 'enrolled' });
    }
    await logAdminMfaEvent(admin.serviceClient, { userId: admin.userId, sessionId, action, event: 'code_ok' });
    return reply(200, {
      success: true,
      valid_for_minutes: ADMIN_CODE_WINDOW_MINUTES,
      session: {
        access_token: session.access_token,
        refresh_token: session.refresh_token,
        expires_in: session.expires_in,
        expires_at: session.expires_at,
      },
    });
  }

  await logAdminMfaEvent(admin.serviceClient, { userId: admin.userId, sessionId: admin.sessionId, action, event: 'code_failed' });
  return reply(401, { error: 'That code is not right. Check the time on your phone and try the newest code.' });
}

/** GET /api/admin/mfa/factors */
export async function listAdminFactors(admin: MfaAdmin): Promise<MfaReply> {
  const factors = await listTotpFactors(admin.serviceClient, admin.userId);
  if (factors === null) return reply(500, { error: 'Could not load your authenticators.' });
  return reply(200, {
    enforced: isAdminMfaEnforced(),
    codeChecked: admin.aal === 'aal2',
    factors: factors
      .filter((f) => f.status === 'verified')
      .map((f) => ({ id: f.id, name: f.friendly_name || 'Authenticator', added: f.created_at ?? null })),
  });
}

/** POST /api/admin/mfa/factors: start adding an authenticator. */
export async function startAdminEnrolment(
  admin: MfaAdmin,
  input: { name?: unknown },
  authAsUser: AuthAsUserFn,
): Promise<MfaReply> {
  if (!admin.accessToken) return reply(401, { error: 'Please sign in again.' });
  const factors = await listTotpFactors(admin.serviceClient, admin.userId);
  if (factors === null) return reply(500, { error: 'Could not load your authenticators.' });
  const verified = factors.filter((f) => f.status === 'verified');

  if (verified.length === 0 && isAdminMfaEnforced()) {
    // Otherwise a stolen admin password alone would be enough to add an attacker's authenticator.
    return reply(403, {
      error:
        'Admin codes are switched on, so a first authenticator cannot be added here. Turn ADMIN_MFA_ENFORCED off in Vercel, add it, then turn it back on.',
      code: 'mfa_enrolment_blocked',
    });
  }
  if (verified.length > 0) {
    // Supabase also insists on a code-checked sign-in before a second authenticator is added.
    if (admin.aal !== 'aal2') return reply(403, { error: ADMIN_MFA_ERRORS.required });
    const fresh = await requireRecentAdminCode(admin, 'mfa_factor_add');
    if (fresh.ok === false) return reply(fresh.status, { error: fresh.error, action: fresh.action });
  }

  // Clear any half-finished attempt first: Supabase counts them towards the limit of 2.
  for (const stale of factors.filter((f) => f.status !== 'verified')) {
    await admin.serviceClient.auth.admin.mfa.deleteFactor({ id: stale.id, userId: admin.userId });
  }

  const name = String(input.name ?? '').trim().slice(0, 40) || (verified.length === 0 ? 'Phone' : 'Backup device');
  const enrolled = await authAsUser(admin.accessToken, '/factors', {
    method: 'POST',
    body: { factor_type: 'totp', friendly_name: name, issuer: 'SoundBridge Admin' },
  });
  if (!enrolled.ok || !enrolled.data?.totp) {
    const limit = /maximum|too many|limit/i.test(String(enrolled.data?.msg ?? enrolled.data?.message ?? ''));
    return limit
      ? reply(409, { error: 'You already have the most authenticators allowed (2). Remove one first.' })
      : reply(502, { error: 'Could not start adding an authenticator. Please try again.' });
  }
  return reply(200, { factorId: enrolled.data.id, qrCode: qrCodeImageSrc(enrolled.data.totp.qr_code), secret: enrolled.data.totp.secret });
}

/** DELETE /api/admin/mfa/factors?id= */
export async function removeAdminFactor(admin: MfaAdmin, id: string, authAsUser: AuthAsUserFn): Promise<MfaReply> {
  if (!admin.accessToken) return reply(401, { error: 'Please sign in again.' });
  if (admin.aal !== 'aal2') return reply(403, { error: ADMIN_MFA_ERRORS.required });
  const fresh = await requireRecentAdminCode(admin, 'mfa_factor_remove');
  if (fresh.ok === false) return reply(fresh.status, { error: fresh.error, action: fresh.action });

  const factors = await listTotpFactors(admin.serviceClient, admin.userId);
  if (factors === null) return reply(500, { error: 'Could not load your authenticators.' });
  const verified = factors.filter((f) => f.status === 'verified');
  if (!verified.some((f) => f.id === id)) return reply(404, { error: 'Authenticator not found.' });
  if (verified.length === 1 && isAdminMfaEnforced()) {
    return reply(409, { error: 'This is your last authenticator. Add another one before removing it.' });
  }

  const removed = await authAsUser(admin.accessToken, `/factors/${id}`, { method: 'DELETE' });
  if (!removed.ok) return reply(502, { error: 'Could not remove the authenticator. Please try again.' });
  await logAdminMfaEvent(admin.serviceClient, {
    userId: admin.userId,
    sessionId: admin.sessionId,
    action: 'mfa_factor_remove',
    event: 'factor_removed',
  });
  return reply(200, { success: true });
}
