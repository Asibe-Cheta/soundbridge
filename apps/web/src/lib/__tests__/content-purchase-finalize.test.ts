import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import type Stripe from 'stripe';

// The push notification at the end builds its own client. Point it at a closed local port, never a real project.
process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
const finalizeModule = import('@/src/lib/content-purchase-finalize');
const finalizeContentPurchaseFromPaymentIntent = async (
  ...args: Parameters<Awaited<typeof finalizeModule>['finalizeContentPurchaseFromPaymentIntent']>
) => (await finalizeModule).finalizeContentPurchaseFromPaymentIntent(...args);

type Write = { client: string; table: string; row: Record<string, unknown> };

const TRACK = { id: 't1', title: 'Song', creator_id: 'creator', is_paid: true, price: 2, currency: 'USD' };

/** Records writes; every read of audio_tracks finds TRACK and every other read finds nothing. */
function fakeClient(name: string, writes: Write[], insertError: unknown = null) {
  return {
    rpc: async () => ({ data: null, error: null }),
    from(table: string) {
      let row: Record<string, unknown> | null = table === 'audio_tracks' ? TRACK : null;
      let error: unknown = null;
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'not', 'update']) q[m] = () => q;
      q.insert = (r: Record<string, unknown>) => {
        writes.push({ client: name, table, row: r });
        error = insertError;
        row = insertError ? null : { id: 'p1', ...r };
        return q;
      };
      q.single = q.maybeSingle = async () => ({ data: row, error });
      return q;
    },
  } as unknown as SupabaseClient;
}

const user = { id: 'buyer', user_metadata: {} } as unknown as User;
const intent = (over: Record<string, unknown> = {}) =>
  ({
    id: 'pi_1',
    amount: 200,
    currency: 'usd',
    metadata: { buyer_id: 'buyer', creator_id: 'creator', content_id: 't1', content_type: 'track' },
    ...over,
  }) as unknown as Stripe.PaymentIntent;

test('the purchase record is written by the server client, never the user client', async () => {
  const writes: Write[] = [];
  const result = await finalizeContentPurchaseFromPaymentIntent(
    fakeClient('user', writes), user, intent(), fakeClient('service', writes));
  assert.equal(result.ok, true);
  const purchases = writes.filter((w) => w.table === 'content_purchases');
  assert.deepEqual(purchases.map((w) => w.client), ['service']);
  assert.equal(purchases[0].row.user_id, 'buyer');
  assert.equal(purchases[0].row.transaction_id, 'pi_1');
});

test('nothing is written for someone else\'s payment or the wrong amount', async () => {
  const bad = [
    intent({ metadata: { buyer_id: 'other', content_id: 't1', content_type: 'track' } }),
    intent({ amount: 1 }),
    intent({ currency: 'ngn' }),
  ];
  for (const pi of bad) {
    const writes: Write[] = [];
    const result = await finalizeContentPurchaseFromPaymentIntent(
      fakeClient('user', writes), user, pi, fakeClient('service', writes));
    assert.equal(result.ok, false);
    assert.deepEqual(writes, []);
  }
});

test('a failed insert is reported, not hidden', async () => {
  const result = await finalizeContentPurchaseFromPaymentIntent(
    fakeClient('user', []), user, intent(), fakeClient('service', [], { code: '42501' }));
  assert.deepEqual([result.ok, 'status' in result && result.status], [false, 500]);
});
