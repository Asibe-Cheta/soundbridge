import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// phone, exact location and push tokens live in profile_private. The columns on
// profiles are blank or rounded, so reads must go through the private_* fields.
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const PRIVATE = /(?<![\w:])(phone|latitude|longitude|expo_push_token)\b(?!:private_)/;

export function findDirectPrivateReads(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/from\(\s*['"]profiles['"]\s*\)/g)) {
    const chain = source.slice(match.index! + match[0].length).split(/;\s*\n|\.from\(/)[0];
    const isWrite = /^\s*\.(update|upsert|insert)\(/.test(chain);
    const selected = chain.match(/\.select\(\s*(['"`])([\s\S]*?)\1/)?.[2] ?? '';
    const notNull = chain.match(/\.not\(\s*['"](\w+)['"]/)?.[1] ?? '';
    if (!isWrite && (PRIVATE.test(selected) || PRIVATE.test(notNull))) found.push(selected || notNull);
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '__tests__' || entry.name === 'node_modules') return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test('the check spots direct reads and accepts the private fields', () => {
  assert.equal(findDirectPrivateReads(`db.from('profiles').select('id, expo_push_token').eq('id', x);\n`).length, 1);
  assert.equal(findDirectPrivateReads(`db.from('profiles').select('id').not('expo_push_token', 'is', null);\n`).length, 1);
  assert.equal(findDirectPrivateReads(`db.from('profiles').select('phone:private_phone, latitude:private_latitude');\n`).length, 0);
});

test('no website code reads private values straight from profiles', () => {
  const offenders = ['app', 'src'].flatMap((dir) =>
    sourceFiles(join(webRoot, dir)).flatMap((file) =>
      findDirectPrivateReads(readFileSync(file, 'utf8')).map((columns) => `${relative(webRoot, file)}: ${columns}`),
    ),
  );
  assert.deepEqual(offenders, []);
});
