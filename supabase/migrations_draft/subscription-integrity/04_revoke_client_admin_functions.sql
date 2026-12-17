-- DRAFT — NOT APPLIED. Separate from the subscription fixes; found while drafting 03.
-- 04: admin_* SECURITY DEFINER functions become service_role only.
--
-- Live on 2026-12-17 every admin_* function is EXECUTE-able by anon and
-- authenticated, and none checks auth.uid() or is_admin. With only the public
-- anon key, anyone can call e.g.
--   admin_list_auth_users_with_profiles  -> all users' emails + profiles
--   admin_list_verified_bank_accounts    -> verified bank account list
--   admin_list_user_subscriptions        -> subscriber emails
-- Every caller in the web repo is an admin-gated API route using the service
-- client (requireAdmin -> serviceClient). Mobile calls none of them.
-- (admin_user_subscriptions_summary is re-granted service_role only in 03.)

BEGIN;
REVOKE EXECUTE ON FUNCTION public.admin_list_auth_users_with_profiles(integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_list_auth_users_with_profiles(integer, integer, text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.admin_list_user_subscriptions(integer, integer, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_list_user_subscriptions(integer, integer, text, text, text, boolean) TO service_role;
REVOKE EXECUTE ON FUNCTION public.admin_list_verified_bank_accounts(integer, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_list_verified_bank_accounts(integer, integer, text, text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.admin_retention_metrics() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_retention_metrics() TO service_role;
REVOKE EXECUTE ON FUNCTION public.admin_total_auth_users_count() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_total_auth_users_count() TO service_role;
REVOKE EXECUTE ON FUNCTION public.admin_verified_bank_accounts_summary() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.admin_verified_bank_accounts_summary() TO service_role;

COMMIT;
