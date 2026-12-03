/**
 * Countries a UK-registered Stripe platform account can actually transfer
 * funds to today, per Stripe's cross-border payouts docs (verified live
 * 2026-12-02, docs.stripe.com/connect/cross-border-payouts): "Platforms
 * based in the US, UK, EEA, Canada, or Switzerland can transfer funds to
 * connected accounts in any of those regions." Outside this set, Stripe
 * states self-serve cross-border payouts are not supported at all --
 * attempting a transfer errors, regardless of whether a Connect account
 * could be created there.
 *
 * This replaces the old allowlist in create-account/route.ts, which
 * included several Asia-Pacific countries (JP, SG, HK, MY, TH, NZ, AU)
 * that can create an Express account but can never actually be paid out
 * to from this platform -- confirmed unreachable, not just untested.
 */
export const TRANSFERABLE_CONNECT_COUNTRIES = [
  // US, UK, Canada, Switzerland
  'US', 'GB', 'CA', 'CH',
  // EEA: EU member states
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR',
  'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK',
  'SI', 'ES', 'SE',
  // EEA: non-EU members
  'IS', 'LI', 'NO',
] as const;

export type TransferableConnectCountry = (typeof TRANSFERABLE_CONNECT_COUNTRIES)[number];

const TRANSFERABLE_CONNECT_COUNTRY_SET: ReadonlySet<string> = new Set(TRANSFERABLE_CONNECT_COUNTRIES);

export function isTransferableConnectCountry(countryCode: string | null | undefined): boolean {
  if (!countryCode) return false;
  return TRANSFERABLE_CONNECT_COUNTRY_SET.has(countryCode.toUpperCase());
}

/**
 * Currency Stripe assigns a new Express account by default for that
 * country. Covers every country in TRANSFERABLE_CONNECT_COUNTRIES.
 */
export const CURRENCY_BY_COUNTRY: Record<string, string> = {
  US: 'USD',
  GB: 'GBP',
  CA: 'CAD',
  CH: 'CHF',
  LI: 'CHF',
  IS: 'ISK',
  NO: 'NOK',
  SE: 'SEK',
  DK: 'DKK',
  PL: 'PLN',
  CZ: 'CZK',
  HU: 'HUF',
  RO: 'RON',
  BG: 'BGN',
  // Eurozone (includes Croatia, which adopted EUR in 2023)
  AT: 'EUR', BE: 'EUR', HR: 'EUR', CY: 'EUR', EE: 'EUR', FI: 'EUR',
  FR: 'EUR', DE: 'EUR', GR: 'EUR', IE: 'EUR', IT: 'EUR', LV: 'EUR',
  LT: 'EUR', LU: 'EUR', MT: 'EUR', NL: 'EUR', PT: 'EUR', SK: 'EUR',
  SI: 'EUR', ES: 'EUR',
};

export function getCurrencyForCountry(countryCode: string): string {
  return CURRENCY_BY_COUNTRY[countryCode.toUpperCase()] || 'USD';
}

/**
 * Reverse of CURRENCY_BY_COUNTRY, built automatically so it can't drift out
 * of sync, and keeping only currencies that map back to exactly ONE country.
 * EUR (19 countries) and CHF (CH + LI) are deliberately excluded here --
 * guessing a specific country from either would be a coin flip, so those
 * cases fall through to profiles.country_code instead of a wrong guess.
 */
const CURRENCY_TO_UNAMBIGUOUS_COUNTRY: Record<string, string> = (() => {
  const counts: Record<string, number> = {};
  for (const currency of Object.values(CURRENCY_BY_COUNTRY)) {
    counts[currency] = (counts[currency] || 0) + 1;
  }
  const map: Record<string, string> = {};
  for (const [country, currency] of Object.entries(CURRENCY_BY_COUNTRY)) {
    if (counts[currency] === 1) {
      map[currency] = country;
    }
  }
  return map;
})();

/**
 * The country a creator's own bank account implies, derived from
 * creator_bank_accounts.currency (there is no dedicated country column on
 * that table). Only returns a country when the currency maps to exactly one
 * transferable country -- never a guess among several.
 */
export function deriveCountryFromBankCurrency(currency: string | null | undefined): string | null {
  if (!currency) return null;
  return CURRENCY_TO_UNAMBIGUOUS_COUNTRY[currency.toUpperCase()] || null;
}

export type StripeConnectCountryResolution =
  | { ok: true; country: TransferableConnectCountry; derivedFromBank: boolean }
  | {
      ok: false;
      status: 400;
      code: 'COUNTRY_NOT_SET' | 'COUNTRY_NOT_SUPPORTED';
      error: string;
      details?: string;
    };

/**
 * Decides which country to create/verify a creator's Stripe Connect account
 * in. Pure (no DB/Stripe calls) so the full decision matrix is unit
 * testable -- the caller fetches profileCountryRaw (profiles.country_code,
 * uppercased) and bankCurrency (creator_bank_accounts.currency for this
 * user, if any row exists) and passes them in.
 *
 * Priority: the bank account's own currency (when unambiguous) wins over
 * profiles.country_code -- a creator can add a GBP (Monzo) bank account
 * while their profile's country is stale/unset/wrong from signup, and the
 * bank's own currency is the more reliable signal for what Stripe account
 * to actually create. profiles.country_code is used only as a fallback,
 * for when the bank currency can't disambiguate (EUR, CHF) or there's no
 * bank account on file yet.
 */
export function resolveStripeConnectCountry(params: {
  profileCountryRaw: string | null;
  bankCurrency: string | null | undefined;
}): StripeConnectCountryResolution {
  const bankDerivedCountry = deriveCountryFromBankCurrency(params.bankCurrency);

  if (bankDerivedCountry) {
    // Guaranteed transferable already -- CURRENCY_TO_UNAMBIGUOUS_COUNTRY is
    // built only from CURRENCY_BY_COUNTRY, which only lists allowlisted countries.
    return { ok: true, country: bankDerivedCountry as TransferableConnectCountry, derivedFromBank: true };
  }

  if (params.profileCountryRaw && isTransferableConnectCountry(params.profileCountryRaw)) {
    return { ok: true, country: params.profileCountryRaw as TransferableConnectCountry, derivedFromBank: false };
  }

  if (!params.profileCountryRaw) {
    return {
      ok: false,
      status: 400,
      code: 'COUNTRY_NOT_SET',
      error: 'Your profile has no country set. Please set your country in your profile before connecting a payout account.',
    };
  }

  return {
    ok: false,
    status: 400,
    code: 'COUNTRY_NOT_SUPPORTED',
    error: `Payouts to ${params.profileCountryRaw} are not available yet.`,
    details: 'SoundBridge can currently only pay creators in the US, UK, EEA, Canada, or Switzerland via Stripe. We will let you know when your country is supported.',
  };
}
