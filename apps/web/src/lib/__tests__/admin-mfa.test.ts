/**
 * SB-5 admin codes (Supabase built-in TOTP), behind ADMIN_MFA_ENFORCED.
 * Uses a fake database and a fake Supabase Auth: nothing here talks to a real service.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { NextRequest } from 'next/server';
import { requireAdmin, requireAdminOrProductViewer, checkAdminSessionCode, isAdminAccessDenied } from '../admin-auth';
import { isAdminMfaEnforced, readCheckedTokenClaims, requireRecentAdminCode, ADMIN_MFA_ERRORS } from '../admin-mfa';
import { qrCodeImageSrc, verifyAdminCode, startAdminEnrolment, removeAdminFactor, listAdminFactors, MAX_CODE_FAILURES, type MfaAdmin } from '../admin-mfa-actions';

const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const SESSION = '11111111-1111-1111-1111-111111111111';
const OTHER_SESSION = '22222222-2222-2222-2222-222222222222';

function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'none' })}.${b64(claims)}.sig`;
}
const aal1 = jwt({ sub: ADMIN, aal: 'aal1', session_id: SESSION });
const aal2 = jwt({ sub: ADMIN, aal: 'aal2', session_id: SESSION });

type Event = { user_id: string; session_id: string | null; action: string; event: string; created_at: string };
type Factor = { id: string; factor_type: string; status: string; friendly_name?: string; created_at?: string };

/** A fake service client. Records every call so we can prove "switch off = no extra calls". */
function fakeDb(opts: {
  profile?: { role: string | null; is_admin: boolean } | null;
  userRole?: { role: string } | null;
  factors?: Factor[];
  events?: Event[];
  failEvents?: boolean;
}) {
  const calls: string[] = [];
  const events: Event[] = opts.events ?? [];
  const deleted: string[] = [];
  const factors = opts.factors ?? [];
  const client: any = {
    from(table: string) {
      calls.push(`from:${table}`);
      if (table === 'profiles' || table === 'user_roles') {
        const row = table === 'profiles' ? opts.profile ?? null : opts.userRole ?? null;
        const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }) };
        return q;
      }
      if (table === 'admin_access_log') return { insert: async () => ({ error: null }) };
      if (table === 'admin_mfa_events') {
        const filters: Array<(e: Event) => boolean> = [];
        let head = false;
        const run = () => {
          if (opts.failEvents) return { data: null, count: null, error: new Error('db down') };
          const rows = events.filter((e) => filters.every((f) => f(e)));
          return head ? { data: null, count: rows.length, error: null } : { data: rows.map(() => ({ id: 1 })), error: null };
        };
        const q: any = {
          insert: async (row: Omit<Event, 'created_at'>) => {
            events.push({ ...row, created_at: new Date().toISOString() });
            return { error: null };
          },
          select: (_c: string, o?: { head?: boolean }) => {
            head = Boolean(o?.head);
            return q;
          },
          eq: (col: keyof Event, val: unknown) => {
            filters.push((e) => e[col] === val);
            return q;
          },
          gte: (col: keyof Event, val: string) => {
            filters.push((e) => String(e[col]) >= val);
            return q;
          },
          limit: () => q,
          then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => Promise.resolve(run()).then(resolve, reject),
        };
        return q;
      }
      throw new Error(`unexpected table ${table}`);
    },
    auth: {
      admin: {
        mfa: {
          listFactors: async () => {
            calls.push('auth:listFactors');
            return { data: { factors }, error: null };
          },
          deleteFactor: async ({ id }: { id: string }) => {
            calls.push('auth:deleteFactor');
            deleted.push(id);
            return { error: null };
          },
        },
      },
    },
  };
  return { client, calls, events, deleted };
}

const req = {} as NextRequest;
const signedIn = (token: string | null, id = ADMIN) =>
  (async () => ({ user: { id }, error: null, supabase: null, mode: 'bearer', accessToken: token })) as any;

const verified: Factor = { id: 'f-phone', factor_type: 'totp', status: 'verified', friendly_name: 'Phone' };
const backup: Factor = { id: 'f-backup', factor_type: 'totp', status: 'verified', friendly_name: 'Backup' };

