import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPushToken, getPushTokensForUsers } from '../push-notifications';

const VALID_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const VALID_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';
const VALID_C = 'ExponentPushToken[cccccccccccccccccccccc]';

type ProfileRow = { id: string; expo_push_token: string | null };
type TokenRow = { user_id: string; push_token: string | null; active?: boolean };

function makeFakeSupabase(profiles: ProfileRow[], userPushTokens: TokenRow[]) {
  function makeBuilder(table: 'profiles' | 'user_push_tokens') {
    const filters: Array<{ col: string; op: 'eq' | 'in'; val: unknown }> = [];

    function runQuery() {
      const source = table === 'profiles' ? profiles : userPushTokens;
      return source.filter((row) =>
        filters.every(({ col, op, val }) => {
          const rowVal = (row as Record<string, unknown>)[col];
          if (op === 'eq') return rowVal === val;
          if (op === 'in') return (val as unknown[]).includes(rowVal);
          return true;
        }),
      );
    }

    const builder: any = {
      select() {
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push({ col, op: 'eq', val });
        return builder;
      },
      in(col: string, val: unknown[]) {
        filters.push({ col, op: 'in', val });
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
        return builder;
      },
      maybeSingle() {
        const rows = runQuery();
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        return Promise.resolve({ data: runQuery(), error: null }).then(resolve, reject);
      },
    };
    return builder;
  }

  return { from: (table: 'profiles' | 'user_push_tokens') => makeBuilder(table) } as unknown as SupabaseClient;
}

test('getPushToken: prefers profiles.expo_push_token when present and valid', async () => {
  const supabase = makeFakeSupabase(
    [{ id: 'u1', expo_push_token: VALID_A }],
    [{ user_id: 'u1', push_token: VALID_B, active: true }],
  );
  assert.equal(await getPushToken(supabase, 'u1'), VALID_A);
});

test('getPushToken: falls back to user_push_tokens when the profile has none', async () => {
  const supabase = makeFakeSupabase(
    [{ id: 'u1', expo_push_token: null }],
    [{ user_id: 'u1', push_token: VALID_B, active: true }],
  );
  assert.equal(await getPushToken(supabase, 'u1'), VALID_B);
});

test('getPushToken: returns null when neither source has a token', async () => {
  const supabase = makeFakeSupabase([{ id: 'u1', expo_push_token: null }], []);
  assert.equal(await getPushToken(supabase, 'u1'), null);
});

test('getPushToken: ignores a malformed profile token and falls back', async () => {
  const supabase = makeFakeSupabase(
    [{ id: 'u1', expo_push_token: 'not-a-real-token' }],
    [{ user_id: 'u1', push_token: VALID_B, active: true }],
  );
  assert.equal(await getPushToken(supabase, 'u1'), VALID_B);
});

test('getPushTokensForUsers: returns an empty map for an empty input without querying', async () => {
  const supabase = makeFakeSupabase([], []);
  const result = await getPushTokensForUsers(supabase, []);
  assert.equal(result.size, 0);
});

test('getPushTokensForUsers: mixes profile-sourced and fallback-sourced tokens correctly', async () => {
  const supabase = makeFakeSupabase(
    [
      { id: 'u1', expo_push_token: VALID_A }, // profile has it
      { id: 'u2', expo_push_token: null }, // profile empty, falls back
      { id: 'u3', expo_push_token: null }, // neither source has one
    ],
    [{ user_id: 'u2', push_token: VALID_B, active: true }],
  );
  const result = await getPushTokensForUsers(supabase, ['u1', 'u2', 'u3']);
  assert.equal(result.get('u1'), VALID_A);
  assert.equal(result.get('u2'), VALID_B);
  assert.equal(result.has('u3'), false);
  assert.equal(result.size, 2);
});

test('getPushTokensForUsers: profile token wins even when a fallback row also exists for the same user', async () => {
  const supabase = makeFakeSupabase(
    [{ id: 'u1', expo_push_token: VALID_A }],
    [{ user_id: 'u1', push_token: VALID_C, active: true }],
  );
  const result = await getPushTokensForUsers(supabase, ['u1']);
  assert.equal(result.get('u1'), VALID_A);
});

test('getPushTokensForUsers: matches calling getPushToken once per user', async () => {
  const profiles: ProfileRow[] = [
    { id: 'u1', expo_push_token: VALID_A },
    { id: 'u2', expo_push_token: null },
  ];
  const tokens: TokenRow[] = [{ user_id: 'u2', push_token: VALID_B, active: true }];
  const bulkSupabase = makeFakeSupabase(profiles, tokens);
  const bulk = await getPushTokensForUsers(bulkSupabase, ['u1', 'u2']);

  for (const id of ['u1', 'u2']) {
    const singleSupabase = makeFakeSupabase(profiles, tokens);
    const single = await getPushToken(singleSupabase, id);
    assert.equal(bulk.get(id) ?? null, single);
  }
});
