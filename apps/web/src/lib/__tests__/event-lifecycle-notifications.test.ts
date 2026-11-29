import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  notifyEventCancelled,
  notifyEventPostponed,
  didEventDateChange,
} from '../event-lifecycle-notifications';

type TicketRow = { user_id: string | null; status: string };

function makeFakeSupabase(tickets: TicketRow[]) {
  const insertedNotifications: any[] = [];

  const supabase = {
    from(table: string) {
      if (table === 'purchased_event_tickets') {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          in(_col: string, statuses: string[]) {
            const rows = tickets.filter((t) => statuses.includes(t.status));
            return Promise.resolve({ data: rows, error: null });
          },
        };
      }
      if (table === 'notifications') {
        return {
          insert(rows: any[]) {
            insertedNotifications.push(...rows);
            return Promise.resolve({ error: null });
          },
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  } as unknown as SupabaseClient;

  return { supabase, insertedNotifications };
}

test('didEventDateChange: true only when the date actually differs', () => {
  assert.equal(didEventDateChange('2027-01-01T00:00:00Z', '2027-01-02T00:00:00Z'), true);
  assert.equal(didEventDateChange('2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z'), false);
  assert.equal(didEventDateChange('not-a-date', '2027-01-01T00:00:00Z'), false);
});

test('notifyEventCancelled: no-op when there are no ticket holders', async () => {
  const { supabase, insertedNotifications } = makeFakeSupabase([]);
  const result = await notifyEventCancelled(supabase, { eventId: 'evt-1', eventTitle: 'Gospel Night' });
  assert.deepEqual(result, { success: true, notified_count: 0 });
  assert.equal(insertedNotifications.length, 0);
});

test('notifyEventCancelled: inserts an in-app row for every distinct ticket holder, deduped', async () => {
  const { supabase, insertedNotifications } = makeFakeSupabase([
    { user_id: 'u1', status: 'active' },
    { user_id: 'u1', status: 'used' }, // same user, two tickets -- must not double-notify
    { user_id: 'u2', status: 'active' },
    { user_id: 'u3', status: 'refunded' }, // excluded status
  ]);
  const tokenMap = new Map<string, string>(); // nobody has a token for this test
  const result = await notifyEventCancelled(
    supabase,
    { eventId: 'evt-1', eventTitle: 'Gospel Night' },
    { getPushTokensForUsersFn: async () => tokenMap },
  );
  assert.equal(result.notified_count, 2);
  assert.equal(insertedNotifications.length, 2);
  assert.deepEqual(
    insertedNotifications.map((r) => r.user_id).sort(),
    ['u1', 'u2'],
  );
  for (const row of insertedNotifications) {
    assert.equal(row.type, 'event_cancelled');
    assert.equal(row.related_id, 'evt-1');
    assert.equal(row.related_type, 'event');
    assert.deepEqual(row.data, { eventId: 'evt-1' });
    assert.equal(row.read, false);
  }
});

test('notifyEventCancelled: only sends push to users with a resolved token, via the injected bulk lookup', async () => {
  const { supabase } = makeFakeSupabase([
    { user_id: 'u1', status: 'active' },
    { user_id: 'u2', status: 'active' },
  ]);
  const sentMessages: any[] = [];
  await notifyEventCancelled(
    supabase,
    { eventId: 'evt-1', eventTitle: 'Gospel Night' },
    {
      getPushTokensForUsersFn: async () => new Map([['u1', 'ExponentPushToken[aaa]']]),
      sendPushFn: async (messages) => {
        sentMessages.push(...messages);
        return [];
      },
    },
  );
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].to, 'ExponentPushToken[aaa]');
  assert.equal(sentMessages[0].data.eventId, 'evt-1');
  assert.equal(sentMessages[0].data.type, 'event_cancelled');
});

test('notifyEventPostponed: uses the event_postponed type and includes eventId in the push data', async () => {
  const { supabase, insertedNotifications } = makeFakeSupabase([{ user_id: 'u1', status: 'active' }]);
  const sentMessages: any[] = [];
  const result = await notifyEventPostponed(
    supabase,
    { eventId: 'evt-2', eventTitle: 'Jazz Room', newEventDate: '2027-03-15T18:00:00Z' },
    {
      getPushTokensForUsersFn: async () => new Map([['u1', 'ExponentPushToken[bbb]']]),
      sendPushFn: async (messages) => {
        sentMessages.push(...messages);
        return [];
      },
    },
  );
  assert.equal(result.notified_count, 1);
  assert.equal(insertedNotifications[0].type, 'event_postponed');
  assert.equal(sentMessages[0].data.type, 'event_postponed');
  assert.equal(sentMessages[0].data.eventId, 'evt-2');
});

test('a failed in-app insert does not prevent push from still being attempted', async () => {
  const supabase = {
    from(table: string) {
      if (table === 'purchased_event_tickets') {
        return {
          select() {
            return this;
          },
          eq() {
            return this;
          },
          in() {
            return Promise.resolve({ data: [{ user_id: 'u1', status: 'active' }], error: null });
          },
        };
      }
      if (table === 'notifications') {
        return { insert: () => Promise.resolve({ error: { message: 'boom' } }) };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  } as unknown as SupabaseClient;

  const sentMessages: any[] = [];
  const result = await notifyEventCancelled(
    supabase,
    { eventId: 'evt-3', eventTitle: 'Comedy Night' },
    {
      getPushTokensForUsersFn: async () => new Map([['u1', 'ExponentPushToken[ccc]']]),
      sendPushFn: async (messages) => {
        sentMessages.push(...messages);
        return [];
      },
    },
  );
  assert.equal(result.success, true);
  assert.equal(sentMessages.length, 1);
});
