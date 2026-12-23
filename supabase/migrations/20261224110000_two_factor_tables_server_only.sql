-- F-1: the home-made 2FA tables become server-only. DRAFT: not applied to the live database.
-- Until now each user could read, change or delete their own 2FA secret and backup codes straight through
-- the Supabase Data API (policy "... own 2FA secrets" / "... own backup codes", FOR ALL), so a stolen
-- session could switch off 2FA or plant backup codes without entering a code.
-- APPLY ONLY AFTER the code that moves these queries to the server's own access is live
-- (branch fix/two-factor-tables-server-only), or 2FA setup/status/disable on the website stop working.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Secrets and backup codes: server only.
DROP POLICY IF EXISTS "Users can only access their own 2FA secrets" ON public.two_factor_secrets;
DROP POLICY IF EXISTS "Users can only access their own backup codes" ON public.two_factor_backup_codes;
REVOKE ALL ON public.two_factor_secrets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.two_factor_backup_codes FROM PUBLIC, anon, authenticated;

-- Audit log and verification sessions: users keep read-only access to their own rows (unchanged
-- policies); nobody but the server may write. Visitors (anon) get nothing.
REVOKE ALL ON public.two_factor_audit_log FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.two_factor_audit_log FROM authenticated;
REVOKE ALL ON public.two_factor_verification_sessions FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.two_factor_verification_sessions FROM authenticated;

-- The server keeps full access (explicit, per the Supabase Data API grants rule).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.two_factor_secrets, public.two_factor_backup_codes,
  public.two_factor_audit_log, public.two_factor_verification_sessions TO service_role;

-- Two cleanup functions run with full rights and could be called by anyone. Nothing calls them; server only.
REVOKE EXECUTE ON FUNCTION public.cleanup_expired_2fa_sessions() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cleanup_expired_backup_codes() FROM PUBLIC, anon, authenticated;

COMMIT;
