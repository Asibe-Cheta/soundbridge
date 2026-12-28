import type { PartnerAgreement } from './types';

/**
 * Muje (Ridemuje) partnership agreement, version 1. Final text from Justice,
 * 2026-12-28.
 *
 * To change the wording after a link has been sent, add muje-v2.ts instead of
 * editing this file: every request keeps a copy of the exact text it was
 * created with, so editing this file never changes an agreement already sent
 * or signed.
 *
 * Format: "## " starts a heading, "1. " starts a numbered clause, a blank
 * line separates blocks. No em dashes.
 */
export const MUJE_V1: PartnerAgreement = {
  key: 'muje',
  version: 'muje-v1',
  title: 'Partnership agreement between SoundBridge Live Ltd and Muje (Ridemuje)',
  partnerName: 'Muje',
  draft: false,
  text: `This sets out how SoundBridge Live Ltd ("SoundBridge") and Muje will work together to give SoundBridge users ride rewards and discounts.

## 1. Coupon codes

For each event or campaign SoundBridge runs with Muje, Muje will issue single-use, event-tied coupon codes for SoundBridge to give to its users.

## 2. Discount

Each code can be a fixed discount amount or a percentage off the fare, up to and including 100% (a free ride). SoundBridge chooses the amount or percentage for each event.

## 3. Payment

SoundBridge will prepay Muje by bank transfer. Muje will only deduct from this prepaid balance when a ride using a code is actually completed. If a ride is cancelled, nothing is deducted.

## 4. Drivers

Drivers always receive their full normal fare. Any discount is absorbed by SoundBridge's prepaid balance, not the driver.

## 5. Statements

Muje will send SoundBridge a statement for each period showing usage, with no personal details about riders or drivers.

## 6. Events

For each event, SoundBridge sends Muje the venue and time window, and Muje sends back the codes. No new signature is needed, and there is no minimum number of events or spend.

## 7. Announcing the partnership

SoundBridge and Muje can each publicly announce this partnership, including on social media, once both sides have signed.

## 8. Not exclusive

This agreement is not exclusive. Either party can work with other partners of the same kind.

## 9. Ending the agreement

Either SoundBridge or Muje can end this partnership agreement at any time with 30 days' written notice.

## 10. Disagreements

If a disagreement comes up, both sides will first try to resolve it directly between SoundBridge and Muje before taking any other step.`,
};
