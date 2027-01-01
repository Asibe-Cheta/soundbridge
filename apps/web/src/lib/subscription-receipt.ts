import type Stripe from 'stripe';

/**
 * Helpers for the subscription receipt email. They read the invoice shape of the
 * Stripe API version the client is pinned to ('2025-08-27.basil'), where
 * `invoice.discount`, `invoice.payment_intent` and `line.price` were removed.
 * Text only: nothing here moves money.
 */

const DAY_SECONDS = 24 * 60 * 60;

/**
 * 'Annual' or 'Monthly' from the line's service period. Basil no longer returns
 * the price on the line (only its id), so the period length is the reliable
 * signal. SoundBridge plans are monthly or annual only.
 */
export function receiptBillingCycle(
  line: Pick<Stripe.InvoiceLineItem, 'period'> | undefined
): 'Annual' | 'Monthly' {
  const start = line?.period?.start;
  const end = line?.period?.end;
  if (start == null || end == null) return 'Monthly';
  return (end - start) / DAY_SECONDS >= 300 ? 'Annual' : 'Monthly';
}

type ReceiptDiscountInput = {
  discounts?: Array<string | { coupon?: { name?: string | null } | null } | { deleted: true }> | null;
  total_discount_amounts?: Array<{ amount: number }> | null;
};

/** The discount line, for example "Launch offer - £2.00", or null when there is none. */
export function receiptDiscount(invoice: ReceiptDiscountInput): string | null {
  const amount = (invoice.total_discount_amounts ?? []).reduce((sum, d) => sum + (d.amount ?? 0), 0);
  if (amount <= 0) return null;
  let name = 'Discount';
  for (const d of invoice.discounts ?? []) {
    if (typeof d === 'object' && d !== null && 'coupon' in d && d.coupon?.name) {
      name = d.coupon.name;
      break;
    }
  }
  return `${name} - £${(amount / 100).toFixed(2)}`;
}

type ReceiptPaymentsInput = {
  id?: string | null;
  payments?: { data: Array<{ payment?: { payment_intent?: string | { id: string } | null } | null }> } | null;
};

/** The PaymentIntent id from the expanded `payments` list, falling back to the invoice id. */
export function receiptTransactionReference(invoice: ReceiptPaymentsInput): string {
  for (const p of invoice.payments?.data ?? []) {
    const pi = p.payment?.payment_intent;
    if (typeof pi === 'string' && pi) return pi;
    if (pi && typeof pi === 'object' && pi.id) return pi.id;
  }
  return invoice.id ?? '';
}
