import type { SupabaseClient } from '@supabase/supabase-js';

type Row = Record<string, unknown>;
const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Small in-memory stand-in for the tables and two database functions a content sale touches.
 * Copies the live rules that matter: one purchase per buyer and item, and both functions return
 * the existing entry when called again with the same reference. Every call yields, so two
 * sale recorders started together really do interleave.
 */
export function fakeContentSalesDb(failures: { wallet?: number } = {}) {
  const tables: Record<string, Row[]> = {
    content_purchases: [],
    wallet_transactions: [],
    platform_revenue: [],
    profiles: [],
    albums: [],
    audio_tracks: [
      { id: 't1', title: 'Song', creator_id: 'creator', is_paid: true, price: 2, currency: 'USD', total_sales_count: 0, total_revenue: 0 },
    ],
  };
  let nextId = 1;

  const client = {
    from(table: string) {
      const filters: [string, unknown][] = [];
      let op: 'select' | 'insert' | 'update' = 'select';
      let values: Row = {};
      const run = async () => {
        await tick();
        const matches = () => tables[table].filter((r) => filters.every(([k, v]) => r[k] === v));
        if (op === 'insert') {
          const clash = tables[table].some(
            (r) => table === 'content_purchases' && ['user_id', 'content_id', 'content_type'].every((k) => r[k] === values[k]));
          if (clash) return { data: [], error: { code: '23505' } };
          const row = { id: `row${nextId++}`, download_count: 0, purchased_at: null, ...values };
          tables[table].push(row);
          return { data: [{ ...row }], error: null };
        }
        const rows = matches();
        if (op === 'update') rows.forEach((r) => Object.assign(r, values));
        return { data: rows.map((r) => ({ ...r })), error: null };
      };
      const one = async () => {
        const { data, error } = await run();
        return { data: data[0] ?? null, error };
      };
      const q: Record<string, unknown> = {
        select: () => q,
        limit: () => q,
        eq: (k: string, v: unknown) => (filters.push([k, v]), q),
        insert: (v: Row) => ((op = 'insert'), (values = v), q),
        update: (v: Row) => ((op = 'update'), (values = v), q),
        single: one,
        maybeSingle: one,
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad),
      };
      return q;
    },
    async rpc(name: string, a: Row) {
      await tick();
      if (name === 'add_wallet_transaction') {
        if (failures.wallet) {
          failures.wallet -= 1;
          return { data: null, error: { message: 'wallet down' } };
        }
        const same = tables.wallet_transactions.some(
          (r) => r.user_id === a.user_uuid && r.reference_id === a.reference_id && r.transaction_type === a.transaction_type);
        if (!same) {
          tables.wallet_transactions.push({
            id: `row${nextId++}`, user_id: a.user_uuid, transaction_type: a.transaction_type,
            amount: a.amount, currency: a.p_currency, reference_id: a.reference_id });
        }
      } else if (name === 'insert_platform_revenue') {
        if (!tables.platform_revenue.some((r) => r.stripe_payment_intent_id === a.p_stripe_payment_intent_id)) {
          tables.platform_revenue.push(
            Object.fromEntries(Object.entries(a).map(([k, v]) => [k.replace(/^p_/, ''), v])));
        }
      } else {
        throw new Error(`unexpected rpc ${name}`);
      }
      return { data: null, error: null };
    },
  };

  const sum = (table: string, column: string, where: (r: Row) => boolean = () => true) =>
    Math.round(tables[table].filter(where).reduce((n, r) => n + Number(r[column]), 0) * 100) / 100;

  return {
    client: client as unknown as SupabaseClient,
    tables,
    balance: (userId: string) => sum('wallet_transactions', 'amount', (r) => r.user_id === userId),
    feeCents: () => sum('platform_revenue', 'platform_fee_amount'),
  };
}
