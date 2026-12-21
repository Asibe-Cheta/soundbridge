/** Runs the real purchase code against the real database functions. Started by scripts/tests/ticket-purchases.sh. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { finalizeTicketPurchase } from '@/src/lib/ticket-purchase';

const host = process.env.TICKETS_TEST_DB ?? '';
assert.match(host, /^\/(private\/)?tmp\//, 'only ever runs on the throwaway local database');
const ORG = '00000000-0000-0000-0000-00000000000a';
const FAN = '00000000-0000-0000-0000-00000000000b';
const EVENT = '00000000-0000-0000-0000-0000000000e1';

const sql = (query: string) =>
  new Promise<string>((resolve, reject) =>
    execFile('psql', ['-h', host, '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-c', query],
      (error, stdout, stderr) => (error ? reject(new Error(stderr.trim())) : resolve(stdout.trim()))));
const lit = (v: unknown) => (v === null ? 'null' : typeof v === 'number' || typeof v === 'boolean' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const service: any = {
  rpc: async (name: string, args: object) => {
    try {
      const out = await sql(`set role service_role; select ${name}(${Object.entries(args).map(([k, v]) => `${k}=>${lit(v)}`).join(',')})`);
      return { data: JSON.parse(out), error: null };
    } catch (e) {
      return { data: null, error: { message: (e as Error).message } };
    }
  },
};
const stripe: any = {};
let n = 0;
/** What create-ticket-payment-intent makes, after the card is charged. */
const paid = (amount: number, quantity: number, extra: { currency?: string; direct?: boolean; meta?: object } = {}): any => ({
  id: `pi_${++n}`, amount, status: 'succeeded', currency: extra.currency ?? 'gbp', payment_method: { type: 'card' },
  transfer_data: extra.direct === false ? null : { destination: 'acct_1' },
  metadata: { charge_type: 'event_ticket', eventId: EVENT, userId: FAN, quantity: String(quantity), ...extra.meta },
});
const ghs = (usdCents: number, quantity: number, cedis: number) =>
  paid(usdCents, quantity, { currency: 'usd', direct: false, meta: { displayCurrency: 'GHS', displayTotalAmount: String(cedis) } });
const buy = (p: any) => finalizeTicketPurchase(service, stripe, p);
const saved = (pi: string) =>
  sql(`select count(*)||'|'||sum(amount_paid)||'|'||sum(platform_fee_amount)||'|'||sum(organizer_amount)||'|'||min(currency)||'|'||count(distinct ticket_code) from purchased_event_tickets where payment_intent_id='${pi}'`);
const revenue = (pi: string) => sql(`select count(*)||'|'||sum(gross_amount)||'|'||sum(platform_fee_amount)||'|'||sum(creator_payout_amount)||'|'||min(currency) from platform_revenue where stripe_payment_intent_id='${pi}'`);
const wallet = () => sql(`select coalesce(sum(balance),0) from user_wallets where user_id='${ORG}'`).then(Number);
const attendees = () => sql(`select coalesce(current_attendees,0) from events where id='${EVENT}'`).then(Number);

test('one £10 ticket: as before', async () => {
  const p = paid(1000, 1);
  const r = await buy(p);
  assert.deepEqual([r.created, r.tickets.length], [true, 1]);
  assert.equal(await saved(p.id), '1|10.00|1.50|8.50|GBP|1');
  assert.equal(await revenue(p.id), '1|1000|150|850|GBP');
  assert.equal(await wallet(), 0);
});

test('two, three and ten tickets: each gets its own code, and they add up to what was paid', async () => {
  for (const [amount, q] of [[2000, 2], [4500, 3], [100000, 10]]) {
    const p = paid(amount, q);
    const before = await attendees();
    const r = await buy(p);
    assert.equal(r.tickets.length, q);
    const fee = Math.round(amount * 0.15) / 100;
    assert.equal(await saved(p.id), `${q}|${(amount / 100).toFixed(2)}|${fee.toFixed(2)}|${(amount / 100 - fee).toFixed(2)}|GBP|${q}`);
    assert.equal(await revenue(p.id), `1|${amount}|${Math.round(amount * 0.15)}|${amount - Math.round(amount * 0.15)}|GBP`);
    assert.equal(await attendees(), before + q);
  }
});

