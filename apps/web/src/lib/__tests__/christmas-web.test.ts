import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import { JSDOM, VirtualConsole } from 'jsdom';
import {
  isInChristmasWindow, isSnowExcludedPath, shouldShowGreeting, shouldShowSnow, flakeCount,
} from '../christmas';

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h);

test('date window: 24 Dec 2026 to 2 Jan 2027, both days included', () => {
  assert.equal(isInChristmasWindow(at(2026, 12, 23, 23)), false);
  assert.equal(isInChristmasWindow(at(2026, 12, 24, 0)), true);
  assert.equal(isInChristmasWindow(at(2026, 12, 25)), true);
  assert.equal(isInChristmasWindow(at(2027, 1, 2, 23)), true);
  assert.equal(isInChristmasWindow(at(2027, 1, 3, 0)), false);
  assert.equal(isInChristmasWindow(at(2027, 12, 25)), false); // next year: nothing
});

test('excluded pages: sign-in, sign-up, admin, money pages; normal pages allowed', () => {
  for (const p of [
    '/login', '/signup', '/forgot-password', '/auth/callback', '/admin', '/admin/payouts', '/tip', '/tip-success',
    '/wallet', '/wallet/withdraw', '/payment', '/pricing', '/checkout', '/settings/subscription', '/dashboard',
    '/founding-member', '/events/abc-123', '/creator/x/tip', '/purchases',
  ]) assert.equal(isSnowExcludedPath(p), true, p);
  for (const p of ['/', '/feed', '/discover', '/events', '/creator/sanz_music', '/network', '/blog/some-post', '/track/123']) {
    assert.equal(isSnowExcludedPath(p), false, p);
  }
});

test('snow: off with reduced motion, off when turned off, off outside the window or on excluded pages', () => {
  const now = at(2026, 12, 25);
  assert.equal(shouldShowSnow({ now, pathname: '/feed', reducedMotion: false, snowOff: false }), true);
  assert.equal(shouldShowSnow({ now, pathname: '/feed', reducedMotion: true, snowOff: false }), false);
  assert.equal(shouldShowSnow({ now, pathname: '/feed', reducedMotion: false, snowOff: true }), false);
  assert.equal(shouldShowSnow({ now, pathname: '/tip', reducedMotion: false, snowOff: false }), false);
  assert.equal(shouldShowSnow({ now: at(2027, 1, 3), pathname: '/feed', reducedMotion: false, snowOff: false }), false);
});

test('greeting: home or feed only, once', () => {
  const now = at(2026, 12, 25);
  assert.equal(shouldShowGreeting({ now, pathname: '/', seen: false }), true);
  assert.equal(shouldShowGreeting({ now, pathname: '/feed/', seen: false }), true);
  assert.equal(shouldShowGreeting({ now, pathname: '/discover', seen: false }), false);
  assert.equal(shouldShowGreeting({ now, pathname: '/', seen: true }), false);
  assert.equal(shouldShowGreeting({ now: at(2027, 1, 5), pathname: '/', seen: false }), false);
});

test('flake count: 20 on small screens, 40 on desktop', () => {
  assert.equal(flakeCount(390), 20);
  assert.equal(flakeCount(1440), 40);
});

// ---------- rendered ----------

async function render(opts: { now: Date; path: string; reducedMotion: boolean; storage?: Record<string, string> }) {
  const virtualConsole = new VirtualConsole(); // jsdom has no canvas drawing; keep its notice out of the output
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: `https://x.test${opts.path}`, virtualConsole });
  const g = globalThis as any;
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'localStorage'];
  for (const k of keys) Object.defineProperty(g, k, { value: (dom.window as any)[k], configurable: true, writable: true });
  g.IS_REACT_ACT_ENVIRONMENT = true;
  (dom.window as any).matchMedia = (q: string) => ({ matches: q.includes('reduce') ? opts.reducedMotion : false, addEventListener() {}, removeEventListener() {} });
  (dom.window as any).requestAnimationFrame = () => 0;
  (dom.window as any).cancelAnimationFrame = () => {};
  for (const [k, v] of Object.entries(opts.storage ?? {})) dom.window.localStorage.setItem(k, v);

  // The component module is loaded once, so the fake reads the current test's path each call.
  g.__testPath = opts.path;
  const navPath = require.resolve('next/navigation');
  if (!(require.cache[navPath] as any)?.__fake) {
    const fake = new Module(navPath) as any;
    fake.filename = navPath;
    fake.loaded = true;
    fake.__fake = true;
    fake.exports = { usePathname: () => (globalThis as any).__testPath };
    require.cache[navPath] = fake;
  }

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { ChristmasLayer } = await import('../../components/christmas/ChristmasLayer');
  const root = createRoot(dom.window.document.getElementById('root')!);
  await React.act(async () => { root.render(React.createElement(ChristmasLayer, { now: opts.now })); });
  for (let i = 0; i < 3; i++) await React.act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  const doc = dom.window.document;
  const result = {
    snow: !!doc.querySelector('[data-testid="christmas-snow"]'),
    greeting: (doc.body.textContent ?? '').includes('The bells are ringing'),
    toggle: [...doc.querySelectorAll('button')].some((b) => /snow/i.test(b.textContent ?? '')),
    html: doc.getElementById('root')!.innerHTML,
    dom,
  };
  await React.act(async () => { root.unmount(); });
  dom.window.close();
  for (const k of keys) delete g[k];
  return result;
}

test('rendered: on 25 Dec the feed shows snow and the greeting', async () => {
  const r = await render({ now: at(2026, 12, 25), path: '/feed', reducedMotion: false });
  assert.equal(r.snow, true);
  assert.equal(r.greeting, true);
});

test('rendered: outside the window nothing at all', async () => {
  const r = await render({ now: at(2027, 1, 3), path: '/feed', reducedMotion: false });
  assert.equal(r.html, '');
});

test('rendered: reduced motion means no snow and no snow switch', async () => {
  const r = await render({ now: at(2026, 12, 25), path: '/discover', reducedMotion: true });
  assert.equal(r.snow, false);
  assert.equal(r.toggle, false);
});

test('rendered: no snow on a tipping page', async () => {
  const r = await render({ now: at(2026, 12, 25), path: '/tip', reducedMotion: false });
  assert.equal(r.snow, false);
  assert.equal(r.greeting, false);
});

test('rendered: greeting already seen and snow turned off are remembered', async () => {
  const r = await render({
    now: at(2026, 12, 25), path: '/feed', reducedMotion: false,
    storage: { 'sb-christmas-2026-greeting-seen': '1', 'sb-snow-off': '1' },
  });
  assert.equal(r.greeting, false);
  assert.equal(r.snow, false);
  assert.equal(r.toggle, true); // offered so they can turn it back on
});