const ORIGINAL = process.env.ADMIN_MFA_ENFORCED;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.ADMIN_MFA_ENFORCED;
  else process.env.ADMIN_MFA_ENFORCED = ORIGINAL;
});
const on = () => (process.env.ADMIN_MFA_ENFORCED = 'true');

// ---------------------------------------------------------------- switch off = exactly as today

test('the switch is on only for the exact value "true"', () => {
  for (const v of [undefined, '', 'false', 'TRUE', '1', 'yes', ' true']) {
    assert.equal(isAdminMfaEnforced({ ADMIN_MFA_ENFORCED: v }), false, `value ${JSON.stringify(v)}`);
  }
  assert.equal(isAdminMfaEnforced({ ADMIN_MFA_ENFORCED: 'true' }), true);
  // The old half-built switch does nothing any more.
  assert.equal(isAdminMfaEnforced({ ADMIN_MFA_STEP_UP_ENFORCED: 'true' }), false);
});

test('switch off: every admin check gives the same answer as before, with no extra database calls', async () => {
  delete process.env.ADMIN_MFA_ENFORCED;
  const cases = [
    { name: 'is_admin, no code', profile: { role: 'creator', is_admin: true }, userRole: null, token: aal1, ok: true },
    { name: 'user_roles admin, no token claims', profile: { role: 'listener', is_admin: false }, userRole: { role: 'admin' }, token: null, ok: true },
    { name: 'moderator', profile: { role: 'listener', is_admin: false }, userRole: { role: 'moderator' }, token: aal1, ok: true },
    { name: 'product viewer on requireAdmin', profile: { role: 'listener', is_admin: false }, userRole: { role: 'product_viewer' }, token: aal1, ok: false, status: 403 },
    { name: 'ordinary user', profile: { role: 'creator', is_admin: false }, userRole: null, token: aal1, ok: false, status: 403 },
  ];
  for (const c of cases) {
    const db = fakeDb({ profile: c.profile, userRole: c.userRole, factors: [] });
    const result = await requireAdmin(req, undefined, { getSupabaseRouteClientFn: signedIn(c.token), createServiceClientFn: () => db.client });
    assert.equal(result.ok, c.ok, c.name);
    if (isAdminAccessDenied(result)) {
      assert.equal(result.status, c.status, c.name);
      assert.equal(result.error, 'Forbidden - Admin access required', c.name);
    }
    assert.ok(!db.calls.some((x) => x.startsWith('auth:') || x === 'from:admin_mfa_events'), `${c.name}: no MFA calls`);
  }
});

test('switch off: the fresh-code guard on risky routes always lets the request through without touching the database', async () => {
  delete process.env.ADMIN_MFA_ENFORCED;
  const explode = new Proxy({}, { get: () => { throw new Error('must not touch the database'); } }) as any;
  for (const sessionId of [SESSION, null]) {
    const r = await requireRecentAdminCode({ userId: ADMIN, sessionId, serviceClient: explode }, 'payout_send');
    assert.deepEqual(r, { ok: true });
  }
  assert.equal(await checkAdminSessionCode({ userId: ADMIN, serviceClient: explode, accessToken: aal1 }), null);
});

test('switch off: unauthenticated is still 401', async () => {
  delete process.env.ADMIN_MFA_ENFORCED;
  const db = fakeDb({});
  const result = await requireAdmin(req, undefined, {
    getSupabaseRouteClientFn: (async () => ({ user: null, error: null })) as any,
    createServiceClientFn: () => db.client,
  });
  assert.equal(result.ok, false);
  if (isAdminAccessDenied(result)) assert.equal(result.status, 401);
});

// ---------------------------------------------------------------- switch on: sign-in level

test('switch on: an admin without a code-checked sign-in is blocked (mfa_required)', async () => {
  on();
  const db = fakeDb({ profile: { role: 'creator', is_admin: true }, factors: [verified] });
  const result = await requireAdmin(req, undefined, { getSupabaseRouteClientFn: signedIn(aal1), createServiceClientFn: () => db.client });
  assert.equal(result.ok, false);
  if (isAdminAccessDenied(result)) {
    assert.equal(result.status, 403);
    assert.equal(result.error, ADMIN_MFA_ERRORS.required);
  }
});

