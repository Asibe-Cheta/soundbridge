/**
 * Income Statement and Balance Sheet for the admin platform revenue page.
 * Pure functions only (no database, no Stripe), so they can be unit-tested.
 *
 * Every amount here is an integer in minor units (pence/cents), kept per
 * currency. Currencies are never converted or added together: a GBP line and
 * a USD line are shown side by side.
 */

/**
 * When processing fee tracking started. Rows created before this have no fee
 * recorded (no backfill), so a period that starts earlier shows a note.
 * Set to the day the financial statements change went live.
 */
export const PROCESSING_FEE_TRACKING_START = '2026-12-29T00:00:00.000Z';

export const EXPENSE_CATEGORIES = ['hosting', 'tools', 'marketing', 'legal', 'other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  hosting: 'Hosting',
  tools: 'Tools and software',
  marketing: 'Marketing',
  legal: 'Legal',
  other: 'Other',
};

export const EXPENSE_CURRENCIES = ['GBP', 'USD', 'EUR', 'NGN'] as const;

/** currency code -> amount in minor units */
export type MoneyByCurrency = Record<string, number>;

export type MarketplaceRevenueRow = {
  gross_amount: number;
  platform_fee_amount: number;
  creator_payout_amount: number;
  processing_fee_amount: number | null;
  currency: string;
};

export type SubscriptionRevenueRow = {
  gross_amount: number;
  processing_fee_amount: number | null;
  currency: string;
};

export type OperatingExpenseRow = {
  category: string;
  amount: number;
  currency: string;
};

export type IncomeStatement = {
  currencies: string[];
  gross_transaction_volume: MoneyByCurrency;
  marketplace_fees: MoneyByCurrency;
  subscription_revenue: MoneyByCurrency;
  soundbridge_revenue: MoneyByCurrency;
  amounts_owed_to_creators: MoneyByCurrency;
  payment_processing_costs: MoneyByCurrency;
  gross_profit: MoneyByCurrency;
  operating_expenses: MoneyByCurrency;
  operating_expenses_by_category: Array<{ category: string; label: string; amounts: MoneyByCurrency }>;
  net_income: MoneyByCurrency;
  processing_fees: {
    tracking_start: string;
    /** The period starts before fees were tracked, so earlier payments show no fee. */
    period_includes_untracked_dates: boolean;
    /** Payments in the period with no fee recorded yet (before tracking, mobile store, or not looked up yet). */
    payments_without_fee: number;
  };
};

function cur(code: string | null | undefined): string {
  return String(code || 'USD').toUpperCase();
}

function add(target: MoneyByCurrency, currency: string, minor: number) {
  target[currency] = (target[currency] ?? 0) + Math.round(Number(minor) || 0);
}

function subtract(a: MoneyByCurrency, b: MoneyByCurrency, currencies: string[]): MoneyByCurrency {
  const out: MoneyByCurrency = {};
  for (const c of currencies) out[c] = (a[c] ?? 0) - (b[c] ?? 0);
  return out;
}

function withZeros(m: MoneyByCurrency, currencies: string[]): MoneyByCurrency {
  const out: MoneyByCurrency = {};
  for (const c of currencies) out[c] = m[c] ?? 0;
  return out;
}

/** Currencies in a fixed, readable order: GBP, USD, EUR first, then the rest alphabetically. */
export function orderCurrencies(codes: Iterable<string>): string[] {
  const preferred = ['GBP', 'USD', 'EUR'];
  const set = new Set(Array.from(codes, (c) => c.toUpperCase()));
  return [
    ...preferred.filter((c) => set.has(c)),
    ...Array.from(set).filter((c) => !preferred.includes(c)).sort(),
  ];
}

