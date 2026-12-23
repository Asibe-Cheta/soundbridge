-- Undoes 20261224110000_two_factor_tables_server_only.sql: puts back exactly what was there on 23 Dec 2026.
BEGIN;
CREATE POLICY "Users can only access their own 2FA secrets" ON public.two_factor_secrets
  FOR ALL TO public USING (auth.uid() = user_id);
CREATE POLICY "Users can only access their own backup codes" ON public.two_factor_backup_codes
  FOR ALL TO public USING (auth.uid() = user_id);
GRANT ALL ON public.two_factor_secrets, public.two_factor_backup_codes,
  public.two_factor_audit_log, public.two_factor_verification_sessions TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_2fa_sessions() TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_backup_codes() TO PUBLIC, anon, authenticated;
COMMIT;
