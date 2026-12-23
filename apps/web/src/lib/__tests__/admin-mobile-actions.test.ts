import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deleteCuratedOpportunity, endLiveSessionAsAdmin } from '../admin-mobile-actions';

const ID = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';

/** Tiny fake of the parts of the Supabase client these functions use. Records every write. */
function fakeDb(tables: Record<string, any[]>, opts: { fail?: string } = {}) {
  const writes: Array<{ table: string; op: string; values?: any; filters: string[] }> = [];
  const client: any = {
    from(table: string) {
      const filters: Array<[string, string, any]> = [];
      let op = 'select';
      let values: any;
      const rows = () =>
        (tables[table] ?? []).filter((r) =>
          filters.every(([kind, col, v]) => (kind === 'eq' ? r[col] === v : kind === 'in' ? v.includes(r[col]) : kind === 'is' ? r[col] === v : true)),
        );
      const run = () => {
        if (opts.fail === `${table}:${op}`) return { data: null, error: { message: 'db down' } };
        const hit = rows();
        if (op === 'delete') {
          tables[table] = (tables[table] ?? []).filter((r) => !hit.includes(r));
          writes.push({ table, op, filters: filters.map((f) => f.join(':')) });
        }
        if (op === 'update') {
          hit.forEach((r) => Object.assign(r, values));
          writes.push({ table, op, values, filters: filters.map((f) => f.join(':')) });
        }
        return { data: hit, error: null };
      };
      const q: any = {
        select: () => q,
        delete: () => ((op = 'delete'), q),
        update: (v: any) => ((op = 'update'), (values = v), q),
        eq: (c: string, v: any) => (filters.push(['eq', c, v]), q),
        in: (c: string, v: any[]) => (filters.push(['in', c, v]), q),
        is: (c: string, v: any) => (filters.push(['is', c, v]), q),
        maybeSingle: async () => {
          const r = run();
          return { data: r.data ? r.data[0] ?? null : null, error: r.error };
        },
        then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
      };
      return q;
    },
  };
  return { client, tables, writes };
}

// ---------------------------------------------------------------- delete curated opportunity

test('delete: removes exactly the named opportunity', async () => {
  const db = fakeDb({ curated_opportunities: [{ id: ID }, { id: OTHER }] });
  const r = await deleteCuratedOpportunity(db.client, ID);
  assert.deepEqual(r, { status: 200, body: { success: true } });
  assert.deepEqual(db.tables.curated_opportunities.map((o) => o.id), [OTHER]);
});

test('delete: unknown id is 404, nothing removed', async () => {
  const db = fakeDb({ curated_opportunities: [{ id: OTHER }] });
  const r = await deleteCuratedOpportunity(db.client, ID);
  assert.equal(r.status, 404);
  assert.equal(db.tables.curated_opportunities.length, 1);
});

test('delete: missing or malformed id is refused before touching the database', async () => {
  const db = fakeDb({ curated_opportunities: [{ id: ID }] });
  for (const bad of [null, '', 'abc', `${ID}' or 1=1`]) {
    assert.equal((await deleteCuratedOpportunity(db.client, bad)).status, 400, String(bad));
  }
  assert.equal(db.writes.length, 0);
  assert.equal(db.tables.curated_opportunities.length, 1);
});

test('delete: a database error is a 500 with a plain message', async () => {
  const db = fakeDb({ curated_opportunities: [{ id: ID }] }, { fail: 'curated_opportunities:delete' });
  const r = await deleteCuratedOpportunity(db.client, ID);
  assert.equal(r.status, 500);
  assert.doesNotMatch(String(r.body.error), /db down/);
});

// ---------------------------------------------------------------- admin end live session

