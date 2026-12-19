import { arePayoutsPaused, isRailPaused } from '@/src/lib/payouts/payouts-paused';

/**
 * Read-only view of the payout kill switches, for telling users whether they can withdraw.
 * Paused when the main switch is on, or when every rail is paused individually.
 * Display only: the payout routes still enforce the switches themselves.
 */
export function areWithdrawalsPaused(): boolean {
  return arePayoutsPaused() || (isRailPaused('fincra') && isRailPaused('stripe'));
}