test('switch on: an admin with no authenticator at all is told to set one up (mfa_enrolment_required)', async () => {
  on();
  const db = fakeDb({ profile: { role: 'creator', is_admin: true }, factors: [] });
  const result = await requireAdmin(req, undefined, { getSupabaseRouteClientFn: signedIn(aal1), createServiceClientFn: () => db.client });
  assert.equal(isAdminAccessDenied(result) && result.error, ADMIN_MFA_ERRORS.enrolmentRequired);
});

test('switch on: a token with no aal claim is treated as no code', async () => {
  on();
  const db = fakeDb({ profile: { role: 'creator', is_admin: true }, factors: [verified] });
  const result = await requireAdmin(req, undefined, { getSupabaseRouteClientFn: signedIn(null), createServiceClientFn: () => db.client });
  assert.equal(result.ok, false);
});

test('switch on: a code-checked (aal2) admin passes, with the session id on the result', async () => {
  on();
  const db = fakeDb({ profile: { role: 'creator', is_admin: true }, factors: [verified] });
  const result = await requireAdmin(req, undefined, { getSupabaseRouteClientFn: signedIn(aal2), createServiceClientFn: () => db.client });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.sessionId, SESSION);
    assert.equal(result.aal, 'aal2');
  }
});

test('switch on: product viewers also need a code', async () => {
  on();
  const db = fakeDb({ profile: { role: 'listener', is_admin: false }, userRole: { role: 'product_viewer' }, factors: [verified] });
  const blocked = await requireAdminOrProductViewer(req, 'events', { getSupabaseRouteClientFn: signedIn(aal1), createServiceClientFn: () => db.client });
  assert.equal(blocked.ok, false);
  const allowed = await requireAdminOrProductViewer(req, 'events', { getSupabaseRouteClientFn: signedIn(aal2), createServiceClientFn: () => db.client });
  assert.equal(allowed.ok, true);
});

test('switch on: ordinary (non-admin) users get exactly the same answers as before', async () => {
  on();
  const db = fakeDb({ profile: { role: 'creator', is_admin: false }, userRole: null });
  for (const token of [aal1, aal2]) {
    const result = await requireAdmin(req, undefined, { getSupabaseRouteClientFn: signedIn(token), createServiceClientFn: () => db.client });
    assert.equal(isAdminAccessDenied(result) && result.status, 403);
    assert.equal(isAdminAccessDenied(result) && result.error, 'Forbidden - Admin access required');
  }
  assert.ok(!db.calls.some((x) => x.startsWith('auth:')), 'no authenticator lookups for non-admins');
});

test('switch on: the few routes that must work before a code (allowWithoutCode) still let an aal1 admin in', async () => {
  on();
  const db = fakeDb({ profile: { role: 'creator', is_admin: true }, factors: [verified] });
  const result = await requireAdmin(req, undefined, {
    getSupabaseRouteClientFn: signedIn(aal1),
    createServiceClientFn: () => db.client,
    allowWithoutCode: true,
  });
  assert.equal(result.ok, true);
});

test('switch on: the moderation-style routes that keep their own role check also need a code', async () => {
  on();
  const db = fakeDb({ factors: [verified] });
  const denied = await checkAdminSessionCode({ userId: ADMIN, serviceClient: db.client, accessToken: aal1 });
  assert.equal(denied?.error, ADMIN_MFA_ERRORS.required);
  assert.equal(await checkAdminSessionCode({ userId: ADMIN, serviceClient: db.client, accessToken: aal2 }), null);
});

// ---------------------------------------------------------------- switch on: fresh code for risky actions

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

test('switch on: a code older than 10 minutes is refused on a risky action, and the refusal is logged', async () => {
  on();
  const db = fakeDb({ events: [{ user_id: ADMIN, session_id: SESSION, action: 'sign_in', event: 'code_ok', created_at: minutesAgo(11) }] });
  const r = await requireRecentAdminCode({ userId: ADMIN, sessionId: SESSION, serviceClient: db.client }, 'payout_send');
  assert.deepEqual(r, { ok: false, status: 403, error: ADMIN_MFA_ERRORS.stepUpRequired, action: 'payout_send' });
  const logged = db.events.at(-1)!;
  assert.equal(logged.event, 'step_up_required');
  assert.equal(logged.action, 'payout_send');
  assert.equal(logged.user_id, ADMIN);
});

