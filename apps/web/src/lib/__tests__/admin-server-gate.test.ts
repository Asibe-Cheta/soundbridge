import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAdminServerGate } from '../admin-server-gate';

type FakeProfile = { role: string | null; is_admin: boolean } | null;
type FakeUserRole = { role: string } | null;

function makeFakeServiceClient(profile: FakeProfile, userRole: FakeUserRole) {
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
        throw new Error(`unexpected table in test: ${table}`);
      },
    }) as any;
}

function fakeAuthedUser(id: string) {
  return async () => ({ user: { id } as any, error: null, supabase: null as any, mode: 'cookie' as const });
}

test('allows a full admin through', async () => {
  const result = await checkAdminServerGate({
    getSupabaseRouteClientFn: fakeAuthedUser('admin-1') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'admin', is_admin: false }, null),
  });
  assert.deepEqual(result, { ok: true, isProductViewerOnly: false });
});

test('allows a product_viewer through, flagged as product-viewer-only', async () => {
  const result = await checkAdminServerGate({
    getSupabaseRouteClientFn: fakeAuthedUser('viewer-1') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'listener', is_admin: false }, { role: 'product_viewer' }),
  });
  assert.deepEqual(result, { ok: true, isProductViewerOnly: true });
});

test('denies a plain logged-in user with reason "forbidden" (not "unauthenticated")', async () => {
  const result = await checkAdminServerGate({
    getSupabaseRouteClientFn: fakeAuthedUser('user-1') as any,
    createServiceClientFn: makeFakeServiceClient({ role: 'creator', is_admin: false }, null),
  });
  assert.deepEqual(result, { ok: false, reason: 'forbidden' });
});

test('denies an unauthenticated visitor with reason "unauthenticated"', async () => {
  const result = await checkAdminServerGate({
    getSupabaseRouteClientFn: (async () => ({ user: null, error: null, supabase: null as any, mode: 'cookie' as const })) as any,
    createServiceClientFn: makeFakeServiceClient(null, null),
  });
  assert.deepEqual(result, { ok: false, reason: 'unauthenticated' });
});
