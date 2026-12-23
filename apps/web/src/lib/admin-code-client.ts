/**
 * Browser-side helpers for the admin code box (SB-5). Kept free of React so they can be tested.
 */
export type AdminCodeError = 'mfa_required' | 'mfa_step_up_required' | 'mfa_enrolment_required';

const CODE_ERRORS: ReadonlySet<string> = new Set(['mfa_required', 'mfa_step_up_required', 'mfa_enrolment_required']);

/** Requests the code box watches: admin API calls and the agreement countersign. Never the code check itself. */
export function isAdminCodeUrl(rawUrl: string, origin: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl, origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  const path = url.pathname;
  if (path === '/api/admin/mfa/verify') return false;
  return path.startsWith('/api/admin/') || path.startsWith('/api/agreement/role/');
}

/** The admin-code error in a response body, or null. Only 403 responses carry one. */
export function readAdminCodeError(status: number, body: unknown): { error: AdminCodeError; action: string | null } | null {
  if (status !== 403 || !body || typeof body !== 'object') return null;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== 'string' || !CODE_ERRORS.has(error)) return null;
  const action = (body as { action?: unknown }).action;
  return { error: error as AdminCodeError, action: typeof action === 'string' ? action : null };
}

/** Copies the request options with the new, code-checked token in place of the old one. */
export function withNewToken(init: RequestInit | undefined, accessToken: string): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  if (headers.has('x-supabase-token')) headers.set('x-supabase-token', accessToken);
  return { ...init, headers, credentials: init?.credentials ?? 'include' };
}

/**
 * Many admin requests can fail at once (a page loads several). They all wait on one code box.
 * ask() opens it if it is not already open; every caller gets the same answer (a new token, or null
 * if the admin closed the box).
 */
export function createSharedPrompt(open: (action: string | null) => Promise<string | null>) {
  let pending: Promise<string | null> | null = null;
  return {
    ask(action: string | null): Promise<string | null> {
      if (!pending) {
        pending = open(action).finally(() => {
          pending = null;
        });
      }
      return pending;
    },
  };
}

const ACTION_LABELS: Record<string, string> = {
  payout_send: 'send a payout',
  payout_batch_send: 'send payouts in a batch',
  payout_manual_complete: 'mark a payout as paid',
  payout_bank_details_reveal: 'see bank details',
  payout_fund_legacy: 'fund a payout',
  payout_retry: 'retry a payout',
  payout_reject: 'reject a payout',
  payout_wallet_deduction: 'apply a wallet deduction',
  fincra_reconcile: 'reconcile Fincra payouts',
  fincra_sync_status: 'sync Fincra payout status',
  gig_refund: 'refund a gig payment',
  gig_release_escrow: 'release gig escrow',
  tip_replay: 'replay a tip',
  tip_reconcile: 'reconcile tips',
  distribution_mark_partner_paid: 'mark a distribution partner as paid',
  bank_encryption_rotate: 'rotate bank encryption',
  user_ban_role_status: "change a user's status or role",
  account_deletion: 'process an account deletion',
  admin_settings_change: 'change admin settings',
  bulk_email: 'send a bulk email',
  verification_badge: 'change a verification badge',
  partner_provision: 'set up a partner account',
  institution_badge: 'change an institution badge',
  agreement_countersign: 'countersign an agreement',
  mfa_factor_add: 'add an authenticator',
  mfa_factor_remove: 'remove an authenticator',
};

export function describeAdminAction(action: string | null): string | null {
  return action ? ACTION_LABELS[action] ?? null : null;
}

// ---------------------------------------------------------------- the 6 code boxes

export const CODE_LENGTH = 6;

export const emptyCode = (): string[] => Array.from({ length: CODE_LENGTH }, () => '');

/**
 * What typing into box `index` does. `typed` can be one digit, or a whole code (paste, or the phone
 * filling it in from the authenticator app). Non-digits are ignored. A whole code always fills from
 * the first box. Returns the new boxes and which box to move to.
 */
export function typeIntoCode(digits: readonly string[], index: number, typed: string): { digits: string[]; focus: number } {
  const next = [...digits];
  const incoming = typed.replace(/\D/g, '');
  if (!incoming) {
    next[index] = '';
    return { digits: next, focus: index };
  }
  const start = incoming.length >= CODE_LENGTH ? 0 : index;
  let at = start;
  for (const d of incoming.slice(0, CODE_LENGTH - start)) next[at++] = d;
  return { digits: next, focus: Math.min(at, CODE_LENGTH - 1) };
}

/** Backspace in box `index`: clear it, or if it is already empty, clear and move to the one before. */
export function backspaceCode(digits: readonly string[], index: number): { digits: string[]; focus: number } {
  const next = [...digits];
  if (next[index]) {
    next[index] = '';
    return { digits: next, focus: index };
  }
  const prev = Math.max(index - 1, 0);
  next[prev] = '';
  return { digits: next, focus: prev };
}

/** The finished code, or null while any box is still empty. */
export function completeCode(digits: readonly string[]): string | null {
  return digits.length === CODE_LENGTH && digits.every((d) => /^\d$/.test(d)) ? digits.join('') : null;
}
