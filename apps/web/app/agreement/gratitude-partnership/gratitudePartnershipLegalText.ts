/**
 * Single source of truth for the organiser's name, SoundBridge username and
 * venue -- referenced from here by both the legal text below and
 * GratitudePartnershipAgreementClient.tsx's event-details display, so none
 * of the three values is hard-coded anywhere else in the page.
 */
export const GRATITUDE_PARTNERSHIP_CONFIG = {
  organiserName: 'Kem Mukoro',
  organiserUsername: 'officialkemmukoro',
  venue: '[VENUE]',
  eventName: 'GRATITUDE',
  eventDateLabel: '10 December 2026',
  eventTimeLabel: '5:00pm',
  eventCity: 'Port Harcourt, Nigeria',
  soundbridgeCompanyName: 'SoundBridge Live Ltd',
  soundbridgeCompanyNumber: '16854928',
  soundbridgeRepresentativeName: 'Justice Asibe',
  soundbridgeRepresentativeTitle: 'Founder and CEO',
} as const;

const C = GRATITUDE_PARTNERSHIP_CONFIG;

export const GRATITUDE_PARTNERSHIP_AGREEMENT_TEXT = `Partnership Agreement: ${C.eventName}

Between ${C.soundbridgeCompanyName} (UK company number ${C.soundbridgeCompanyNumber}) ("SoundBridge"), represented by ${C.soundbridgeRepresentativeName}, ${C.soundbridgeRepresentativeTitle}, and ${C.organiserName}, SoundBridge username @${C.organiserUsername} ("the Organiser").

Event: ${C.eventName} live recording concert, ${C.eventCity}, ${C.eventDateLabel}, ${C.eventTimeLabel}, at ${C.venue}.

1. Partnership. SoundBridge and the Organiser are partners for the ${C.eventName} event on ${C.eventDateLabel}.

2. Speaking slot. The Organiser gives SoundBridge a speaking slot during the event to speak about SoundBridge. The exact time is agreed with the Organiser before the event.

3. Flyers. SoundBridge designs and prints the SoundBridge QR flyers for the event, at SoundBridge's own cost, and delivers them to the Organiser before the event.

4. Financial support. SoundBridge contributes NGN 100,000 (one hundred thousand naira) towards the Organiser's event costs, paid to the bank account the Organiser provides on this page, on or before the event date.

5. Use of SoundBridge tools. The Organiser will use SoundBridge for the event, specifically the Tip Room (live QR tipping), so that fans can support the performing artists directly during the event.

6. Photos and video. SoundBridge may use photos and video from the event to promote SoundBridge.

7. Brands and content. Each party keeps ownership of its own brand and content.

8. Cancellation. Either party may cancel in writing if the event does not go ahead, in which case any unpaid contribution is not due.

9. This agreement is not exclusive.

By entering your details and signing below, you confirm you are authorised to sign this agreement on behalf of the Organiser, and you agree to these terms.`;
