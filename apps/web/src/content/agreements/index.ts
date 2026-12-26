import type { PartnerAgreement } from './types';
import { MUJE_V1 } from './muje-v1';

export type { PartnerAgreement } from './types';

/**
 * Agreements that can be sent from the admin partner signing page.
 * Plain imports (not files read at runtime) so they are always bundled.
 * To add a partner: create <partner>-v1.ts and list it here.
 */
export const PARTNER_AGREEMENTS: readonly PartnerAgreement[] = [MUJE_V1];

export function findPartnerAgreement(version: string): PartnerAgreement | null {
  return PARTNER_AGREEMENTS.find((a) => a.version === version) ?? null;
}
