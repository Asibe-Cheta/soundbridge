-- Signed partnership agreements from /agreement/gratitude-partnership
-- (GRATITUDE live recording event, 10 December 2026). One row per signer.
-- Public page, no auth -- the API route (createServiceClient()) is the
-- trust boundary, same pattern as partner_agreement_signups and
-- role_agreement_signups.
--
-- Includes the Organiser's Nigerian bank account for the NGN 100,000
-- financial support payment. bank_account_number_encrypted is AES-256-GCM
-- ciphertext (encryptSecret(), same as creator_bank_accounts) -- never
-- plaintext at rest, never selected by any client-facing query, and the API
-- route never echoes it back in a response, email, or log line, only
-- bank_account_last4.
--
-- RLS enabled, zero policies, and (per the Data API grant requirement that
-- took effect 2026-10-30) an explicit grant to service_role only -- anon and
-- authenticated get nothing, since the public page never queries Supabase
-- directly from the browser.

CREATE TABLE IF NOT EXISTS public.gratitude_partnership_agreement_signatures (
  id                            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name                     TEXT NOT NULL,
  organisation                  TEXT,
  email                         TEXT NOT NULL,
  phone                         TEXT NOT NULL,
  typed_signature               TEXT NOT NULL,
  agreed_at                     TIMESTAMPTZ NOT NULL,
  ip_address                    TEXT NOT NULL,
  user_agent                    TEXT,
  organiser_profile_id          UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  bank_account_name             TEXT NOT NULL,
  bank_name                     TEXT NOT NULL,
  bank_account_number_encrypted TEXT NOT NULL,
  bank_account_last4            TEXT NOT NULL,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_gratitude_partnership_agreement_signatures_email
  ON public.gratitude_partnership_agreement_signatures (email);

CREATE INDEX IF NOT EXISTS idx_gratitude_partnership_agreement_signatures_organiser_profile
  ON public.gratitude_partnership_agreement_signatures (organiser_profile_id);

ALTER TABLE public.gratitude_partnership_agreement_signatures ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.gratitude_partnership_agreement_signatures IS
  'Signed partnership agreements from /agreement/gratitude-partnership. Service-role only, zero RLS policies. bank_account_number_encrypted is ciphertext; only bank_account_last4 is ever client- or email-visible.';

GRANT SELECT, INSERT ON public.gratitude_partnership_agreement_signatures TO service_role;
