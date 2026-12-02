import { currencyService } from '@/src/lib/currency-service';

export type ResolvedStripeTransferAmount = {
  /** Amount sent to Stripe (connected account's local/destination currency). */
  transferAmount: number;
  sourceAmount: number;
  sourceCurrency: string;
  destinationCurrency: string;
  exchangeRate: number | null;
  converted: boolean;
};

function roundTransferAmount(amount: number): number {
  return Math.round(amount * 100) / 100;
}

/**
 * Resolve wallet/payout_request amount (e.g. USD) into the connected
 * account's local currency (creator_bank_accounts.currency for a Stripe-rail
 * row). Mirrors resolveFincraPayoutAmount's shape/behavior.
 */
export async function resolveStripeTransferAmount(
  amount: number,
  sourceCurrency: string | null | undefined,
  destinationCurrency: string,
): Promise<ResolvedStripeTransferAmount> {
  const source = String(sourceCurrency || 'USD').toUpperCase();
  const dest = destinationCurrency.toUpperCase();

  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Payout amount must be a positive number');
  }

  if (source === dest) {
    const transferAmount = roundTransferAmount(amount);
    return {
      transferAmount,
      sourceAmount: amount,
      sourceCurrency: source,
      destinationCurrency: dest,
      exchangeRate: 1,
      converted: false,
    };
  }

  const converted = await currencyService.convertCurrency(amount, source, dest);
  const transferAmount = roundTransferAmount(converted);
  const exchangeRate = amount > 0 ? transferAmount / amount : null;

  return {
    transferAmount,
    sourceAmount: amount,
    sourceCurrency: source,
    destinationCurrency: dest,
    exchangeRate,
    converted: true,
  };
}
