import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRefund, refundEventTickets } from '@/src/lib/event-ticket-refunds';

type Ticket = { payment_intent_id: string; ticket_code: string; user_id: string; event_id: string; status: string; amount_paid: number; currency: string };

function setup(payments: Record<string, { amount: number; currency: string; direct?: boolean; status?: string; alreadyRefunded?: number; fails?: number; tickets: Partial<Ticket>[] }>) {
  const tickets: Ticket[] = Object.entries(payments).flatMap(([pi, p]) =>
    p.tickets.map((t, i) => ({ payment_intent_id: pi, ticket_code: `${pi}-${i}`, user_id: `buyer-${pi}`, event_id: 'ev', status: 'active', amount_paid: 1, currency: 'GBP', ...t })));
  const refunded = new Map(Object.entries(payments).map(([pi, p]) => [pi, p.alreadyRefunded ?? 0]));
  const calls: any[] = [];
  const flags = { updateFails: false };
  const stripe: any = {
    paymentIntents: { retrieve: async (pi: string) => {
      const p = payments[pi];
      const done = refunded.get(pi)!;
      return { id: pi, status: p.status ?? 'succeeded', currency: p.currency, latest_charge: p.status ? null : {
        amount: p.amount, amount_refunded: done, refunded: done === p.amount, currency: p.currency, transfer_data: p.direct ? { destination: 'acct' } : null } };
    } },
    refunds: { create: async (args: any) => {
      const p = payments[args.payment_intent];
      if (p.fails) { p.fails -= 1; throw new Error('Stripe is down'); }
      const left = p.amount - refunded.get(args.payment_intent)!;
      const amount = args.amount ?? left;
      assert.ok(left > 0 && amount <= left, 'Stripe refuses to refund more than was paid');
      refunded.set(args.payment_intent, p.amount - left + amount);
      calls.push(args);
      return { id: 're', status: 'succeeded', amount, currency: p.currency };
    } },
  };
  const service: any = { from: () => {
    const filters: ((t: Ticket) => boolean)[] = [];
    let patch: Partial<Ticket> | null = null;
    const q: any = {
      select: () => q,
      update: (v: Partial<Ticket>) => { assert.deepEqual(Object.keys(v), ['status'], 'the live table has no refund columns'); patch = v; return q; },
      eq: (k: keyof Ticket, v: unknown) => (filters.push((t) => t[k] === v), q),
      in: (k: keyof Ticket, v: unknown[]) => (filters.push((t) => v.includes(t[k])), q),
      then: (ok: any) => {
        if (patch && flags.updateFails) return ok({ error: { message: 'database down' } });
        const rows = tickets.filter((t) => filters.every((f) => f(t)));
        if (patch) rows.forEach((t) => Object.assign(t, patch));
        return ok({ data: rows.map((t) => ({ ...t })), error: null });
      },
    };
    return q;
  } };
  return { run: () => refundEventTickets(service, stripe, 'ev'), tickets, refunded, calls, flags };
}

test('every price is refunded in full: £1, £99.99, £100, £150, £1,250', async () => {
  for (const amount of [100, 9999, 10000, 15000, 125000]) {
    const s = setup({ pi: { amount, currency: 'gbp', tickets: [{ amount_paid: amount / 100 }] } });
    const [r] = await s.run();
    assert.deepEqual([r.ok, r.amountMinor, s.refunded.get('pi'), s.tickets[0].status], [true, amount, amount, 'refunded']);
  }
});

test('GHS ticket charged in USD: the USD charged is refunded, not the GHS number', async () => {
  const s = setup({ pi: { amount: 1290, currency: 'usd', tickets: [{ amount_paid: 150, currency: 'GHS' }] } });
  const [r] = await s.run();
  assert.equal(s.refunded.get('pi'), 1290);
  assert.equal(formatRefund(r.amountMinor, r.currency), '$12.90');
});

test('NGN ticket of 20,000', async () => {
  const s = setup({ pi: { amount: 2000000, currency: 'ngn', tickets: [{ amount_paid: 20000, currency: 'NGN' }] } });
  const [r] = await s.run();
  assert.equal(formatRefund(r.amountMinor, r.currency), '₦20,000.00');
});

test('three tickets on one payment: one refund for all of it', async () => {
  const s = setup({ pi: { amount: 45000, currency: 'gbp', tickets: [{ amount_paid: 150 }, { amount_paid: 150, status: 'used' }, { amount_paid: 150 }] } });
  const results = await s.run();
  assert.equal(results.length, 1);
  assert.equal(results[0].ticketCodes.length, 3);
  assert.equal(s.calls.length, 1);
  assert.ok(s.tickets.every((t) => t.status === 'refunded'));
});

test('paid straight to the organiser: their share comes back from them; otherwise it must not be asked for', async () => {
  const s = setup({ a: { amount: 10000, currency: 'gbp', direct: true, tickets: [{}] }, b: { amount: 1290, currency: 'usd', tickets: [{}] } });
  await s.run();
  assert.deepEqual([s.calls[0].reverse_transfer, s.calls[0].refund_application_fee], [true, true]);
  assert.deepEqual([s.calls[1].reverse_transfer, s.calls[1].refund_application_fee], [undefined, undefined]);
});

test('one refund fails: the others go through, and running again retries only that one', async () => {
  const s = setup({ a: { amount: 1000, currency: 'gbp', fails: 1, tickets: [{}] }, b: { amount: 2000, currency: 'gbp', tickets: [{}] } });
  const first = await s.run();
  assert.deepEqual(first.map((r) => r.ok), [false, true]);
  assert.equal(s.tickets[0].status, 'active');
  const second = await s.run();
  assert.deepEqual(second.map((r) => [r.paymentId, r.ok]), [['a', true]]);
  assert.deepEqual([...s.refunded.values()], [1000, 2000]);
  assert.equal((await s.run()).length, 0);
});

test('refunded but the ticket was not saved: the next run fixes the ticket without refunding again', async () => {
  const s = setup({ pi: { amount: 15000, currency: 'gbp', tickets: [{}] } });
  s.flags.updateFails = true;
  assert.equal((await s.run())[0].ok, false);
  s.flags.updateFails = false;
  assert.equal((await s.run())[0].ok, true);
  assert.equal(s.calls.length, 1);
  assert.equal(s.tickets[0].status, 'refunded');
});

test('already part refunded: only the rest is refunded', async () => {
  const s = setup({ pi: { amount: 15000, currency: 'gbp', alreadyRefunded: 5000, tickets: [{}] } });
  const [r] = await s.run();
  assert.deepEqual([r.amountMinor, s.refunded.get('pi')], [15000, 15000]);
});

test('payment never completed: ticket cancelled, nothing refunded', async () => {
  const s = setup({ pi: { amount: 15000, currency: 'gbp', status: 'canceled', tickets: [{}] } });
  await s.run();
  assert.equal(s.calls.length, 0);
  assert.equal(s.tickets[0].status, 'cancelled');
});