test('switch on: a fresh code from a DIFFERENT sign-in does not count', async () => {
  on();
  const db = fakeDb({ events: [{ user_id: ADMIN, session_id: OTHER_SESSION, action: 'sign_in', event: 'code_ok', created_at: minutesAgo(1) }] });
  const r = await requireRecentAdminCode({ userId: ADMIN, sessionId: SESSION, serviceClient: db.client }, 'payout_send');
  assert.equal(r.ok, false);
});

test('switch on: a wrong code is not a fresh code', async () => {
  on();
  const db = fakeDb({ events: [{ user_id: ADMIN, session_id: SESSION, action: 'payout_send', event: 'code_failed', created_at: minutesAgo(1) }] });
  const r = await requireRecentAdminCode({ userId: ADMIN, sessionId: SESSION, serviceClient: db.client }, 'payout_send');
  assert.equal(r.ok, false);
});

test('switch on: a code from the last 10 minutes on this sign-in passes', async () => {
  on();
  const db = fakeDb({ events: [{ user_id: ADMIN, session_id: SESSION, action: 'sign_in', event: 'code_ok', created_at: minutesAgo(9) }] });
  const r = await requireRecentAdminCode({ userId: ADMIN, sessionId: SESSION, serviceClient: db.client }, 'payout_send');
  assert.deepEqual(r, { ok: true });
});

test('switch on: if the log cannot be read, the risky action is refused (fails closed)', async () => {
  on();
  const db = fakeDb({ failEvents: true });
  const r = await requireRecentAdminCode({ userId: ADMIN, sessionId: SESSION, serviceClient: db.client }, 'payout_send');
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.status, 500);
});

// ---------------------------------------------------------------- the code check (/api/admin/mfa/verify)

function admin(db: ReturnType<typeof fakeDb>, token = aal1): MfaAdmin {
  return { userId: ADMIN, sessionId: SESSION, aal: readCheckedTokenClaims(token).aal, accessToken: token, serviceClient: db.client };
}

