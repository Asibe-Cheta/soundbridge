-- Payment details for commission, collected on the partner agreement
-- signing page (/agreements/sign/[token]) alongside the signature itself.
-- Same lockdown pattern as agreement_signatures: RLS enabled, zero
-- policies, anon/authenticated get nothing, every read/write goes through
-- the service role from the sign API route.
--
-- account_number_encrypted (and iban_encrypted, if given) are AES-256-GCM
-- ciphertext (encryptSecret(), same as creator_bank_accounts) -- never
-- plaintext at rest, and the sign route never echoes them back in a
-- response or log line, only account_last4. This flow sends no emails.
--
-- PK on agreement_id, not a separate id, for the same reason as
-- agreement_signatures: a second payment-details row can never be
-- inserted for the same agreement.

CREATE TABLE IF NOT EXISTS public.agreement_payment_details (
  agreement_id             UUID PRIMARY KEY REFERENCES public.agreements(id) ON DELETE CASCADE,
  account_name             TEXT NOT NULL,
  sort_code                TEXT NOT NULL,
  account_number_encrypted TEXT NOT NULL,
  account_last4            TEXT NOT NULL,
  iban_encrypted           TEXT,
  swift_bic                TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.agreement_payment_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agreement_payment_details FROM PUBLIC;
REVOKE ALL ON public.agreement_payment_details FROM anon;
REVOKE ALL ON public.agreement_payment_details FROM authenticated;
-- UPDATE (not just INSERT) because a resubmit after a failed first save
-- upserts onto the same agreement_id primary key.
GRANT SELECT, INSERT, UPDATE ON public.agreement_payment_details TO service_role;

COMMENT ON TABLE public.agreement_payment_details IS
  'Bank details for paying commission, one row per agreement (PK on agreement_id, upserted so a resubmit after a failed save corrects it). Service-role only, zero RLS policies. account_number_encrypted/iban_encrypted are ciphertext; only account_last4 is ever client-visible, and nothing here is ever emailed or put in the PDF.';
