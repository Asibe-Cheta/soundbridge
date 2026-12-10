import type { SupabaseClient } from '@supabase/supabase-js';
import { getMinimumTipAmount } from './platform-fees';

/**
 * Single source of truth for which currency a card tip is actually charged in.
 * Used by the fan page (app/[username]/home/page.tsx) to decide what to display
 * AND by the tip routes (fan-landing-tip, create-tip) to decide what to charge,
 * so the two can never diverge.
 *
 * Currencies Stripe can charge in directly. Others (e.g. NGN, KES, GHS) fall back
 * to a supported currency; local payout happens at withdrawal.
 */
export const STRIPE_SUPPORTED_CURRENCIES = new Set([
  'usd', 'gbp', 'eur', 'cad', 'aud', 'sgd', 'hkd', 'jpy', 'nzd', 'dkk', 'sek', 'nok', 'chf',
  'mxn', 'brl', 'inr', 'pln', 'zar', 'krw', 'try', 'thb', 'myr', 'php', 'idr', 'aed', 'sar', 'ils',
  'egp', 'ars', 'clp', 'cop', 'pen', 'vnd', 'cny',
]);

/** Stripe technical minimum charge per currency, in major units. */
export const STRIPE_MIN_AMOUNTS: Record<string, number> = {
  usd: 0.5, gbp: 0.3, eur: 0.5, jpy: 50, krw: 500, inr: 0.5, mxn: 10, brl: 0.5, aud: 0.5,
  cad: 0.5, chf: 0.5, dkk: 2.5, nok: 3, sek: 3, sgd: 0.5, hkd: 4, nzd: 0.5, thb: 15, myr: 2,
  php: 25, idr: 5000, vnd: 10000, aed: 2, sar: 2, ils: 2, pln: 2, zar: 5, try: 2, egp: 15,
  ars: 100, clp: 500, cop: 2000, pen: 2, cny: 3,
};

/** Fallback for the guest fan page flow (fan-landing-tip) — unchanged from prior behaviour. */
export const FAN_LANDING_TIP_FALLBACK_CURRENCY = 'gbp';
/** Fallback for the authenticated tip flow (create-tip) — unchanged from prior behaviour. */
export const APP_TIP_FALLBACK_CURRENCY = 'usd';

/** Returns the lowercase currency Stripe will charge in for a creator with this wallet currency. */
export function resolveStripeTipCurrency(walletCurrency: string | null | undefined, fallback: string): string {
  const c = String(walletCurrency ?? '').trim().toLowerCase();
  return STRIPE_SUPPORTED_CURRENCIES.has(c) ? c : fallback;
}

/** Looks up the creator's primary (highest-balance) wallet and resolves the charge currency. */
export async function resolveCreatorTipCurrency(
  supabase: SupabaseClient,
  creatorId: string,
  fallback: string,
): Promise<string> {
  const { data } = await supabase
    .from('user_wallets')
    .select('currency, balance')
    .eq('user_id', creatorId)
    .order('balance', { ascending: false })
    .limit(1);
  return resolveStripeTipCurrency((data?.[0] as { currency?: string } | undefined)?.currency, fallback);
}

/** Minimum card tip in the resolved (Stripe-supported) currency, in major units. */
export function getCardTipMinimum(currencyLower: string): number {
  const c = currencyLower.toLowerCase();
  return Math.max(STRIPE_MIN_AMOUNTS[c] ?? 0.5, getMinimumTipAmount(c));
}

export function formatTipAmount(amount: number, currencyLower: string): string {
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: currencyLower.toUpperCase() }).format(amount);
  } catch {
    return `${currencyLower.toUpperCase()} ${amount}`;
  }
}

export type TipRequestCheck = { ok: true } | { ok: false; status: 400 | 409; error: string };

/**
 * Server guard for guest fan-page tips: the currency the client displayed (and
 * sent) must equal the currency the server will charge in, and the amount must
 * meet the minimum for that resolved currency. Never charge a number typed in
 * one currency in another.
 */
export function validateFanTipCurrencyAndAmount(input: {
  clientCurrency: unknown;
  resolvedCurrency: string;
  amount: number;
}): TipRequestCheck {
  const resolved = input.resolvedCurrency.toLowerCase();
  const client = typeof input.clientCurrency === 'string' ? input.clientCurrency.trim().toLowerCase() : '';
  if (!client) {
    return {
      ok: false,
      status: 400,
      error: 'Tip currency missing. Please refresh the page and try again. You have not been charged.',
    };
  }
  if (client !== resolved) {
    const shown = /^[a-z]{3}$/.test(client) ? client.toUpperCase() : 'a different currency';
    return {
      ok: false,
      status: 409,
      error: `This tip is charged in ${resolved.toUpperCase()}, but the page showed ${shown}. Please refresh the page and try again. You have not been charged.`,
    };
  }
  const min = getCardTipMinimum(resolved);
  if (!(input.amount >= min)) {
    return { ok: false, status: 400, error: `Minimum tip is ${formatTipAmount(min, resolved)}.` };
  }
  return { ok: true };
}
