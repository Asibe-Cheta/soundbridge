-- DRAFT ROLLBACK for 04 — restores the live grants captured 2026-12-17.
BEGIN;
GRANT EXECUTE ON FUNCTION public.admin_list_auth_users_with_profiles(integer, integer, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_user_subscriptions(integer, integer, text, text, text, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_verified_bank_accounts(integer, integer, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_retention_metrics() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_total_auth_users_count() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verified_bank_accounts_summary() TO anon, authenticated;
COMMIT;