export function buildIncomeStatement(input: {
  marketplace: MarketplaceRevenueRow[];
  subscriptions: SubscriptionRevenueRow[];
  expenses: OperatingExpenseRow[];
  periodFrom: Date;
  trackingStart?: string;
}): IncomeStatement {
  const trackingStart = input.trackingStart ?? PROCESSING_FEE_TRACKING_START;
  const gross: MoneyByCurrency = {};
  const fees: MoneyByCurrency = {};
  const creators: MoneyByCurrency = {};
  const processing: MoneyByCurrency = {};
  const subs: MoneyByCurrency = {};
  const expenses: MoneyByCurrency = {};
  const byCategory = new Map<string, MoneyByCurrency>();
  let paymentsWithoutFee = 0;
  const seen = new Set<string>();

  for (const r of input.marketplace) {
    const c = cur(r.currency);
    seen.add(c);
    add(gross, c, r.gross_amount);
    add(fees, c, r.platform_fee_amount);
    add(creators, c, r.creator_payout_amount);
    if (r.processing_fee_amount == null) paymentsWithoutFee += 1;
    else add(processing, c, r.processing_fee_amount);
  }
  for (const r of input.subscriptions) {
    const c = cur(r.currency);
    seen.add(c);
    add(subs, c, r.gross_amount);
    if (r.processing_fee_amount == null) paymentsWithoutFee += 1;
    else add(processing, c, r.processing_fee_amount);
  }
  for (const r of input.expenses) {
    const c = cur(r.currency);
    seen.add(c);
    add(expenses, c, r.amount);
    const bucket = byCategory.get(r.category) ?? {};
    add(bucket, c, r.amount);
    byCategory.set(r.category, bucket);
  }

  const currencies = orderCurrencies(seen.size ? seen : ['GBP']);
  const revenue: MoneyByCurrency = {};
  for (const c of currencies) revenue[c] = (fees[c] ?? 0) + (subs[c] ?? 0);
  const grossProfit = subtract(revenue, processing, currencies);
  const net = subtract(grossProfit, expenses, currencies);

  const categoryOrder = [...EXPENSE_CATEGORIES, ...Array.from(byCategory.keys()).filter((k) => !(EXPENSE_CATEGORIES as readonly string[]).includes(k))];

  return {
    currencies,
    gross_transaction_volume: withZeros(gross, currencies),
    marketplace_fees: withZeros(fees, currencies),
    subscription_revenue: withZeros(subs, currencies),
    soundbridge_revenue: revenue,
    amounts_owed_to_creators: withZeros(creators, currencies),
    payment_processing_costs: withZeros(processing, currencies),
    gross_profit: grossProfit,
    operating_expenses: withZeros(expenses, currencies),
    operating_expenses_by_category: categoryOrder
      .filter((k) => byCategory.has(k))
      .map((k) => ({
        category: k,
        label: EXPENSE_CATEGORY_LABELS[k as ExpenseCategory] ?? k,
        amounts: withZeros(byCategory.get(k)!, currencies),
      })),
    net_income: net,
    processing_fees: {
      tracking_start: trackingStart,
      period_includes_untracked_dates: input.periodFrom.getTime() < new Date(trackingStart).getTime(),
      payments_without_fee: paymentsWithoutFee,
    },
  };
}

/** "Net Income" when every currency is zero or positive, "Net Loss" when every one is negative. */
export function netIncomeLabel(net: MoneyByCurrency): 'Net Income' | 'Net Loss' | 'Net Income or Net Loss' {
  const values = Object.values(net);
  if (values.length && values.every((v) => v < 0)) return 'Net Loss';
  if (values.some((v) => v < 0)) return 'Net Income or Net Loss';
  return 'Net Income';
}

export type BalanceSheet = {
  as_of: string;
  cash: {
    stripe: MoneyByCurrency | null;
    stripe_error: string | null;
    fincra: { amount: number; currency: string; updated_at: string | null } | null;
    total: MoneyByCurrency;
  };
  owed_to_creators: {
    /** What creators can withdraw right now: their wallet balances. The main figure. */
    wallet_balances: MoneyByCurrency;
    /** Balances of SoundBridge's own team and test accounts, left out of the figure above. */
    internal_accounts_excluded: MoneyByCurrency;
    /** The simple formula, shown for comparison: all creator shares ever recorded minus payouts completed. */
    comparison: {
      all_time_creator_share: MoneyByCurrency;
      paid_out: MoneyByCurrency;
      difference: MoneyByCurrency;
    };
  };
};

