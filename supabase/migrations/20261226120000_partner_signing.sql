-- Partner signing (first use: Muje). A reusable "sign on the screen" flow:
-- an admin creates a request and signs for SoundBridge first, the partner
-- opens a private link and signs, then a PDF with both signatures is made
-- and emailed to both parties.
--
-- Separate from the existing public.agreements flow (Talk 2 Dan), which
-- also collects bank details; that flow is left untouched.
--
-- Security model, same as public.agreements:
--   * Row level security on, no policies, and no grants to anon or
--     authenticated. Every read and write goes through server routes that use
--     the service role and check the token or the admin.
--   * Only a SHA-256 hash of the signing token is stored, never the token.
--   * Files (signature SVGs, the signed PDF) go in the existing private
--     bucket agreement-files under partner-signing/<request id>/.
--
-- Undo: scripts/rollback-partner-signing.sql

CREATE TABLE IF NOT EXISTS public.partner_signing_requests (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agreement_key      TEXT NOT NULL,
  agreement_version  TEXT NOT NULL,
  agreement_title    TEXT NOT NULL,
  -- The exact text shown to both signers, and its SHA-256 hash. Editing the
  -- content file later never changes a request that already exists.
  agreement_text     TEXT NOT NULL,
  text_hash          TEXT NOT NULL CHECK (text_hash ~ '^[0-9a-f]{64}$'),
  partner_name       TEXT NOT NULL,
  partner_email      TEXT NOT NULL,
  token_hash         TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at         TIMESTAMPTZ NOT NULL,
  status             TEXT NOT NULL DEFAULT 'sent'
                       CHECK (status IN ('sent', 'viewed', 'signed', 'revoked')),
  pdf_path           TEXT,
  emailed_at         TIMESTAMPTZ,
  created_by         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  revoked_by         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  viewed_at          TIMESTAMPTZ,
  signed_at          TIMESTAMPTZ,
  revoked_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS partner_signing_requests_created_at_idx
  ON public.partner_signing_requests (created_at DESC);

ALTER TABLE public.partner_signing_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.partner_signing_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.partner_signing_requests TO service_role;

COMMENT ON TABLE public.partner_signing_requests IS
  'Partner signing requests. token_hash is the only trace of the signing link. agreement_text is the exact text shown and hashed (text_hash).';

CREATE TABLE IF NOT EXISTS public.partner_signing_signatures (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id         UUID NOT NULL REFERENCES public.partner_signing_requests(id) ON DELETE CASCADE,
  party              TEXT NOT NULL CHECK (party IN ('soundbridge', 'partner')),
  agreement_version  TEXT NOT NULL,
  text_hash          TEXT NOT NULL CHECK (text_hash ~ '^[0-9a-f]{64}$'),
  signer_name        TEXT NOT NULL,
  signer_role        TEXT NOT NULL,
  company_name       TEXT NOT NULL,
  signature_path     TEXT NOT NULL, -- private storage path, never a public URL
  signature_strokes  JSONB NOT NULL, -- the drawn lines, used to draw the PDF
  signed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip_address         TEXT,
  user_agent         TEXT,
  -- One signature per party per request: a second one can never be added.
  UNIQUE (request_id, party)
);

ALTER TABLE public.partner_signing_signatures ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.partner_signing_signatures FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.partner_signing_signatures TO service_role;

COMMENT ON TABLE public.partner_signing_signatures IS
  'Signatures for partner_signing_requests. Personal data: name, role, company, drawn signature, IP address, browser user agent, time. Disclosed to the signer on the signing page.';

-- Create a request together with SoundBridge's signature, in one
-- transaction, so a link never exists without SoundBridge having signed.
CREATE OR REPLACE FUNCTION public.create_partner_signing_request(
  p_id                 UUID,
  p_agreement_key      TEXT,
  p_agreement_version  TEXT,
  p_agreement_title    TEXT,
  p_agreement_text     TEXT,
  p_text_hash          TEXT,
  p_partner_name       TEXT,
  p_partner_email      TEXT,
  p_token_hash         TEXT,
  p_expires_at         TIMESTAMPTZ,
  p_created_by         UUID,
  p_signer_name        TEXT,
  p_signer_role        TEXT,
  p_company_name       TEXT,
  p_signature_path     TEXT,
  p_signature_strokes  JSONB,
  p_ip_address         TEXT,
  p_user_agent         TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID := p_id;
BEGIN
  INSERT INTO public.partner_signing_requests (
    id, agreement_key, agreement_version, agreement_title, agreement_text, text_hash,
    partner_name, partner_email, token_hash, expires_at, created_by
  ) VALUES (
    v_id, p_agreement_key, p_agreement_version, p_agreement_title, p_agreement_text, p_text_hash,
    p_partner_name, p_partner_email, p_token_hash, p_expires_at, p_created_by
  );

  INSERT INTO public.partner_signing_signatures (
    request_id, party, agreement_version, text_hash, signer_name, signer_role,
    company_name, signature_path, signature_strokes, ip_address, user_agent
  ) VALUES (
    v_id, 'soundbridge', p_agreement_version, p_text_hash, p_signer_name, p_signer_role,
    p_company_name, p_signature_path, p_signature_strokes, p_ip_address, p_user_agent
  );

  RETURN v_id;
END;
$$;

-- Partner signs. Locks the request row, checks it is live and that the
-- partner saw the same text, records the one partner signature and marks
-- the request signed, all in one transaction. Two submits at the same time
-- are serialised by the lock; UNIQUE (request_id, party) is the backstop.
CREATE OR REPLACE FUNCTION public.sign_partner_signing_request(
  p_token_hash         TEXT,
  p_text_hash          TEXT,
  p_signer_name        TEXT,
  p_signer_role        TEXT,
  p_company_name       TEXT,
  p_signature_path     TEXT,
  p_signature_strokes  JSONB,
  p_ip_address         TEXT,
  p_user_agent         TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req RECORD;
BEGIN
  SELECT * INTO v_req
  FROM public.partner_signing_requests
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_req.status = 'revoked' THEN
    RAISE EXCEPTION 'revoked';
  END IF;
  IF v_req.status = 'signed' THEN
    RAISE EXCEPTION 'already_signed';
  END IF;
  IF v_req.expires_at <= now() THEN
    RAISE EXCEPTION 'expired';
  END IF;
  IF p_text_hash IS DISTINCT FROM v_req.text_hash THEN
    RAISE EXCEPTION 'text_mismatch';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.partner_signing_signatures
    WHERE request_id = v_req.id AND party = 'soundbridge'
  ) THEN
    RAISE EXCEPTION 'not_ready';
  END IF;

  INSERT INTO public.partner_signing_signatures (
    request_id, party, agreement_version, text_hash, signer_name, signer_role,
    company_name, signature_path, signature_strokes, ip_address, user_agent
  ) VALUES (
    v_req.id, 'partner', v_req.agreement_version, v_req.text_hash, p_signer_name, p_signer_role,
    p_company_name, p_signature_path, p_signature_strokes, p_ip_address, p_user_agent
  );

  UPDATE public.partner_signing_requests
  SET status = 'signed', signed_at = now()
  WHERE id = v_req.id;

  RETURN v_req.id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_partner_signing_request(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_partner_signing_request(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.sign_partner_signing_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sign_partner_signing_request(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) TO service_role;
