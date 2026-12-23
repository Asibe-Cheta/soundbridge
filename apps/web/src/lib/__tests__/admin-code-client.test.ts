import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSharedPrompt, describeAdminAction, isAdminCodeUrl, readAdminCodeError, withNewToken } from '../admin-code-client';

const ORIGIN = 'https://www.soundbridge.live';

test('the code box watches admin calls and the agreement countersign only', () => {
  assert.equal(isAdminCodeUrl('/api/admin/payouts', ORIGIN), true);
  assert.equal(isAdminCodeUrl(`${ORIGIN}/api/admin/users?x=1`, ORIGIN), true);
  assert.equal(isAdminCodeUrl('/api/agreement/role/ambassador/countersign', ORIGIN), true);
  assert.equal(isAdminCodeUrl('/api/admin/mfa/factors', ORIGIN), true);
  assert.equal(isAdminCodeUrl('/api/admin/mfa/verify', ORIGIN), false, 'never the code check itself');
  assert.equal(isAdminCodeUrl('/api/events/1', ORIGIN), false);
  assert.equal(isAdminCodeUrl('https://evil.example/api/admin/payouts', ORIGIN), false, 'never another site');
  assert.equal(isAdminCodeUrl('/apix/admin/payouts', ORIGIN), false);
});

test('only a 403 with one of the three code errors opens the box', () => {
  assert.deepEqual(readAdminCodeError(403, { error: 'mfa_required' }), { error: 'mfa_required', action: null });
  assert.deepEqual(readAdminCodeError(403, { error: 'mfa_step_up_required', action: 'payout_send' }), { error: 'mfa_step_up_required', action: 'payout_send' });
  assert.equal(readAdminCodeError(403, { error: 'Forbidden - Admin access required' }), null);
  assert.equal(readAdminCodeError(401, { error: 'mfa_required' }), null);
  assert.equal(readAdminCodeError(403, null), null);
  assert.equal(readAdminCodeError(403, 'mfa_required'), null);
});

test('the repeated request carries the new token and keeps everything else', () => {
  const init = withNewToken({ method: 'POST', body: '{"a":1}', headers: { Authorization: 'Bearer old', 'x-supabase-token': 'old', 'Content-Type': 'application/json' } }, 'new');
  const h = new Headers(init.headers);
  assert.equal(h.get('Authorization'), 'Bearer new');
  assert.equal(h.get('x-supabase-token'), 'new');
  assert.equal(h.get('Content-Type'), 'application/json');
  assert.equal(init.method, 'POST');
  assert.equal(init.body, '{"a":1}');
  assert.equal(init.credentials, 'include');
  assert.equal(new Headers(withNewToken(undefined, 't').headers).get('x-supabase-token'), null);
});

test('several failing requests at once share one code box and one answer', async () => {
  let opened = 0;
  let answer!: (t: string | null) => void;
  const prompt = createSharedPrompt(() => {
    opened += 1;
    return new Promise((resolve) => (answer = resolve));
  });
  const all = Promise.all([prompt.ask(null), prompt.ask('payout_send'), prompt.ask(null)]);
  answer('tok');
  assert.deepEqual(await all, ['tok', 'tok', 'tok']);
  assert.equal(opened, 1);
  // After it closes, a later request can open it again.
  const again = prompt.ask(null);
  answer(null);
  assert.equal(await again, null);
  assert.equal(opened, 2);
});

test('every risky action has a plain-English label for the code box', () => {
  for (const a of ['payout_send', 'payout_bank_details_reveal', 'bulk_email', 'account_deletion', 'mfa_factor_remove']) {
    assert.ok(describeAdminAction(a), a);
  }
  assert.equal(describeAdminAction(null), null);
  assert.equal(describeAdminAction('unknown'), null);
});
