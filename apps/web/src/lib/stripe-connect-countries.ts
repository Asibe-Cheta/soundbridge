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
