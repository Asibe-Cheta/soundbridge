import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { NextRequest } from 'next/server';
import { requireAdmin, requireAdminOrProductViewer, isAdminAccessDenied } from '../admin-auth';

/**
 * product_viewer v1. Two concerns:
 * 1. requireAdminOrProductViewer behaves correctly on its own (grants the
 *    new role, still grants full admins, denies everyone else, logs access).
 * 2. CRITICAL REGRESSION: requireAdmin() itself -- the gate every other
 *    admin route still calls unchanged -- must keep excluding
 *    product_viewer by default. If this ever breaks, product_viewer
 *    silently gains access to every money/write route in the app.
 */

type FakeProfile = { role: string | null; is_admin: boolean } | null;
type FakeUserRole = { role: string } | null;

function makeFakeServiceClient(profile: FakeProfile, userRole: FakeUserRole, insertedLogs: any[]) {
  return () =>
    ({
      from(table: string) {
        if (table === 'profiles') {
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            maybeSingle: async () => ({ data: profile, error: null }),
          };
        }
        if (table === 'user_roles') {
          return {
            select() {
              return this;
            },
            eq() {
              return this;
            },
            maybeSingle: async () => ({ data: userRole, error: null }),
          };
        }
        if (table === 'admin_access_log') {
          return {
            insert: async (row: any) => {
              insertedLogs.push(row);
              return { error: null };
            },
          };
        }
        throw new Error(`unexpected table in test: ${table}`);
      },
    }) as any;
}

function fakeRequest(): NextRequest {
  return {} as NextRequest;
}

function fakeAuthedUser(id: string) {
  return async () => ({ user: { id } as any, error: null, supabase: null as any, mode: 'cookie' as const });
}

test('requireAdminOrProductViewer allows a product_viewer-only user', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: fakeAuthedUser('viewer-1') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'listener', is_admin: false }, { role: 'product_viewer' }, insertedLogs),
  });
  assert.equal(result.ok, true);
});

test('requireAdminOrProductViewer still allows a full admin', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: fakeAuthedUser('admin-1') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'admin', is_admin: false }, null, insertedLogs),
  });
  assert.equal(result.ok, true);
});

test('requireAdminOrProductViewer denies a plain user with no role at all', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: fakeAuthedUser('user-1') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'creator', is_admin: false }, null, insertedLogs),
  });
  assert.equal(result.ok, false);
  if (isAdminAccessDenied(result)) assert.equal(result.status, 403);
  assert.equal(insertedLogs.length, 0, 'a denied request must never be logged as an access');
});

test('requireAdminOrProductViewer denies with 401 when unauthenticated', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: (async () => ({ user: null, error: null, supabase: null as any, mode: 'cookie' as const })) as any,
    createServiceClientFn: makeFakeServiceClient(null, null, insertedLogs),
  });
  assert.equal(result.ok, false);
  if (isAdminAccessDenied(result)) assert.equal(result.status, 401);
});

test('requireAdminOrProductViewer logs a successful access with the right user id and page', async () => {
  const insertedLogs: any[] = [];
  await requireAdminOrProductViewer(fakeRequest(), 'curated-opportunities', {
    getSupabaseRouteClientFn: fakeAuthedUser('viewer-2') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'listener', is_admin: false }, { role: 'product_viewer' }, insertedLogs),
  });
  assert.equal(insertedLogs.length, 1);
  assert.equal(insertedLogs[0].user_id, 'viewer-2');
  assert.equal(insertedLogs[0].page, 'curated-opportunities');
});

test('a logging failure does not block the page -- access is still granted', async () => {
  const getSupabaseRouteClientFn = fakeAuthedUser('viewer-3');
  const createServiceClientFn = () =>
    ({
      from(table: string) {
        if (table === 'profiles') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: 'listener', is_admin: false }, error: null }) }) }) };
        }
        if (table === 'user_roles') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: 'product_viewer' }, error: null }) }) }) };
        }
        if (table === 'admin_access_log') {
          return { insert: async () => ({ error: new Error('insert failed') }) };
        }
        throw new Error(`unexpected table in test: ${table}`);
      },
    }) as any;

  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: getSupabaseRouteClientFn as any,
    createServiceClientFn,
  });
  assert.equal(result.ok, true);
});

test('requireAdminOrProductViewer marks isProductViewerOnly true for a product_viewer-only user', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: fakeAuthedUser('viewer-5') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'listener', is_admin: false }, { role: 'product_viewer' }, insertedLogs),
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.isProductViewerOnly, true);
});

test('requireAdminOrProductViewer marks isProductViewerOnly false for a full admin (via profiles.role)', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: fakeAuthedUser('admin-2') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'admin', is_admin: false }, null, insertedLogs),
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.isProductViewerOnly, false);
});

test('requireAdminOrProductViewer marks isProductViewerOnly false for is_admin=true, even with no role set', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdminOrProductViewer(fakeRequest(), 'events', {
    getSupabaseRouteClientFn: fakeAuthedUser('admin-3') as any,
    createServiceClientFn: makeFakeServiceClient({ role: null, is_admin: true }, null, insertedLogs),
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.isProductViewerOnly, false);
});

test('REGRESSION: requireAdmin() with its own defaults still excludes product_viewer', async () => {
  const insertedLogs: any[] = [];
  const result = await requireAdmin(fakeRequest(), undefined, {
    getSupabaseRouteClientFn: fakeAuthedUser('viewer-4') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'listener', is_admin: false }, { role: 'product_viewer' }, insertedLogs),
  });
  assert.equal(result.ok, false);
  if (isAdminAccessDenied(result)) assert.equal(result.status, 403);
});
