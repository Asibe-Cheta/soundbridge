-- Revoke EXECUTE on get_payout_eligibility from anon and authenticated.
-- Today it is callable directly via supabase.rpc() by any signed-in user
-- (or an anonymous client, using only the public anon key) with an
-- arbitrary p_creator_id -- the function body has no check that the id
-- matches the caller, so any client can read any other creator's exact
-- balance. The only legitimate caller, create_payout_request_for_user, is
-- itself SECURITY DEFINER and only ever invoked via the service-role
-- client from POST /api/payouts/request; a nested call from inside it
-- runs under that function's own owner privileges and is unaffected by
-- this revoke.
--
-- The function BODY is not changed by this migration -- currency
-- resolution stays exactly as it is today (USD wallet, GREATEST with
-- creator_revenue). This is a grants-only change.
--
-- REVOKE FROM PUBLIC is required, not just FROM anon/authenticated: the
-- implicit EXECUTE grant on function creation is to PUBLIC, and every role
-- (including anon/authenticated) inherits it through PUBLIC regardless of
-- any per-role REVOKE. Without the PUBLIC revoke, anon/authenticated keep
-- EXECUTE through that inherited grant.

REVOKE EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.get_payout_eligibility(UUID, TEXT) TO service_role;
