-- Rollback for 20261202150000_lock_down_complete_payout_request_balance_deduction_grants.sql.
-- Restores the grants in place before that fix: service_role explicitly
-- granted, plus PUBLIC's default CREATE-time EXECUTE grant (inherited by
-- anon and authenticated), which had never been revoked.

GRANT EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) TO anon;
GRANT EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) TO service_role;