/** Fake Supabase Auth: accepts goodCode for the listed factor ids. Records paths and bodies sent. */
function fakeAuth(goodCode: string, goodFactors: string[] = ['f-phone']) {
  const sent: Array<{ path: string; body?: unknown }> = [];
  const fn = async (_token: string, path: string, init: { method: string; body?: any }) => {
    sent.push({ path, body: init.body });
    if (path.endsWith('/challenge')) return { ok: true, status: 200, data: { id: 'ch-1' } };
    if (path.endsWith('/verify')) {
      const id = path.split('/')[2];
      return goodFactors.includes(id) && init.body?.code === goodCode
        ? { ok: true, status: 200, data: { access_token: aal2, refresh_token: 'r2', expires_in: 3600, expires_at: 1 } }
        : { ok: false, status: 422, data: { msg: 'Invalid TOTP code entered' } };
    }
    if (path === '/factors' && init.method === 'POST') {
      return { ok: true, status: 200, data: { id: 'f-new', totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#000" d="M0 0h1v1H0z"/></svg>', secret: 'S3CR3T' } } };
    }
    if (init.method === 'DELETE') return { ok: true, status: 200, data: {} };
    return { ok: false, status: 404, data: {} };
  };
  return { fn, sent };
}

test('a wrong code is logged with the admin id and action, and the code itself is never stored', async () => {
  const db = fakeDb({ factors: [verified] });
  const auth = fakeAuth('123456');
  const r = await verifyAdminCode(admin(db), { code: '654321', action: 'payout_send' }, auth.fn);
  assert.equal(r.status, 401);
  assert.equal(r.body.session, undefined);
  assert.equal(db.events.length, 1);
  assert.deepEqual(
    { user_id: db.events[0].user_id, action: db.events[0].action, event: db.events[0].event },
    { user_id: ADMIN, action: 'payout_send', event: 'code_failed' },
  );
  assert.ok(!JSON.stringify(db.events).includes('654321'), 'the code must not be in the log');
});

test('a right code is logged as code_ok for this sign-in and returns the code-checked session', async () => {
  const db = fakeDb({ factors: [verified] });
  const r = await verifyAdminCode(admin(db), { code: '123 456', action: 'payout_send' }, fakeAuth('123456').fn);
  assert.equal(r.status, 200);
  assert.equal((r.body.session as any).access_token, aal2);
  assert.equal(db.events.at(-1)!.event, 'code_ok');
  assert.equal(db.events.at(-1)!.session_id, SESSION);
  assert.ok(!JSON.stringify(db.events).includes('123456'));
  // ...and it now counts as a fresh code for risky actions.
  on();
  assert.deepEqual(await requireRecentAdminCode({ userId: ADMIN, sessionId: SESSION, serviceClient: db.client }, 'payout_send'), { ok: true });
});

test('the code from the second (backup) device also works', async () => {
  const db = fakeDb({ factors: [verified, backup] });
  const r = await verifyAdminCode(admin(db), { code: '111222' }, fakeAuth('111222', ['f-backup']).fn);
  assert.equal(r.status, 200);
});

test(`after ${MAX_CODE_FAILURES} wrong codes in 10 minutes, codes are not checked at all for a while`, async () => {
  const events: Event[] = Array.from({ length: MAX_CODE_FAILURES }, () => ({
    user_id: ADMIN, session_id: SESSION, action: 'sign_in', event: 'code_failed', created_at: minutesAgo(2),
  }));
  const db = fakeDb({ factors: [verified], events });
  const auth = fakeAuth('123456');
  const r = await verifyAdminCode(admin(db), { code: '123456' }, auth.fn);
  assert.equal(r.status, 429);
  assert.equal(auth.sent.length, 0, 'Supabase is not even asked');
});

test('old wrong codes (over 10 minutes ago) do not count towards the limit', async () => {
  const events: Event[] = Array.from({ length: MAX_CODE_FAILURES }, () => ({
    user_id: ADMIN, session_id: SESSION, action: 'sign_in', event: 'code_failed', created_at: minutesAgo(11),
  }));
  const r = await verifyAdminCode(admin(fakeDb({ factors: [verified], events })), { code: '123456' }, fakeAuth('123456').fn);
  assert.equal(r.status, 200);
});

test('malformed codes are refused before anything is checked or logged', async () => {
  const db = fakeDb({ factors: [verified] });
  const auth = fakeAuth('123456');
  for (const code of ['', '12345', '1234567', 'abcdef', undefined]) {
    const r = await verifyAdminCode(admin(db), { code }, auth.fn);
    assert.equal(r.status, 400);
  }
  assert.equal(auth.sent.length, 0);
  assert.equal(db.events.length, 0);
});

test('an odd action name is not written to the log as-is', async () => {
  const db = fakeDb({ factors: [verified] });
  await verifyAdminCode(admin(db), { code: '000000', action: "x'; drop table" }, fakeAuth('123456').fn);
  assert.equal(db.events[0].action, 'sign_in');
});

// ---------------------------------------------------------------- adding and removing authenticators

test('switch on: a first authenticator cannot be added from the site (a stolen password is not enough)', async () => {
  on();
  const db = fakeDb({ factors: [] });
  const auth = fakeAuth('123456');
  const r = await startAdminEnrolment(admin(db), { name: 'Attacker phone' }, auth.fn);
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'mfa_enrolment_blocked');
  assert.equal(auth.sent.length, 0);
});

test('switch off: the first authenticator can be added; half-finished attempts are cleared first', async () => {
  delete process.env.ADMIN_MFA_ENFORCED;
  const db = fakeDb({ factors: [{ id: 'f-stale', factor_type: 'totp', status: 'unverified' }] });
  const r = await startAdminEnrolment(admin(db), { name: 'My phone' }, fakeAuth('123456').fn);
  assert.equal(r.status, 200);
  assert.equal(r.body.factorId, 'f-new');
  assert.ok(r.body.qrCode && r.body.secret);
  assert.deepEqual(db.deleted, ['f-stale']);
});

test('confirming a new authenticator logs "enrolled" and counts as a fresh code', async () => {
  const db = fakeDb({ factors: [{ id: 'f-new', factor_type: 'totp', status: 'unverified' }] });
  const r = await verifyAdminCode(admin(db), { code: '123456', factorId: 'f-new', action: 'mfa_factor_add' }, fakeAuth('123456', ['f-new']).fn);
  assert.equal(r.status, 200);
  assert.deepEqual(db.events.map((e) => e.event), ['enrolled', 'code_ok']);
});

test('a second authenticator needs a code-checked sign-in and a fresh code', async () => {
  on();
  const db = fakeDb({ factors: [verified] });
  const noCode = await startAdminEnrolment(admin(db, aal1), {}, fakeAuth('1').fn);
  assert.equal(noCode.body.error, ADMIN_MFA_ERRORS.required);
  const stale = await startAdminEnrolment(admin(db, aal2), {}, fakeAuth('1').fn);
  assert.equal(stale.body.error, ADMIN_MFA_ERRORS.stepUpRequired);
  db.events.push({ user_id: ADMIN, session_id: SESSION, action: 'sign_in', event: 'code_ok', created_at: minutesAgo(1) });
  const ok = await startAdminEnrolment(admin(db, aal2), {}, fakeAuth('1').fn);
  assert.equal(ok.status, 200);
});

test('switch on: the last authenticator cannot be removed', async () => {
  on();
  const db = fakeDb({ factors: [verified], events: [{ user_id: ADMIN, session_id: SESSION, action: 'sign_in', event: 'code_ok', created_at: minutesAgo(1) }] });
  const auth = fakeAuth('1');
  const r = await removeAdminFactor(admin(db, aal2), 'f-phone', auth.fn);
  assert.equal(r.status, 409);
  assert.ok(!auth.sent.some((s) => s.path === '/factors/f-phone'));
});

test('removing one of two authenticators needs a fresh code, and is logged', async () => {
  on();
  const db = fakeDb({ factors: [verified, backup] });
  const stale = await removeAdminFactor(admin(db, aal2), 'f-backup', fakeAuth('1').fn);
  assert.equal(stale.body.error, ADMIN_MFA_ERRORS.stepUpRequired);
  db.events.push({ user_id: ADMIN, session_id: SESSION, action: 'sign_in', event: 'code_ok', created_at: minutesAgo(1) });
  const r = await removeAdminFactor(admin(db, aal2), 'f-backup', fakeAuth('1').fn);
  assert.equal(r.status, 200);
  assert.equal(db.events.at(-1)!.event, 'factor_removed');
});

test('removing needs a code-checked sign-in even with the switch off', async () => {
  delete process.env.ADMIN_MFA_ENFORCED;
  const r = await removeAdminFactor(admin(fakeDb({ factors: [verified, backup] }), aal1), 'f-backup', fakeAuth('1').fn);
  assert.equal(r.body.error, ADMIN_MFA_ERRORS.required);
});

test('the list shows only confirmed authenticators, never secrets', async () => {
  const db = fakeDb({ factors: [verified, { id: 'f-stale', factor_type: 'totp', status: 'unverified' }, { id: 'p', factor_type: 'phone', status: 'verified' }] });
  const r = await listAdminFactors(admin(db, aal2));
  assert.deepEqual((r.body.factors as any[]).map((f) => f.id), ['f-phone']);
  assert.equal(r.body.codeChecked, true);
});

test('the QR code is sent to the page as an image address every browser can show', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path fill="#000" d="M0 0h1v1H0z"/></svg>';
  const expected = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  assert.equal(qrCodeImageSrc(svg), expected, 'raw SVG from the Supabase API');
  assert.equal(qrCodeImageSrc(`data:image/svg+xml;utf-8,${svg}`), expected, 'already prefixed, unencoded');
  assert.equal(qrCodeImageSrc(expected), expected, 'already prefixed and encoded');
  assert.equal(qrCodeImageSrc('data:image/svg+xml;base64,PHN2Zz4='), 'data:image/svg+xml;base64,PHN2Zz4=');
  for (const src of [qrCodeImageSrc(svg), qrCodeImageSrc(`data:image/svg+xml;utf-8,${svg}`)]) {
    const body = src.slice(src.indexOf(',') + 1);
    assert.ok(!/[#<>"\s]/.test(body), 'no characters that break an image address');
    assert.equal(decodeURIComponent(body), svg);
  }
  delete process.env.ADMIN_MFA_ENFORCED;
  const r = await startAdminEnrolment(admin(fakeDb({ factors: [] })), {}, fakeAuth('1').fn);
  assert.equal(r.body.qrCode, expected, 'the enrolment reply uses it');
});