test('end: a live session is ended, and everyone still in it is marked as left', async () => {
  const now = new Date('2026-12-24T10:00:00Z');
  const db = fakeDb({
    live_sessions: [{ id: ID, status: 'live', end_time: null }, { id: OTHER, status: 'live', end_time: null }],
    live_session_participants: [
      { session_id: ID, user_id: 'a', left_at: null },
      { session_id: ID, user_id: 'b', left_at: '2026-12-24T09:00:00.000Z' },
      { session_id: OTHER, user_id: 'c', left_at: null },
    ],
  });
  const r = await endLiveSessionAsAdmin(db.client, ID, now);
  assert.deepEqual(r, { status: 200, body: { success: true } });
  assert.deepEqual(db.tables.live_sessions[0], { id: ID, status: 'ended', end_time: now.toISOString() });
  assert.equal(db.tables.live_sessions[1].status, 'live', 'other sessions untouched');
  const p = db.tables.live_session_participants;
  assert.equal(p[0].left_at, now.toISOString(), 'still-present participant marked as left');
  assert.equal(p[1].left_at, '2026-12-24T09:00:00.000Z', 'earlier leave time kept');
  assert.equal(p[2].left_at, null, "other session's participant untouched");
});

test('end: a scheduled session can be ended too (same as the app did)', async () => {
  const db = fakeDb({ live_sessions: [{ id: ID, status: 'scheduled' }], live_session_participants: [] });
  assert.equal((await endLiveSessionAsAdmin(db.client, ID)).status, 200);
  assert.equal(db.tables.live_sessions[0].status, 'ended');
});

test('end: an already ended or cancelled session is left alone', async () => {
  for (const status of ['ended', 'cancelled']) {
    const db = fakeDb({ live_sessions: [{ id: ID, status, end_time: 'old' }], live_session_participants: [] });
    const r = await endLiveSessionAsAdmin(db.client, ID);
    assert.deepEqual(r, { status: 200, body: { success: true, alreadyEnded: true } });
    assert.equal(db.writes.length, 0, status);
    assert.equal(db.tables.live_sessions[0].status, status);
  }
});

test('end: unknown session is 404; bad id is 400; nothing written', async () => {
  const db = fakeDb({ live_sessions: [{ id: OTHER, status: 'live' }], live_session_participants: [] });
  assert.equal((await endLiveSessionAsAdmin(db.client, ID)).status, 404);
  assert.equal((await endLiveSessionAsAdmin(db.client, 'nope')).status, 400);
  assert.equal((await endLiveSessionAsAdmin(db.client, null)).status, 400);
  assert.equal(db.writes.length, 0);
});

test('end: if the session update fails, participants are not touched', async () => {
  const db = fakeDb(
    { live_sessions: [{ id: ID, status: 'live' }], live_session_participants: [{ session_id: ID, left_at: null }] },
    { fail: 'live_sessions:update' },
  );
  assert.equal((await endLiveSessionAsAdmin(db.client, ID)).status, 500);
  assert.equal(db.tables.live_session_participants[0].left_at, null);
});

// ---------------------------------------------------------------- the routes

const WEB = path.resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(path.join(WEB, rel), 'utf8');
const body = (src: string, method: string) => {
  const i = src.indexOf(`export async function ${method}(`);
  assert.ok(i >= 0, `no ${method}`);
  const j = src.indexOf('\nexport ', i + 10);
  return src.slice(i, j < 0 ? undefined : j);
};

test('both routes check the admin first (non-admins get 403 before anything happens)', () => {
  for (const [file, method, fn] of [
    ['app/api/admin/curated-opportunities/route.ts', 'DELETE', 'deleteCuratedOpportunity'],
    ['app/api/admin/live-sessions/[id]/end/route.ts', 'POST', 'endLiveSessionAsAdmin'],
  ]) {
    const b = body(read(file), method);
    const gate = b.indexOf('await requireAdmin(request)');
    const denied = b.indexOf('if (isAdminAccessDenied(admin))');
    const work = b.indexOf(`${fn}(`);
    assert.ok(gate >= 0 && denied > gate && work > denied, `${file} ${method}: admin check must come first`);
    assert.doesNotMatch(b, /allowWithoutCode/, 'these need the admin code when switched on');
  }
});

test('the mobile app can call DELETE on curated opportunities (CORS lists it)', () => {
  assert.match(read('app/api/admin/curated-opportunities/route.ts'), /'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS'/);
});
