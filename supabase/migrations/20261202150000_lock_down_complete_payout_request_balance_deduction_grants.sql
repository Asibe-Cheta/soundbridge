-- complete_payout_request_balance_deduction was created (20260516140000)
-- with `GRANT EXECUTE ... TO service_role` but no REVOKE FROM PUBLIC --
-- Postgres grants EXECUTE to PUBLIC by default at CREATE FUNCTION time, and
-- nothing since has taken it back. Found during the grants audit for the
-- new Stripe Connect payout code, which only ever calls this function via
-- the service-role client (completePayoutRequestBalanceDeduction) and is
-- unaffected by this revoke.
--
-- The function is SECURITY DEFINER with no auth check at all: it debits
-- user_wallets for p_creator_id by p_amount, keyed only by a caller-supplied
-- p_payout_request_id string with no check that it names a real
-- payout_requests row or belongs to the caller. If PUBLIC/anon/authenticated
-- can still execute it, any signed-in user can call it with someone else's
-- user id and an arbitrary reference string to debit that user's wallet
-- directly -- not just drain their own.
--
-- NOT YET CONFIRMED against the live database -- draft only, pending the
-- has_function_privilege audit. Apply by hand only after confirming PUBLIC,
-- anon, or authenticated actually has EXECUTE today.

REVOKE EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) FROM anon;
REVOKE EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.complete_payout_request_balance_deduction(UUID, DECIMAL, UUID, VARCHAR) TO service_role;
