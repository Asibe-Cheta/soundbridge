/**
 * SB-5: reads the route files and checks the guards are where they should be.
 * Every risky admin action calls requireRecentAdminCode with its action name, right after its own
 * admin check and before it does anything else.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(path.join(WEB, rel), 'utf8');

const GUARDED: Array<[string, string, string]> = [
  ['app/api/admin/payouts/route.ts', 'POST', 'payout_send'],
  ['app/api/admin/payouts/batch/route.ts', 'POST', 'payout_batch_send'],
  ['app/api/admin/payouts/manual-complete/route.ts', 'POST', 'payout_manual_complete'],
  ['app/api/admin/payouts/[id]/bank-details/route.ts', 'GET', 'payout_bank_details_reveal'],
  ['app/api/admin/payouts/fund/route.ts', 'POST', 'payout_fund_legacy'],
  ['app/api/admin/payouts/retry/route.ts', 'POST', 'payout_retry'],
  ['app/api/admin/payouts/reject/route.ts', 'POST', 'payout_reject'],
  ['app/api/admin/payouts/apply-wallet-deduction/route.ts', 'POST', 'payout_wallet_deduction'],
  ['app/api/admin/payouts/reconcile-fincra/route.ts', 'POST', 'fincra_reconcile'],
  ['app/api/admin/payouts/sync-fincra-status/route.ts', 'POST', 'fincra_sync_status'],
  ['app/api/admin/gig-payments/[id]/refund/route.ts', 'POST', 'gig_refund'],
  ['app/api/admin/gig-payments/[id]/release-escrow/route.ts', 'POST', 'gig_release_escrow'],
  ['app/api/admin/payments/replay-tip/route.ts', 'POST', 'tip_replay'],
  ['app/api/admin/payments/reconcile-tips/route.ts', 'POST', 'tip_reconcile'],
  ['app/api/admin/distribution-requests/[id]/mark-partner-paid/route.ts', 'POST', 'distribution_mark_partner_paid'],
  ['app/api/admin/bank-accounts/rotate-encryption/route.ts', 'POST', 'bank_encryption_rotate'],
  ['app/api/admin/users/route.ts', 'POST', 'user_ban_role_status'],
  ['app/api/admin/users/[userId]/route.ts', 'POST', 'user_ban_role_status'],
  ['app/api/admin/account-deletions/route.ts', 'PATCH', 'account_deletion'],
  ['app/api/admin/settings/route.ts', 'POST', 'admin_settings_change'],
  ['app/api/admin/bulk-email/send/route.ts', 'POST', 'bulk_email'],
  ['app/api/admin/users/broadcast-email/route.ts', 'POST', 'bulk_email'],
  ['app/api/admin/waitlist/broadcast-launch/route.ts', 'POST', 'bulk_email'],
  ['app/api/admin/waitlist/send-custom/route.ts', 'POST', 'bulk_email'],
  ['app/api/admin/verification/users/route.ts', 'PATCH', 'verification_badge'],
  ['app/api/admin/partner-applications/[id]/provision/route.ts', 'POST', 'partner_provision'],
  ['app/api/admin/partners/institution-badge/route.ts', 'PATCH', 'institution_badge'],
];

/** The body of one exported handler, from its signature to the next export (or end of file). */
function handler(src: string, method: string): string {
  const start = src.indexOf(`export async function ${method}(`);
  assert.ok(start >= 0, `no ${method} handler`);
  const next = src.indexOf('\nexport ', start + 10);
  return src.slice(start, next < 0 ? undefined : next);
}

for (const [file, method, action] of GUARDED) {
  test(`${method} ${file.replace('app/api/admin/', '')} asks for a fresh code (${action}) right after its admin check`, () => {
    const body = handler(read(file), method);
    const call = body.indexOf(`requireRecentAdminCode(`);
    assert.ok(call >= 0, 'guard missing');
    assert.match(body.slice(call, call + 80), new RegExp(`requireRecentAdminCode\\(\\w+, '${action}'\\)`));
    const adminCheck = body.indexOf('await requireAdmin(');
    assert.ok(adminCheck >= 0 && adminCheck < call, 'guard must come after requireAdmin');
    // Between the admin check and the guard there may only be the denial check, simple aliases and the bank-details viewer check.
    const between = body.slice(adminCheck, call).replace(/const \w+ = await\s*$/, '');
    assert.doesNotMatch(between, /\.from\(|\.rpc\(|request\.json\(|await (?!requireAdmin\()/, 'nothing may run before the guard');
    // The refusal is returned, not ignored.
    assert.match(body.slice(call), /^requireRecentAdminCode\([^)]*\);\s*\n\s*if \((\w+)\.ok === false\) \{\s*\n\s*return NextResponse\.json/);
  });
}

test('no route still uses the old half-built check (requireFreshMfa / admin_step_up_sessions)', () => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name) && !full.includes('__tests__')) {
        const s = readFileSync(full, 'utf8');
        if (/requireFreshMfa|admin_step_up_sessions|ADMIN_MFA_STEP_UP_ENFORCED/.test(s)) hits.push(path.relative(WEB, full));
      }
    }
  };
  walk(path.join(WEB, 'app'));
  walk(path.join(WEB, 'src'));
  assert.deepEqual(hits, []);
});

test('only the approved routes may be used before a code is entered (allowWithoutCode)', () => {
  const allowed = new Set([
    'app/api/admin/me/route.ts',
    'app/api/admin/mfa/verify/route.ts',
    'app/api/admin/mfa/factors/route.ts',
  ]);
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(name) && readFileSync(full, 'utf8').includes('allowWithoutCode: true')) hits.push(path.relative(WEB, full));
    }
  };
  walk(path.join(WEB, 'app'));
  assert.deepEqual(hits.sort(), [...allowed].sort());
});

test('the routes that keep their own role check also apply the code requirement', () => {
  for (const file of [
    'app/api/admin/moderation/queue/route.ts',
    'app/api/admin/moderation/review/route.ts',
    'app/api/admin/moderation/stats/route.ts',
    'app/api/admin/content-category-migration/route.ts',
  ]) {
    const src = read(file);
    const role = Math.max(src.indexOf("Forbidden - Admin access required' }"), src.indexOf("{ error: 'Forbidden' }"));
    const guard = src.indexOf('checkAdminSessionCode(');
    assert.ok(role > 0 && guard > role, `${file}: code check must follow its own role check`);
  }
});

test('the admin pages and the agreement countersign page both show the code box', () => {
  assert.match(read('app/admin/layout.tsx'), /<AdminCodePrompt \/>/);
  assert.match(read('app/agreement/[role]/RoleAgreementClient.tsx'), /\{isAdmin && <AdminCodePrompt \/>\}/);
});

test('the countersign route is still behind requireAdmin (so it needs a code when the switch is on)', () => {
  assert.match(read('app/api/agreement/role/[slug]/countersign/route.ts'), /await requireAdmin\(request\)/);
});

test('the payout script stops with a clear message for each code error', () => {
  const sh = readFileSync(path.join(WEB, '../../scripts/trigger-pending-payout.sh'), 'utf8');
  for (const e of ['mfa_enrolment_required', 'mfa_step_up_required', 'mfa_required']) assert.ok(sh.includes(`*${e}*)`), e);
  assert.ok(sh.indexOf('*mfa_enrolment_required*') < sh.indexOf('*mfa_required*'), 'specific matches must come before the general one');
  assert.equal((sh.match(/check_code_required "\$/g) ?? []).length, 2, 'both API calls are checked');
});
