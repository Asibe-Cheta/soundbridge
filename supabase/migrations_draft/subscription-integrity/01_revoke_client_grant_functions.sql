-- DRAFT — NOT APPLIED. Review, then move into supabase/migrations/ with a timestamp.
-- 01: Subscription-granting SECURITY DEFINER functions become service_role only.
--
-- Today PUBLIC, anon and authenticated can EXECUTE all five. None checks
-- auth.uid(), so any caller (even with only the public anon key) can grant any
-- tier to any user id.
--
-- PRECONDITION (deploy the web branch fix/subscription-integrity FIRST):
--   * web AuthContext no longer calls grant_institutional_access() from the
--     browser (now POST /api/user/ensure-partner-benefits, service client)
--   * /api/onboarding/upgrade-pro calls update_user_subscription_by_id with the
--     service client
-- All other callers already use the service client:
--   admin partner-applications/[id]/provision, ensure-partner-benefits,
--   partner-referrals.ts (post-signup-confirm, auth/callback, profile/create,
--   complete-onboarding, partner-registrations).
-- Mobile HEAD (5846120) calls /api/user/ensure-partner-benefits, not the RPC.
--
-- Also: client write privileges on the tables that now decide whether a
-- grant is "recorded" (partners, institutional_access). RLS already blocks
-- INSERT/UPDATE/DELETE there (no policies), but TRUNCATE bypasses RLS.

BEGIN;

REVOKE EXECUTE ON FUNCTION public.grant_institutional_access(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_institutional_access(uuid, text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.upsert_user_subscription(uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_user_subscription(uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz) TO service_role;

REVOKE EXECUTE ON FUNCTION public.update_user_subscription_by_id(uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_user_subscription_by_id(uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) TO service_role;

REVOKE EXECUTE ON FUNCTION public.insert_user_subscription_to_pro(uuid, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_user_subscription_to_pro(uuid, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz) TO service_role;

REVOKE EXECUTE ON FUNCTION public.update_user_subscription_to_pro(uuid, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_user_subscription_to_pro(uuid, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz) TO service_role;

-- Recorded-grant source tables: no client writes (RLS already denies all but TRUNCATE).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.partners             FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.institutional_access FROM anon, authenticated;
REVOKE TRUNCATE ON public.user_subscriptions FROM anon, authenticated;

COMMIT;

-- Verify (read-only):
-- SELECT p.proname, p.proacl FROM pg_proc p
--  WHERE p.pronamespace = 'public'::regnamespace
--    AND p.proname IN ('grant_institutional_access','upsert_user_subscription','update_user_subscription_by_id',
--                      'insert_user_subscription_to_pro','update_user_subscription_to_pro');
-- Expect: only postgres and service_role in each proacl (no "=X", no anon, no authenticated).
