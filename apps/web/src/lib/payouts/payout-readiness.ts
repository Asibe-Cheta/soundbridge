export type PayoutRail = 'Fincra' | 'Stripe Connect';

export type ChosenBankForReadiness = {
  is_verified?: boolean | null;
  stripe_account_id?: string | null;
  stripe_requirements_due?: string[] | null;
} | null;

/**
 * Pure so it's testable without a DB round-trip. Returns null when ready
 * (Approve & Send should be enabled), or a human-readable reason to show
 * in the admin payouts list and disable the button, when not.
 */
export function computePayoutNotReadyReason(
  payoutRail: PayoutRail,
  chosenBank: ChosenBankForReadiness,
): string | null {
  if (!chosenBank) {
    return 'No bank account on file';
  }

  if (payoutRail === 'Stripe Connect') {
    if (!chosenBank.stripe_account_id) {
      return 'Stripe Connect account not created';
    }
    if (!chosenBank.is_verified) {
      const due = chosenBank.stripe_requirements_due ?? [];
      return due.length > 0
        ? `Stripe verification incomplete: ${due.join(', ')}`
        : 'Stripe verification incomplete';
    }
    return null;
  }

  // Fincra
  if (!chosenBank.is_verified) {
    return 'Bank account not verified';
  }
  return null;
}
