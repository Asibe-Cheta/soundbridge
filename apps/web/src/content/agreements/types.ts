export type PartnerAgreement = {
  /** Stable name for this partner's agreement, e.g. "muje". */
  key: string;
  /** Changes whenever the wording changes, e.g. "muje-v1", "muje-v2". */
  version: string;
  title: string;
  /** Pre-filled as the partner name on the admin page. */
  partnerName: string;
  /** True while the text is not final: no signing link can be created. */
  draft: boolean;
  /** "## " heading lines and "1. " numbered clauses, blocks separated by a blank line. */
  text: string;
};
