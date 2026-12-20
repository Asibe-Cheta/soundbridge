import type { SupabaseClient } from '@supabase/supabase-js';

type Row = Record<string, any>;
const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * In-memory stand-in for the tables and database functions a Request Room payment touches.
 * finalize_request_room_payment copies the real function's rules (one at a time per payment,
 * all or nothing, skips whatever already exists). The real function is tested separately
 * against Postgres: scripts/tests/request-room-finalization.sh.
 */
export function fakeRequestRoomDb(fail: { wallet?: number; revenue?: number; request?: number } = {}) {
  const tables: Record<string, Row[]> = {
    request_room_sessions: [{ id: 'session', creator_id: 'creator', total_tips_collected: 0, total_requests_received: 0 }],
    request_room_requests: [],
    request_room_leads: [],
    wallet_transactions: [],
    platform_revenue: [],
    tip_finalize_failures: [],
  };
  let lock: Promise<unknown> = Promise.resolve();
  const failOnce = (step: 'wallet' | 'revenue' | 'request') => {
    if (fail[step]) {
      fail[step]! -= 1;
      throw new Error(`${step} down`);
    }
  };

  const wallet = (a: Row) => {
    failOnce('wallet');
    if (!tables.wallet_transactions.some((r) => r.reference_id === a.reference_id && r.user_id === a.user_uuid)) {
      tables.wallet_transactions.push({
        user_id: a.user_uuid, amount: a.amount, currency: a.p_currency, reference_id: a.reference_id });
    }
  };
  const revenue = (a: Row) => {
    failOnce('revenue');
    if (!tables.platform_revenue.some((r) => r.id === a.p_stripe_payment_intent_id)) {
      tables.platform_revenue.push({
        id: a.p_stripe_payment_intent_id, gross: a.p_gross_amount, fee: a.p_platform_fee_amount });
    }
  };
  const finalize = async (a: Row) => {
    const before = structuredClone(tables);
    try {
      await tick();
      wallet({ user_uuid: a.p_creator_id, reference_id: a.p_payment_id, p_currency: a.p_currency,
        amount: (a.p_gross_minor - a.p_platform_fee_minor) / 100 });
      revenue({ p_stripe_payment_intent_id: a.p_payment_id, p_gross_amount: a.p_gross_minor,
        p_platform_fee_amount: a.p_platform_fee_minor });
      const session = tables.request_room_sessions.find((r) => r.id === a.p_session_id);
      if (session && !tables.request_room_requests.some((r) => r.payment_intent_id === a.p_payment_id)) {
        failOnce('request');
        tables.request_room_requests.push({ session_id: session.id, creator_id: a.p_creator_id,
          payment_intent_id: a.p_payment_id, tip_amount: a.p_gross_minor / 100, status: 'pending' });
        session.total_tips_collected += a.p_gross_minor / 100;
        session.total_requests_received += 1;
        if (a.p_lead_email) tables.request_room_leads.push({ email: a.p_lead_email });
      }
      return { data: { session_missing: !session }, error: null };
    } catch (error) {
      for (const name of Object.keys(tables)) tables[name] = before[name];
      return { data: null, error: { message: (error as Error).message } };
    }
  };

  const client = {
    from(table: string) {
      const filters: [string, unknown][] = [];
      let change: ((rows: Row[]) => void) | null = null;
      const run = async () => {
        await tick();
        const rows = tables[table].filter((r) => filters.every(([k, v]) => r[k] === v));
        change?.(rows);
        return { data: rows.map((r) => ({ ...r })), error: null };
      };
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: unknown) => (filters.push([k, v]), q),
        insert: (v: Row) => ((change = () => void tables[table].push({ ...v })), q),
        update: (v: Row) => ((change = (rows) => rows.forEach((r) => Object.assign(r, v))), q),
        maybeSingle: async () => ({ data: (await run()).data[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => run().then(ok, bad),
      };
      return q;
    },
    async rpc(name: string, args: Row) {
      await tick();
      if (name === 'finalize_request_room_payment') {
        const turn = lock.then(() => finalize(args));
        lock = turn;
        return turn;
      }
      try {
        if (name === 'add_wallet_transaction') wallet(args);
        else if (name === 'insert_platform_revenue') revenue(args);
        else throw new Error(`unexpected rpc ${name}`);
        return { data: null, error: null };
      } catch (error) {
        return { data: null, error: { message: (error as Error).message } };
      }
    },
  };
  return { client: client as unknown as SupabaseClient, tables };
}
