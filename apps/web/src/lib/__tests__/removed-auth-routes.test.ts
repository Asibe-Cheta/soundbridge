import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

// signin-bypass returned a session for an email and password with no captcha and no 2FA.
// 2fa-test was a leftover debug route. Neither may come back.
test('the sign-in bypass and the 2FA debug route are gone', () => {
  assert.equal(existsSync('app/api/auth/signin-bypass'), false);
  assert.equal(existsSync('app/api/debug/2fa-test'), false);
});
