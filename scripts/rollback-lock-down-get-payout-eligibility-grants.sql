-- Rollback for 20261202090000_lock_down_get_payout_eligibility_grants.sql.
-- Restores the exact grants get_payout_eligibility had before (as set in
-- 20260516180000_payout_minimum_twenty_usd.sql): anon, authenticated, and
-- service_role all granted EXECUTE.

GRANT EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) TO anon;
GRANT EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) TO service_role;