test('awkward prices never break the saving: 2 x £1.10, 3 x £3.33, 7 x £0.99', async () => {
  for (const [each, q] of [[110, 2], [333, 3], [99, 7]]) {
    const p = paid(each * q, q);
    assert.equal((await buy(p)).tickets.length, q);
    assert.equal(await sql(`select sum(amount_paid-platform_fee_amount-organizer_amount) from purchased_event_tickets where payment_intent_id='${p.id}'`), '0.00');
  }
});

test('GHS: ticket shows cedis, organiser gets 85% of the dollars charged, once', async () => {
  const before = await wallet();
  const p = ghs(1290, 1, 150);
  await buy(p);
  await buy(p);
  assert.equal(await saved(p.id), '1|150.00|22.50|127.50|GHS|1');
  assert.equal(await revenue(p.id), '1|1290|194|1096|USD');
  assert.equal(Math.round((await wallet() - before) * 100), 1096);
});

test('three GHS tickets in one payment', async () => {
  const p = ghs(3870, 3, 450);
  assert.equal((await buy(p)).tickets.length, 3);
  assert.equal(await saved(p.id), '3|450.00|67.50|382.50|GHS|3');
});

test('NGN tickets', async () => {
  const p = paid(400000, 2, { currency: 'ngn' });
  await buy(p);
  assert.equal(await saved(p.id), '2|4000.00|600.00|3400.00|NGN|2');
});

test('phone and webhook at the same moment, 12 times: saved once, only one is told "created"', async () => {
  const p = ghs(1000, 2, 120);
  const [before, crowd] = [await wallet(), await attendees()];
  const results = await Promise.all(Array.from({ length: 12 }, () => buy(p)));
  assert.equal(results.filter((r) => r.created).length, 1);
  assert.equal(new Set(results.map((r) => r.tickets.map((t) => t.ticket_code).join())).size, 1);
  assert.equal((await saved(p.id)).split('|')[0], '2');
  assert.equal(Math.round((await wallet() - before) * 100), 850);
  assert.equal(await attendees(), crowd + 2);
});

test('a failure part way saves nothing, throws, and the next attempt completes it', async () => {
  const p = ghs(1000, 2, 120);
  const before = await wallet();
  await sql('alter function create_user_wallet rename to cuw_x; alter function insert_platform_revenue rename to ipr_x');
  try {
    await assert.rejects(buy(p), /PAID TICKET NOT SAVED/);
  } finally {
    await sql('alter function cuw_x rename to create_user_wallet; alter function ipr_x rename to insert_platform_revenue');
  }
  assert.equal(await sql(`select count(*) from purchased_event_tickets where payment_intent_id='${p.id}'`), '0');
  assert.equal(await wallet(), before);
  assert.equal((await buy(p)).tickets.length, 2);
});

test('ticket type: sold and discount counts go up, even past the limit, because the buyer has paid', async () => {
  const tier = '00000000-0000-0000-0000-0000000000c1';
  await sql(`insert into event_ticket_tiers(id,event_id,name,price_gbp,quantity_available,quantity_sold,discount_percent,discount_quantity_limit) values('${tier}','${EVENT}','VIP',10,3,2,10,5)`);
  const p = paid(1800, 2, { meta: { tierId: tier, usedDiscount: 'true' } });
  assert.equal((await buy(p)).tickets.length, 2);
  assert.equal(await sql(`select quantity_sold||'|'||discount_quantity_used from event_ticket_tiers where id='${tier}'`), '4|2');
});

test('unpaid, bundle and other payments are refused', async () => {
  for (const bad of [{ ...paid(1000, 1), status: 'processing' }, paid(1000, 1, { meta: { is_bundle: 'true' } }), paid(1000, 1, { meta: { charge_type: 'tip' } })]) {
    await assert.rejects(buy(bad), /not a paid ticket purchase/);
    assert.equal(await sql(`select count(*) from purchased_event_tickets where payment_intent_id='${bad.id}'`), '0');
  }
  for (const quantity of ['0', '-1', 'abc', '1.5']) await assert.rejects(buy(paid(1000, 1, { meta: { quantity } })), /NOT SAVED/);
});

test('refund of two GHS tickets: the organiser gives back their share once', async () => {
  const before = await wallet();
  const p = ghs(1000, 2, 120);
  await buy(p);
  const refund = `set role service_role; select record_payment_reversal('re_t','${p.id}','refund','final',1000,1000,'USD')`;
  await sql(refund);
  await sql(refund);
  assert.equal(await wallet(), before);
});
