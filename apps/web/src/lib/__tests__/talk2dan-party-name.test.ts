import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TALK2DAN_AGREEMENT_TEXT } from '../agreements/templates/talk2dan';

test('every "Talk 2 Dan" in the template is "Talk 2 Dan C.I.C." -- no bare occurrence left over', () => {
  const bareCount = (TALK2DAN_AGREEMENT_TEXT.match(/Talk 2 Dan(?! C\.I\.C\.)/g) ?? []).length;
  assert.equal(bareCount, 0, 'found a "Talk 2 Dan" not immediately followed by " C.I.C."');

  const fullCount = (TALK2DAN_AGREEMENT_TEXT.match(/Talk 2 Dan C\.I\.C\./g) ?? []).length;
  assert.ok(fullCount > 0, 'expected at least one "Talk 2 Dan C.I.C." in the template');
});

test('the parties clause includes the UK company number', () => {
  assert.match(TALK2DAN_AGREEMENT_TEXT, /16431803/);
});

test('commercial terms are unchanged: 10% recurring commission, rising to 12% after a milestone', () => {
  assert.match(TALK2DAN_AGREEMENT_TEXT, /10% recurring commission/);
  assert.match(TALK2DAN_AGREEMENT_TEXT, /increases to 12% once a milestone is reached/);
});

test('the text says payment details are provided separately and held securely, not the numbers themselves', () => {
  assert.match(TALK2DAN_AGREEMENT_TEXT, /provides its bank account details for receiving commission separately/i);
  assert.match(TALK2DAN_AGREEMENT_TEXT, /SoundBridge holds these details securely/i);
  // The clause must never itself carry a plausible account/sort-code-shaped number.
  assert.equal(/\b\d{6,8}\b/.test(TALK2DAN_AGREEMENT_TEXT.split('10. Payment details')[1] ?? ''), false);
});
