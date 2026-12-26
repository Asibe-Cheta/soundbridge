import { hasEnoughInk, type SignatureStrokes } from './signature';

export const MAX_FIELD_LENGTH = 200;

export type SignerFields = {
  fullName: string;
  role: string;
  companyName: string;
  agreed: boolean;
};

/** Returns the first problem with the form, or null when it is complete. Shared by the page and the server. */
export function signerFieldsProblem(fields: SignerFields): string | null {
  const name = fields.fullName.trim();
  const role = fields.role.trim();
  const company = fields.companyName.trim();
  if (!name) return 'Please enter your full name.';
  if (!role) return 'Please enter your role.';
  if (!company) return 'Please enter the company legal name.';
  if (name.length > MAX_FIELD_LENGTH || role.length > MAX_FIELD_LENGTH || company.length > MAX_FIELD_LENGTH) {
    return `Each field can be at most ${MAX_FIELD_LENGTH} characters.`;
  }
  if (fields.agreed !== true) return 'Please tick the box to confirm you have read and agree.';
  return null;
}

/** The Sign button works only when every field is filled, the box is ticked and a signature is drawn. */
export function canSign(fields: SignerFields, strokes: SignatureStrokes): boolean {
  return signerFieldsProblem(fields) === null && hasEnoughInk(strokes);
}

export type RequestRow = {
  status: 'sent' | 'viewed' | 'signed' | 'revoked';
  expires_at: string;
};

export type RequestState = 'ok' | 'not_found' | 'expired' | 'revoked' | 'used';

/** Whether a signing link can still be used. Same order of checks as sign_partner_signing_request in the database. */
export function requestState(row: RequestRow | null, now: Date = new Date()): RequestState {
  if (!row) return 'not_found';
  if (row.status === 'revoked') return 'revoked';
  if (row.status === 'signed') return 'used';
  if (new Date(row.expires_at).getTime() <= now.getTime()) return 'expired';
  return 'ok';
}

export const LINK_LIFETIME_DAYS = 30;

export const SOUNDBRIDGE_SIGNER = {
  fullName: 'Justice Asibe',
  role: 'Founder and CEO',
  companyName: 'SoundBridge Live Ltd',
} as const;
