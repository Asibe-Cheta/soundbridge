import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isEligibleForFirstInstitutionalGrant,
  processPartnerAttribution,
} from '../partner-referrals';

/**
 * Covers the mobile "immediate session" signup path (email confirmation is
 * off for this project, so this is the MAIN path for Sound Academy / Abbey
 * Road Institute signups, not a fallback): mobile calls
 * POST /api/auth/post-signup-confirm with a Bearer token right after
 * supabase.auth.signUp() returns a session, which reaches
 * processPartnerAttributionForAuthUser -> processPartnerAttribution with no
 * cookies at all (source comes from user_metadata) and a real auth
 * created_at. These tests exercise that function directly with a fake
 * supabase client, mirroring the shape used in
 * early-adopter-conversion.test.ts / admin-auth-product-viewer.test.ts.
 */

function makeInstitutionalAccessBuilder(existingRow: { id: string } | null) {
  return {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    maybeSingle: async () => ({ data: existingRow, error: null }),
  };
}

function makePartnerRegistrationsBuilder() {
  return {
    select() {
      return this;
    },
    ilike() {
      return this;
    },
    eq() {
      return this;
    },
    then(resolve: (v: { data: unknown[]; error: null }) => void) {
      resolve({ data: [], error: null });
    },
  };
}

function makeFakeSupabase(existingInstitutionalRow: { id: string } | null) {
  const rpcCalls: { name: string; args: unknown }[] = [];
  const supabase = {
    from(table: string) {
      if (table === 'institutional_access') return makeInstitutionalAccessBuilder(existingInstitutionalRow);
      if (table === 'partner_registrations') return makePartnerRegistrationsBuilder();
      throw new Error(`unexpected table in test: ${table}`);
    },
    rpc(_name: string, args: unknown) {
      rpcCalls.push({ name: 'grant_institutional_access', args });
      return Promise.resolve({ error: null });
    },
  } as unknown as SupabaseClient;
  return { supabase, rpcCalls };
}

const ONE_HOUR_MS = 60 * 60 * 1000;
const now = () => new Date().toISOString();
const hoursAgo = (hours: number) => new Date(Date.now() - hours * ONE_HOUR_MS).toISOString();

test('isEligibleForFirstInstitutionalGrant: brand new account, no existing row -> eligible', async () => {
  const { supabase } = makeFakeSupabase(null);
  const eligible = await isEligibleForFirstInstitutionalGrant(supabase, 'user-1', 'sound_academy', hoursAgo(1));
  assert.equal(eligible, true);
});

test('isEligibleForFirstInstitutionalGrant: account created >24h ago -> not eligible, even with no existing row', async () => {
  const { supabase } = makeFakeSupabase(null);
  const eligible = await isEligibleForFirstInstitutionalGrant(supabase, 'user-1', 'sound_academy', hoursAgo(25));
  assert.equal(eligible, false);
});

test('isEligibleForFirstInstitutionalGrant: existing institutional_access row -> not eligible, even if created <24h ago', async () => {
  const { supabase } = makeFakeSupabase({ id: 'row-1' });
  const eligible = await isEligibleForFirstInstitutionalGrant(supabase, 'user-1', 'sound_academy', hoursAgo(1));
  assert.equal(eligible, false);
});

test('isEligibleForFirstInstitutionalGrant: missing createdAt -> fails closed, not eligible', async () => {
  const { supabase } = makeFakeSupabase(null);
  const eligible = await isEligibleForFirstInstitutionalGrant(supabase, 'user-1', 'sound_academy', null);
  assert.equal(eligible, false);
});

test('mobile immediate-session Sound Academy signup: brand new account -> grants, with tier hardcoded to premium', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase(null);
  await processPartnerAttribution(supabase, {
    userId: 'user-1',
    email: 'student@example.com',
    metadata: { source: 'sound_academy' },
    createdAt: now(),
  });

  assert.equal(rpcCalls.length, 1);
  assert.deepEqual(rpcCalls[0].args, {
    p_user_id: 'user-1',
    p_institution: 'sound_academy',
    p_access_tier: 'premium',
  });
});

test('mobile immediate-session Abbey Road Institute signup: brand new account -> grants', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase(null);
  await processPartnerAttribution(supabase, {
    userId: 'user-2',
    email: 'student@example.com',
    metadata: { source: 'abbey_road_institute' },
    createdAt: now(),
  });

  assert.equal(rpcCalls.length, 1);
  assert.deepEqual(rpcCalls[0].args, {
    p_user_id: 'user-2',
    p_institution: 'abbey_road_institute',
    p_access_tier: 'premium',
  });
});

test('repeated call for an account that already has an institutional_access row -> does not re-grant', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase({ id: 'row-1' });
  await processPartnerAttribution(supabase, {
    userId: 'user-1',
    email: 'student@example.com',
    metadata: { source: 'sound_academy' },
    createdAt: now(),
  });

  assert.equal(rpcCalls.length, 0);
});

test('call for an account older than 24h -> does not grant, even with no existing row', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase(null);
  await processPartnerAttribution(supabase, {
    userId: 'user-1',
    email: 'student@example.com',
    metadata: { source: 'sound_academy' },
    createdAt: hoursAgo(48),
  });

  assert.equal(rpcCalls.length, 0);
});

test('call with no createdAt at all (e.g. a caller that forgot to pass it) -> fails closed, does not grant', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase(null);
  await processPartnerAttribution(supabase, {
    userId: 'user-1',
    email: 'student@example.com',
    metadata: { source: 'sound_academy' },
  });

  assert.equal(rpcCalls.length, 0);
});

test('non-institutional source -> no RPC call at all, gate never runs', async () => {
  const { supabase, rpcCalls } = makeFakeSupabase(null);
  await processPartnerAttribution(supabase, {
    userId: 'user-1',
    email: 'someone@example.com',
    metadata: { source: 'not_a_real_institution' },
    createdAt: now(),
  });

  assert.equal(rpcCalls.length, 0);
});
