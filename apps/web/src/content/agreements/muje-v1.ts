import type { PartnerAgreement } from './types';

/**
 * Muje partnership agreement, version 1.
 *
 * PLACEHOLDER TEXT. Justice will supply the final wording. While `draft` is
 * true the admin page refuses to create a signing link for it. When the
 * final text is in, set `draft: false`. To change the wording after a link
 * has been sent, add muje-v2.ts instead of editing this file: every request
 * keeps a copy of the exact text it was created with, so editing this file
 * never changes an agreement already sent or signed.
 *
 * Format: "## " starts a heading, "1. " starts a numbered clause, a blank
 * line separates blocks. No em dashes.
 */
export const MUJE_V1: PartnerAgreement = {
  key: 'muje',
  version: 'muje-v1',
  title: 'Partnership agreement between SoundBridge Live Ltd and Muje',
  partnerName: 'Muje',
  draft: true,
  text: `## Parties

1. This agreement is between SoundBridge Live Ltd (UK company number 16854928) ("SoundBridge") and the company named in the partner signature block below ("Muje").

## Placeholder

2. This is placeholder text. The final agreement text has not been added yet.`,
};