/** Major units (as stored in numeric wallet and payout columns) to minor units. */
export function majorToMinor(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function buildBalanceSheet(input: {
  asOf: Date;
  stripeBalance: { available: Array<{ amount: number; currency: string }>; pending: Array<{ amount: number; currency: string }> } | null;
  stripeError?: string | null;
  fincra: { amount: unknown; currency: string | null; updated_at: string | null } | null;
  wallets: Array<{ balance: unknown; currency: string | null; internal: boolean }>;
  creatorShares: Array<{ creator_payout_amount: number; currency: string | null }>;
  completedPayouts: Array<{ amount: unknown; currency: string | null }>;
}): BalanceSheet {
  let stripe: MoneyByCurrency | null = null;
  const total: MoneyByCurrency = {};
  if (input.stripeBalance) {
    stripe = {};
    for (const b of [...input.stripeBalance.available, ...input.stripeBalance.pending]) {
      add(stripe, cur(b.currency), b.amount);
      add(total, cur(b.currency), b.amount);
    }
  }

  let fincra: BalanceSheet['cash']['fincra'] = null;
  if (input.fincra) {
    const minor = majorToMinor(input.fincra.amount);
    const c = cur(input.fincra.currency || 'NGN');
    fincra = { amount: minor, currency: c, updated_at: input.fincra.updated_at };
    add(total, c, minor);
  }

  const wallets: MoneyByCurrency = {};
  const internal: MoneyByCurrency = {};
  for (const w of input.wallets) add(w.internal ? internal : wallets, cur(w.currency), majorToMinor(w.balance));

  const shares: MoneyByCurrency = {};
  for (const r of input.creatorShares) add(shares, cur(r.currency), r.creator_payout_amount);
  const paid: MoneyByCurrency = {};
  for (const p of input.completedPayouts) add(paid, cur(p.currency), majorToMinor(p.amount));
  const comparisonCurrencies = orderCurrencies([...Object.keys(shares), ...Object.keys(paid)]);

  return {
    as_of: input.asOf.toISOString(),
    cash: { stripe, stripe_error: input.stripeError ?? null, fincra, total },
    owed_to_creators: {
      wallet_balances: wallets,
      internal_accounts_excluded: internal,
      comparison: {
        all_time_creator_share: withZeros(shares, comparisonCurrencies),
        paid_out: withZeros(paid, comparisonCurrencies),
        difference: subtract(shares, paid, comparisonCurrencies),
      },
    },
  };
}

export type ExpenseInput = {
  category: ExpenseCategory;
  description: string;
  amount: number;
  currency: string;
  incurred_on: string;
};

/**
 * Validate an operating expense from the admin form. The amount is typed in
 * major units ("16.00") and stored in minor units (1600).
 */
export function parseExpenseInput(body: unknown): { ok: true; value: ExpenseInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const category = String(b.category ?? '');
  if (!(EXPENSE_CATEGORIES as readonly string[]).includes(category)) {
    return { ok: false, error: 'Choose a category.' };
  }
  const description = String(b.description ?? '').trim();
  if (!description) return { ok: false, error: 'Add a short description.' };
  if (description.length > 500) return { ok: false, error: 'The description must be 500 characters or fewer.' };

  const amountText = String(b.amount ?? '').trim().replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(amountText)) {
    return { ok: false, error: 'Enter the amount as a number, for example 16.00.' };
  }
  const [whole, frac = ''] = amountText.split('.');
  const amount = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 2_000_000_000) {
    return { ok: false, error: 'Enter an amount greater than 0.' };
  }

  const currency = String(b.currency ?? '').toUpperCase();
  if (!(EXPENSE_CURRENCIES as readonly string[]).includes(currency)) {
    return { ok: false, error: 'Choose a currency.' };
  }

  const incurredOn = String(b.incurred_on ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(incurredOn) || Number.isNaN(new Date(`${incurredOn}T00:00:00Z`).getTime())) {
    return { ok: false, error: 'Choose the date the cost was incurred.' };
  }
  if (new Date(`${incurredOn}T00:00:00Z`).toISOString().slice(0, 10) !== incurredOn) {
    return { ok: false, error: 'Choose the date the cost was incurred.' };
  }

  return { ok: true, value: { category: category as ExpenseCategory, description, amount, currency, incurred_on: incurredOn } };
}

/** Format minor units for display, for example 123456 GBP -> "£1,234.56". */
export function formatMinor(minor: number, currency: string): string {
  const symbols: Record<string, string> = { GBP: '£', USD: '$', EUR: '€', NGN: '₦' };
  const c = currency.toUpperCase();
  const abs = Math.abs(minor) / 100;
  const body = abs.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sign = minor < 0 ? '-' : '';
  return symbols[c] ? `${sign}${symbols[c]}${body}` : `${sign}${body} ${c}`;
}
