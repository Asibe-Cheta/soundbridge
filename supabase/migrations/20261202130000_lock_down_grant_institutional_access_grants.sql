-- Revoke EXECUTE on grant_institutional_access from PUBLIC (and explicitly
-- from anon/authenticated).
--
-- CORRECTION to this migration's original comment: the EXECUTE grant to
-- `authenticated` here is NOT a default-creation leftover like the other
-- three grants-only fixes landed today -- partner_referral_system.sql:206
-- explicitly runs `grant execute on function
-- public.grant_institutional_access(uuid, text, text) to authenticated;`.
-- It is deliberate, and it is genuinely load-bearing today: the mobile app
-- calls this RPC directly from the signed-in user's own session
-- (ReferralService.grantInstitutionalAccess, fired from AuthContext.tsx on
-- every profile load for a user whose user_metadata.source is
-- 'sound_academy' or 'abbey_road_institute' and who isn't premium yet, and
-- also fired once, directly, right after signup in
-- SoundAcademySignupScreen.tsx / AbbeyRoadSignupScreen.tsx when Supabase
-- returns an immediate session). Applying this revoke before that mobile
-- call is replaced breaks live Sound Academy / Abbey Road onboarding.
--
-- The exposure this closes is real regardless: the function takes
-- p_user_id/p_institution/p_access_tier with no validation at all -- no
-- check that p_user_id matches the caller, and no check that p_institution
-- or p_access_tier are legitimate values. Because user_metadata is
-- self-editable by the client (supabase.auth.updateUser({ data: { source:
-- 'sound_academy' } }) -- only app_metadata is protected), any signed-in
-- user can grant themselves a year of free Premium today, repeatably via
-- the ON CONFLICT DO UPDATE, and the RPC is callable directly for any
-- p_institution/p_access_tier/p_user_id regardless of what the app's own
-- code path sends. abbey_road_institute has the identical exposure --
-- same code path, same lack of validation.
--
-- Server-side callers (app/api/admin/partner-applications/[id]/
-- provision/route.ts, app/api/user/ensure-partner-benefits/route.ts,
-- src/lib/partner-referrals.ts) use the service-role client exclusively
-- and are unaffected by this revoke. Apply this only after the mobile
-- client's direct RPC call has been replaced with a server-verified path.

REVOKE EXECUTE ON FUNCTION public.grant_institutional_access(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.grant_institutional_access(UUID, TEXT, TEXT) FROM anon;
REVOKE EXECUTE ON FUNCTION public.grant_institutional_access(UUID, TEXT, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.grant_institutional_access(UUID, TEXT, TEXT) TO service_role;
