import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isPayPalCheckoutEnabled } from '../payment-options';

test('PayPal checkout is off unless the setting is exactly "true"', () => {
  assert.equal(isPayPalCheckoutEnabled(undefined), false);
  assert.equal(isPayPalCheckoutEnabled(''), false);
  assert.equal(isPayPalCheckoutEnabled('false'), false);
  assert.equal(isPayPalCheckoutEnabled('1'), false);
  assert.equal(isPayPalCheckoutEnabled('true'), true);
});

const WEB = path.resolve(__dirname, '../../..');
const PAGES = [
  'app/tip/[username]/TipRoomClient.tsx',
  'app/[username]/home/FanLandingClient.tsx',
  'app/request/[sessionId]/RequestRoomPublicClient.tsx',
  'src/components/content/ContentPurchaseModal.tsx',
];

test('every Card / PayPal choice is behind the setting, and card stays the default', () => {
  for (const rel of PAGES) {
    const src = readFileSync(path.join(WEB, rel), 'utf8');
    const choice = src.indexOf("(['card', 'paypal'] as const)");
    assert.ok(choice > 0, `${rel}: choice not found`);
    const gate = src.lastIndexOf('PAYPAL_CHECKOUT_ENABLED &&', choice);
    assert.ok(gate > 0 && choice - gate < 400, `${rel}: PayPal choice is not behind the setting`);
    assert.match(src, /useState<'card' \| 'paypal'>\('card'\)/, `${rel}: card must be the default`);
  }
});

test('no other page offers a PayPal choice', () => {
  const { execSync } = require('node:child_process');
  const hits = execSync(`grep -rl "'card', 'paypal'" app src --include=*.tsx || true`, { cwd: WEB, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).sort();
  assert.deepEqual(hits, [...PAGES].sort());
});
