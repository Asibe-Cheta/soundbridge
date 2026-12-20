/**
 * Runs the real webhook code against the real database functions on a throwaway Postgres.
 * Started by scripts/tests/payment-reversals.sh, not by `npm test`.
 */
import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import type Stripe from 'stripe';
import { handleStripeDispute, syncStripeRefunds } from '@/src/lib/payment-reversals';
import { recordContentSale } from '@/src/lib/content-sale';

const host = process.env.REVERSALS_TEST_DB ?? '';
assert.match(host, /^\/(private\/)?tmp\//, 'only ever runs on the throwaway local database');

const sql = (query: string) =>
  new Promise<string>((resolve, reject) =>
    execFile('psql', ['-h', host, '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query],
      (error, stdout, stderr) => (error ? reject(new Error(stderr.trim())) : resolve(stdout.trim()))));
const lit = (v: unknown): string =>
  v === null || v === undefined ? 'null'
    : typeof v === 'number' || typeof v === 'boolean' ? String(v)
      : `'${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replace(/'/g, "''")}'`;

/** The few Supabase calls this code makes, sent to Postgres as the server role. */
const attempt = async (query: string, parse: (out: string) => unknown) => {
  try {
    return { data: parse(await sql(`set role service_role; ${query}`)), error: null };
  } catch (e) {
    const message = (e as Error).message;
    return { data: null, error: { message, code: message.includes('duplicate key') ? '23505' : 'X' } };
  }
};
const json = (out: string) => (out ? JSON.parse(out) : null);
let failNextRpc = false;
const db: any = {
  rpc: async (name: string, args: object) => {
    if (failNextRpc) { failNextRpc = false; return { data: null, error: { message: 'database down' } }; }
    return attempt(`select to_json(${name}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(',')}))`, json);
  },
  from: (table: string) => {
    const where: string[] = [];
    let body: ((w: string) => string) | null = null;
    const run = () => {
      const w = where.length ? `where ${where.join(' and ')}` : '';
      const source = body ? body(w) : `select * from ${table} ${w}`;
      return attempt(`with x as (${source}) select row_to_json(x) from x limit 1`, json);
    };
    const q: any = {
      select: () => q, limit: () => q,
      eq: (k: string, v: unknown) => (where.push(`${k}=${lit(v)}`), q),
      insert: (r: object) => ((body = () => `insert into ${table}(${Object.keys(r)}) values (${Object.values(r).map(lit)}) returning *`), q),
      update: (r: object) => ((body = (w) => `update ${table} set ${Object.entries(r).map(([k, v]) => `${k}=${lit(v)}`)} ${w} returning *`), q),
      single: run, maybeSingle: run,
      then: (ok: any, bad: any) => run().then(ok, bad),
    };
    return q;
  },
};

// --- A pretend Stripe holding the refunds made in "the dashboard" ---------
interface Charge { id: string; amount: number; payment_intent: string; transfer_data: object | null; refunded: boolean }
const charges = new Map<string, { charge: Charge; refunds: any[] }>();
const stripe = {
  charges: { retrieve: async (id: string) => ({ ...charges.get(id)!.charge }) },
  refunds: { list: ({ charge }: { charge: string }) => (async function* () { yield* [...charges.get(charge)!.refunds]; })() },
} as unknown as Stripe;

function charged(pi: string, amount: number, direct = false) {
  if (charges.has(`ch_${pi}`)) return;
  charges.set(`ch_${pi}`, {
    charge: { id: `ch_${pi}`, amount, payment_intent: pi, transfer_data: direct ? { destination: 'acct_1' } : null, refunded: false },
    refunds: [],
  });
}
/** Refund in the dashboard, then deliver the webhook. */
async function refund(pi: string, amount: number, extra: object = {}) {
  const c = charges.get(`ch_${pi}`)!;
  const r = { id: `re_${pi}_${c.refunds.length + 1}`, amount, currency: 'usd', status: 'succeeded', ...extra };
  c.refunds.push(r);
  c.charge.refunded = c.refunds.filter((x) => x.status === 'succeeded').reduce((n, x) => n + x.amount, 0) >= c.charge.amount;
  await refundWebhook(pi);
  return r;
}
const refundWebhook = (pi: string) => syncStripeRefunds(db, stripe, `ch_${pi}`);
const dispute = (pi: string, status: string, amount = 1000, id = `du_${pi}`) =>
  handleStripeDispute(db, stripe, { id, charge: `ch_${pi}`, amount, currency: 'usd', status, balance_transactions: [{ fee: 1500 }] } as any);

// --- Payments, made with the real database functions ----------------------
const FAN = '00000000-0000-0000-0000-0000000000fa';
let creator = '';
let n = 0;
const uuid = (k: number) => `00000000-0000-0000-0000-${String(k).padStart(12, '0')}`;
const balance = async (user = creator, currency = 'USD') =>
  Number((await sql(`select coalesce((select balance from user_wallets where user_id='${user}' and currency='${currency}'),0)`)));
/** gross | fee | creator share, all reversals included. */
const revenue = (pi: string) =>
  sql(`select coalesce(sum(gross_amount),0)||'|'||coalesce(sum(platform_fee_amount),0)||'|'||coalesce(sum(creator_payout_amount),0) from platform_revenue where stripe_payment_intent_id='${pi}' or reference_id='${pi}' or stripe_payment_intent_id like '%${pi}%'`);
const attention = (id: string) => sql(`select array_to_string(needs_attention,',') from payment_reversals where id='${id}'`);

async function tip(pi: string) {
  charged(pi, 1000);
  await sql(`insert into tips(sender_id,recipient_id,amount,payment_intent_id) values('${FAN}','${creator}',10,'${pi}')`);
  await sql(`select finalize_tip_transaction('${pi}','${creator}','${FAN}',10,8.5,1.5,'USD')`);
}
const newCreator = async () => {
  creator = uuid(1000 + ++n);
  await sql(`set session_replication_role=replica; insert into auth.users(id) values('${creator}'); insert into profiles(id,username,display_name) values('${creator}','c${n}','C')`);
};

before(async () => {
  await sql(`set session_replication_role=replica; insert into auth.users(id) values('${FAN}'); insert into profiles(id,username,display_name) values('${FAN}','fan','Fan')`);
});
beforeEach(newCreator);
let seq = 0;
const pid = () => `pi_${++seq}x`;

test('duplicate refund webhook: one debit, one fee reversal', async () => {
  const pi = pid();
  await tip(pi);
  await refund(pi, 1000);
  for (let i = 0; i < 3; i++) await refundWebhook(pi);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
  assert.equal(await sql(`select count(*) from wallet_transactions where user_id='${creator}' and transaction_type='refund'`), '1');
  assert.equal(await sql(`select count(*) from notifications where user_id='${creator}'`), '1');
});

test('12 refund webhooks at the same time: one debit', async () => {
  const pi = pid();
  await tip(pi);
  charges.get(`ch_${pi}`)!.refunds.push({ id: `re_${pi}`, amount: 1000, currency: 'usd', status: 'succeeded' });
  await Promise.all(Array.from({ length: 12 }, () => refundWebhook(pi)));
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

test('partial refunds: each takes its share, and they add up to the cent', async () => {
  const pi = pid();
  await tip(pi);
  await refund(pi, 333);
  assert.equal(await balance(), 5.67);
  await refund(pi, 333);
  assert.equal(await balance(), 2.84);
  await refund(pi, 334);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

test('a failed database call throws, and the resent webhook finishes the job once', async () => {
  const pi = pid();
  await tip(pi);
  failNextRpc = true;
  await assert.rejects(refund(pi, 1000), /not recorded/);
  assert.equal(await balance(), 8.5);
  await refundWebhook(pi);
  assert.equal(await balance(), 0);
});

test('refund that later fails at the bank: the creator gets the money back once', async () => {
  const pi = pid();
  await tip(pi);
  const r = await refund(pi, 1000);
  r.status = 'failed';
  await refundWebhook(pi);
  await refundWebhook(pi);
  r.status = 'succeeded'; // an old event arriving late must not undo the newer one
  await refundWebhook(pi);
  assert.equal(await balance(), 8.5);
  assert.equal(await revenue(pi), '1000|150|850');
});

test('refund after the creator withdrew: the wallet goes below zero, then new tips repay it', async () => {
  const pi = pid();
  await tip(pi);
  await sql(`select add_wallet_transaction('${creator}','payout',-8.5,'Payout','po_${pi}')`);
  const r = await refund(pi, 1000);
  assert.equal(await balance(), -8.5);
  assert.equal(await attention(r.id), 'wallet_below_zero');
  assert.equal(await sql(`select get_payout_eligibility('${creator}')->>'can_request_payout'`), 'false');
  assert.match(await sql(`select body from notifications where user_id='${creator}'`), /below zero/);
  await tip(pid());
  assert.equal(await balance(), 0);
});

test('refund while a payout is waiting: flagged, and the payout request is not touched', async () => {
  for (let i = 0; i < 4; i++) await tip(pid());
  await sql(`insert into payout_requests(creator_id,amount) values('${creator}',30)`);
  const pi = pid();
  await tip(pi);
  await refund(`${pi}`, 1000);
  assert.equal(await attention(`re_${pi}_1`), ''); // $34 still covers $30
  const last = [...charges.keys()].at(-2)!.slice(3);
  const r = await refund(last, 1000);
  assert.equal(await attention(r.id), 'waiting_payout_not_covered');
  assert.equal(await sql(`select status||amount from payout_requests where creator_id='${creator}'`), 'pending30.00');
  const id = await sql(`select id from payout_requests where creator_id='${creator}'`);
  assert.match(await sql(`select complete_payout_request_balance_deduction('${creator}',30,'${id}')`), /insufficient_wallet_balance/);
});

test('dispute opened then won: held, then returned once', async () => {
  const pi = pid();
  await tip(pi);
  for (const s of ['needs_response', 'needs_response', 'under_review']) await dispute(pi, s);
  assert.equal(await balance(), 0);
  for (const s of ['won', 'won', 'needs_response']) await dispute(pi, s);
  assert.equal(await balance(), 8.5);
  assert.equal(await revenue(pi), '1000|150|850');
});

test('dispute opened then lost: taken once; the $15 fee is recorded, not charged to the creator', async () => {
  const pi = pid();
  await tip(pi);
  for (const s of ['needs_response', 'lost', 'lost', 'under_review']) await dispute(pi, s);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
  assert.equal(await sql(`select state||provider_fee_minor from payment_reversals where id='du_${pi}'`), 'final1500');
  await dispute(pi, 'won'); // won on appeal
  assert.equal(await balance(), 8.5);
});

test('only the "lost" event arrives: still taken once', async () => {
  const pi = pid();
  await tip(pi);
  await dispute(pi, 'lost');
  assert.equal(await balance(), 0);
});

test('bank inquiry (warning) and prevented dispute: nothing moves', async () => {
  const pi = pid();
  await tip(pi);
  for (const s of ['warning_needs_response', 'warning_under_review', 'warning_closed', 'prevented']) await dispute(pi, s);
  assert.equal(await balance(), 8.5);
  assert.equal(await sql(`select count(*) from payment_reversals where payment_id='${pi}'`), '0');
});

test('refund and dispute on the same payment never take more than was credited', async () => {
  const pi = pid();
  await tip(pi);
  await refund(pi, 400);
  await dispute(pi, 'needs_response');
  assert.equal(await balance(), 0);
  await dispute(pi, 'won');
  assert.equal(await balance(), 5.1);
  await refund(pi, 600);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

test('refund recorded before the credit: taken back as soon as the credit lands', async () => {
  const pi = pid();
  charged(pi, 1000);
  const r = await refund(pi, 1000);
  assert.equal(await attention(r.id), 'no_wallet_credit_found');
  await tip(pi);
  await refundWebhook(pi);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

test('if taking the money back breaks, the new payment still goes through and is flagged', async () => {
  const pi = pid();
  charged(pi, 1000);
  const r = await refund(pi, 1000);
  await sql("alter function insert_platform_revenue rename to ipr_broken");
  try {
    await sql(`insert into platform_revenue(charge_type,gross_amount,platform_fee_amount,creator_payout_amount,stripe_payment_intent_id,currency) values('tip',1000,150,850,'${pi}','USD')`);
  } finally {
    await sql("alter function ipr_broken rename to insert_platform_revenue");
  }
  assert.equal(await attention(r.id), 'not_settled');
  await refundWebhook(pi);
  assert.equal(await revenue(pi), '0|0|0');
});

test('credit and refund at the same moment, 10 times: always ends at zero', async () => {
  for (let i = 0; i < 10; i++) {
    const pi = pid();
    charged(pi, 1000);
    charges.get(`ch_${pi}`)!.refunds.push({ id: `re_${pi}`, amount: 1000, currency: 'usd', status: 'succeeded' });
    await Promise.all([tip(pi), refundWebhook(pi)]);
    assert.equal(await balance(), 0);
    assert.equal(await revenue(pi), '0|0|0');
  }
});

test('100 random events in random order: ledger always matches what is still refunded', async () => {
  const pi = pid();
  await tip(pi);
  let seed = 7;
  const rand = (k: number) => (seed = (seed * 48271) % 2147483647) % k;
  const rank = { open: 1, final: 2, returned: 3 } as const;
  const seen = new Map<string, { amount: number; state: keyof typeof rank }>();
  for (let i = 0; i < 100; i++) {
    const id = `re_rand_${rand(8)}`;
    const state = (['open', 'final', 'returned'] as const)[rand(3)];
    const amount = seen.get(id)?.amount ?? 1 + rand(700);
    const { error } = await db.rpc('record_payment_reversal', { p_id: id, p_payment_id: pi,
      p_kind: rand(2) ? 'refund' : 'dispute', p_state: state, p_amount_minor: amount, p_gross_minor: 1000, p_currency: 'usd' });
    assert.equal(error, null);
    const old = seen.get(id);
    if (!old || rank[state] > rank[old.state]) seen.set(id, { amount, state });
    const active = [...seen.values()].filter((r) => r.state !== 'returned').reduce((s, r) => s + r.amount, 0);
    const share = Math.min(active, 1000) / 1000;
    assert.equal(await balance(), Number((8.5 - Math.round(850 * share + 1e-9) / 100).toFixed(2)), `step ${i}`);
  }
});

// --- Every payment type found in the audit --------------------------------
test('fan page and Tip Room tip in GBP: taken from the GBP wallet only', async () => {
  const pi = pid();
  charged(pi, 275);
  await sql(`select insert_platform_revenue('tip',275,41,15,234,'${pi}','${pi}','${creator}','GBP'); select add_wallet_transaction('${creator}','tip_received',2.34,'x','${pi}',null,'GBP','${pi}')`);
  await refund(pi, 275, { currency: 'gbp' });
  assert.equal(await balance(creator, 'GBP'), 0);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

test('Request Room', async () => {
  const pi = pid();
  charged(pi, 100);
  const session = uuid(5000 + n);
  await sql(`insert into request_room_sessions(id,creator_id) values('${session}','${creator}'); select finalize_request_room_payment('${pi}','${session}','${creator}','S','F',100,15,'USD',15)`);
  assert.equal(await balance(), 0.85);
  await refund(pi, 100);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

for (const withPi of [true, false]) {
  test(`gig paid in GBP, credited in USD (${withPi ? 'payment id' : 'only project id'} on the credit)`, async () => {
    const pi = pid();
    charged(pi, 10000);
    const project = uuid(6000 + n);
    await sql(`set session_replication_role=replica; insert into opportunity_projects(id,opportunity_id,interest_id,poster_user_id,creator_user_id,title,brief,agreed_amount,currency,status,stripe_payment_intent_id,platform_fee_percent,platform_fee_amount,creator_payout_amount) values('${project}','${project}','${project}','${FAN}','${creator}','Gig','b',100,'GBP','delivered','${pi}',15,15,85)`);
    await sql(`select finalize_gig_payment(p_project_id=>'${project}',p_creator_id=>'${creator}',p_credited_amount=>108.40,p_stripe_payment_intent_id=>${withPi ? `'${pi}'` : 'null'})`);
    await refund(pi, 5000, { currency: 'gbp' });
    assert.equal(await balance(), 54.2);
    await refund(pi, 5000, { currency: 'gbp' });
    assert.equal(await balance(), 0);
  });
}

test('gig refunded before delivery: the creator ends with nothing when it is marked delivered', async () => {
  const pi = pid();
  charged(pi, 10000);
  const project = uuid(6000 + n);
  await sql(`set session_replication_role=replica; insert into opportunity_projects(id,opportunity_id,interest_id,poster_user_id,creator_user_id,title,brief,agreed_amount,currency,status,stripe_payment_intent_id,platform_fee_percent,platform_fee_amount,creator_payout_amount) values('${project}','${project}','${project}','${FAN}','${creator}','Gig','b',100,'USD','active','${pi}',15,15,85)`);
  await refund(pi, 10000);
  await sql(`select finalize_gig_payment(p_project_id=>'${project}',p_creator_id=>'${creator}',p_credited_amount=>85)`);
  assert.equal(await balance(), 0);
});

async function sale(pi: string, direct = false) {
  const track = uuid(7000 + ++seq);
  charged(pi, 200, direct);
  await sql(`set session_replication_role=replica; insert into audio_tracks(id,title,creator_id,file_url) values('${track}','T','${creator}','x')`);
  const result = await recordContentSale(db, { transactionId: pi, buyerId: FAN, creatorId: creator, contentId: track,
    contentType: 'track', price: 2, platformFee: 0.3, creatorEarnings: 1.7, currency: 'USD', paidCreatorDirectly: direct });
  assert.equal(result.outcome, 'recorded');
  return track;
}
const saleState = (pi: string, track: string) =>
  sql(`select (select status from content_purchases where transaction_id='${pi}')||'|'||(select total_sales_count from audio_tracks where id='${track}')`);

test('track sale: full refund removes access; a partial refund only takes money', async () => {
  const pi = pid();
  const track = await sale(pi);
  await refund(pi, 100);
  assert.equal(await balance(), 0.85);
  assert.equal(await saleState(pi, track), 'completed|1');
  await refund(pi, 100);
  await refundWebhook(pi);
  assert.equal(await balance(), 0);
  assert.equal(await saleState(pi, track), 'refunded|0');
});

test('track sale: access stays while a dispute is open and goes when it is lost', async () => {
  const pi = pid();
  const track = await sale(pi);
  await dispute(pi, 'needs_response', 200);
  assert.equal(await saleState(pi, track), 'completed|1');
  await dispute(pi, 'lost', 200);
  assert.equal(await saleState(pi, track), 'refunded|0');
  assert.equal(await balance(), 0);
});

test('track refunded and bought again: an old refund event does not touch the new sale', async () => {
  const pi = pid();
  const track = await sale(pi);
  await refund(pi, 200);
  const again = pid();
  charged(again, 200);
  const result = await recordContentSale(db, { transactionId: again, buyerId: FAN, creatorId: creator, contentId: track,
    contentType: 'track', price: 2, platformFee: 0.3, creatorEarnings: 1.7, currency: 'USD', paidCreatorDirectly: false });
  assert.equal(result.outcome, 'recorded');
  await refundWebhook(pi);
  assert.equal(await balance(), 1.7);
  assert.equal(await saleState(again, track), 'completed|1');
});

test('track refunded by the OLD code: the same Stripe event again takes nothing more', async () => {
  const pi = pid();
  await sale(pi);
  await sql(`select add_wallet_transaction('${creator}','refund',-1.7,'Refund: Content purchase','ch_${pi}',null,'USD','${pi}'); select insert_platform_revenue('audio_sale',-200,-30,15,-170,'ch_${pi}','track-id','${creator}','USD')`);
  await refund(pi, 200);
  assert.equal(await balance(), 0);
  assert.equal(await sql(`select sum(gross_amount) from platform_revenue where stripe_payment_intent_id in ('${pi}','ch_${pi}','re_${pi}_1:final')`), '0');
});

test('event ticket credited to the wallet (GHS events)', async () => {
  const pi = pid();
  charged(pi, 2000);
  await sql(`select insert_platform_revenue('event_ticket',2000,300,15,1700,'${pi}','event-id','${creator}','USD'); select add_wallet_transaction('${creator}','ticket_sale',17,'x','${pi}',null,'USD','${pi}')`);
  await refund(pi, 1000); // one of two tickets
  assert.equal(await balance(), 8.5);
  await refund(pi, 1000);
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

test('paid straight to the creator by Stripe (Connect tips, tickets, bookings): wallet untouched, flagged', async () => {
  const pi = pid();
  charged(pi, 1000, true);
  await sql(`select insert_platform_revenue('tip',1000,150,15,850,'${pi}','${pi}','${creator}','USD')`);
  const r = await refund(pi, 500);
  assert.equal(await attention(r.id), 'reverse_the_stripe_transfer');
  const done = await refund(pi, 500, { transfer_reversal: 'trr_1' });
  assert.equal(await attention(done.id), '');
  assert.equal(await balance(), 0);
  assert.equal(await revenue(pi), '0|0|0');
});

test('payment with no creator (subscription, distribution, AI credits): recorded, no wallet moves', async () => {
  const pi = pid();
  charged(pi, 999);
  const r = await refund(pi, 999);
  assert.equal(await attention(r.id), 'no_wallet_credit_found');
});

test('Gift Bundle top-up refund: unspent money goes, the tip already paid stays with the creator', async () => {
  const pi = pid();
  charged(pi, 2000);
  await sql(`delete from gift_bundle_balances; select credit_gift_bundle('${FAN}',2000,'USD','${pi}')`);
  await sql(`select debit_gift_bundle('${FAN}',500,'gift-tip-${n}'); select add_wallet_transaction('${creator}','tip_received',4.25,'x','gift-tip-${n}')`);
  const part = await refund(pi, 1000);
  assert.equal(await sql('select balance from gift_bundle_balances'), '500');
  assert.equal(await attention(part.id), '');
  const rest = await refund(pi, 1000);
  await refundWebhook(pi);
  assert.equal(await sql('select balance from gift_bundle_balances'), '0');
  assert.equal(await attention(rest.id), 'gift_bundle_already_spent');
  assert.equal(await balance(), 4.25);
  rest.status = 'failed';
  await refundWebhook(pi);
  assert.equal(await sql('select balance from gift_bundle_balances'), '500');
});

test('Gift Bundle refunded before it was added to the balance: the fan cannot spend it', async () => {
  const pi = pid();
  charged(pi, 2000);
  await sql('delete from gift_bundle_balances');
  await refund(pi, 2000);
  await sql(`select credit_gift_bundle('${FAN}',2000,'USD','${pi}')`);
  assert.equal(await sql('select balance from gift_bundle_balances'), '0');
});

// --- Admin page -----------------------------------------------------------
const adminList = async (view: string) => JSON.parse(await sql(`set role service_role; select admin_payment_reversals('${view}',500,0)`));
const markHandled = (id: string) => sql(`set role service_role; update payment_reversals set handled_at=now() where id='${id}'`);

test('admin page: shows what moved, and a wallet drops off the list once it is repaid', async () => {
  const pi = pid();
  await tip(pi);
  await sql(`select add_wallet_transaction('${creator}','payout',-8.5,'Payout','po_${pi}')`);
  const r = await refund(pi, 1000);
  const row = (await adminList('attention')).rows.find((x: any) => x.id === r.id);
  assert.deepEqual([row.creator, row.charge_type, row.amount_minor, row.wallet_change, row.balance_now, row.attention],
    [`c${n}`, 'tip', 1000, -8.5, -8.5, ['wallet_below_zero']]);
  assert.ok((await adminList('all')).below_zero.some((x: any) => x.currency === 'USD' && x.owed >= 8.5));
  await tip(pid());
  assert.ok(!(await adminList('attention')).rows.some((x: any) => x.id === r.id));
  assert.ok((await adminList('all')).rows.some((x: any) => x.id === r.id));
});

test('admin page: "handled" survives repeated events, and a new problem brings it back', async () => {
  const pi = pid();
  charged(pi, 1000, true);
  const r = await refund(pi, 1000);
  const listed = async () => (await adminList('attention')).rows.some((x: any) => x.id === r.id);
  assert.equal(await listed(), true);
  await markHandled(r.id);
  await refundWebhook(pi);
  assert.equal(await listed(), false);

  const other = pid();
  await tip(other);
  await dispute(other, 'needs_response');
  assert.ok((await adminList('held')).rows.some((x: any) => x.id === `du_${other}`));
  await markHandled(`du_${other}`);
  await sql(`select add_wallet_transaction('${creator}','payout',-5,'Payout','po_${other}')`);
  await dispute(other, 'lost');
  assert.ok((await adminList('attention')).rows.some((x: any) => x.id === `du_${other}`));
});

test('only the server can record or read reversals', async () => {
  for (const role of ['anon', 'authenticated']) {
    await assert.rejects(sql(`set role ${role}; select record_payment_reversal('a','b','refund','final',1,1,'USD')`), /permission denied/);
    await assert.rejects(sql(`set role ${role}; select * from payment_reversals`), /permission denied/);
    await assert.rejects(sql(`set role ${role}; select admin_payment_reversals('all',1,0)`), /permission denied/);
  }
});
