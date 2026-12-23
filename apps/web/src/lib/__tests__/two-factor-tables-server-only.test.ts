/**
 * F-1: the home-made 2FA tables are server-only. The routes must use the server's own database access
 * (never the signed-in user's), and because that access ignores row rules, every query must be limited
 * to the signed-in user (user.id).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../../..');
const TABLE = /\.from\('two_factor_(secrets|backup_codes|audit_log|verification_sessions)'\)/;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? routeFiles(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const files = [...routeFiles(path.join(WEB, 'app')), ...routeFiles(path.join(WEB, 'src'))].filter(
  (f) => !f.includes('__tests__') && TABLE.test(readFileSync(f, 'utf8')),
);

test('the 2FA tables are only used by server code', () => {
  assert.ok(files.length >= 13, `expected the 2FA routes, found ${files.length}`);
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/^['"]use client['"]/m.test(src), `${path.relative(WEB, f)} is browser code`);
  }
});

test('no route reads the 2FA tables as the signed-in user (that would need the removed user rules)', () => {
  // Only these receivers are allowed, and each file must build them from the server's own access.
  const SERVER = new Set(['twoFactorDb', 'admin', 'supabaseAdmin', 'getSupabaseAdmin()']);
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/([\w.()]+)\s*\.from\('two_factor_\w+'\)/g)) {
      assert.ok(SERVER.has(m[1]), `${path.relative(WEB, f)}: '${m[1]}' is not the server's own access`);
    }
    assert.match(src, /createServiceClient\(\)|SUPABASE_SERVICE_ROLE_KEY/, `${path.relative(WEB, f)} has no server access`);
    if (/twoFactorDb/.test(src)) assert.match(src, /const twoFactorDb = createServiceClient\(\);/);
    if (/\badmin\s*\.from\('two_factor_/.test(src)) assert.match(src, /const admin = (createServiceClient|getSupabaseAdmin)\(\);/);
  }
});

test('every query in the switched routes is limited to the signed-in user', () => {
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/twoFactorDb\s*\.from\('two_factor_\w+'\)/g)) {
      const stmt = src.slice(m.index!, src.indexOf(';', m.index!));
      const scoped =
        /\.eq\('user_id', user\.id\)|user_id: user\.id/.test(stmt) ||
        (/backupCodeRecords/.test(stmt) && /backupCodeRecords\s*=[^;]*user_id: user\.id/.test(src));
      assert.ok(scoped, `${path.relative(WEB, f)}: not limited to user.id -> ${stmt.replace(/\s+/g, ' ').slice(0, 120)}`);
    }
  }
});
