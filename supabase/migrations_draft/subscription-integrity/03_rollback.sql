-- DRAFT ROLLBACK for 03 — restores the original definition (supabase/migrations/20260531170000_admin_user_subscriptions.sql)
-- NOTE: live grants on 2026-12-17 also included anon and authenticated (proacl); the original migration
-- granted service_role only. This rollback follows the migration (service_role only).
BEGIN;

DROP FUNCTION IF EXISTS public.admin_user_subscriptions_summary();

CREATE OR REPLACE FUNCTION public.admin_user_subscriptions_summary()
RETURNS TABLE (
  total_subscribed bigint,
  by_tier jsonb,
  by_status jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  WITH base AS (
    SELECT
      CASE
        WHEN lower(COALESCE(p.subscription_tier::text, '')) IN ('unlimited', 'enterprise') THEN 'unlimited'
        WHEN lower(COALESCE(p.subscription_tier::text, '')) IN ('premium', 'pro') THEN 'premium'
        WHEN lower(COALESCE(us.tier::text, '')) IN ('unlimited', 'enterprise') THEN 'unlimited'
        WHEN lower(COALESCE(us.tier::text, '')) IN ('premium', 'pro') THEN 'premium'
        ELSE 'free'
      END AS eff_tier,
      lower(COALESCE(NULLIF(p.subscription_status::text, ''), NULLIF(us.status::text, ''), 'active')) AS eff_status
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    LEFT JOIN public.user_subscriptions us ON us.user_id = u.id
  ),
  paid AS (
    SELECT * FROM base WHERE eff_tier <> 'free'
  )
  SELECT
    (SELECT COUNT(*)::bigint FROM paid) AS total_subscribed,
    COALESCE(
      (
        SELECT jsonb_object_agg(eff_tier, cnt ORDER BY eff_tier)
        FROM (
          SELECT eff_tier, COUNT(*)::bigint AS cnt
          FROM paid
          GROUP BY eff_tier
        ) t
      ),
      '{}'::jsonb
    ) AS by_tier,
    COALESCE(
      (
        SELECT jsonb_object_agg(eff_status, cnt ORDER BY eff_status)
        FROM (
          SELECT eff_status, COUNT(*)::bigint AS cnt
          FROM paid
          GROUP BY eff_status
        ) s
      ),
      '{}'::jsonb
    ) AS by_status;
$$;

REVOKE ALL ON FUNCTION public.admin_user_subscriptions_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_user_subscriptions_summary() TO service_role;

COMMIT;
