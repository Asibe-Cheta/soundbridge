-- DRAFT — NOT APPLIED. Review, then move into supabase/migrations/ with a timestamp.
-- 03: Admin dashboard separates real paid subscribers from free grants.
--
-- Old function counted every non-free tier as "paid" (99 on 2026-12-17, of which
-- 0 had any payment record). New output keeps the old columns, so the current
-- page keeps working until the web change ships, and adds:
--   paid_subscribers  -- payment record AND status active/trialing AND end date in the future
--   granted_free      -- every other non-free tier (promo, partner, institutional, manual, unknown)
--   paid_by_tier / granted_by_tier
--
-- "Payment record" = profiles.revenuecat_customer_id, or a Stripe subscription id
-- (user_subscriptions or profiles). iap_receipt_logs is deliberately NOT used:
-- clients can insert their own rows there (policy "Users can insert their own
-- receipt logs"), so a row in it proves nothing.
-- These ids are only trustworthy once 02 (column guard) is applied.
--
-- Return type changes, so the function is dropped and recreated (same grants).

BEGIN;

DROP FUNCTION IF EXISTS public.admin_user_subscriptions_summary();

CREATE FUNCTION public.admin_user_subscriptions_summary()
RETURNS TABLE (
  total_subscribed bigint,   -- unchanged meaning: every non-free tier (paid + granted)
  by_tier jsonb,             -- unchanged meaning
  by_status jsonb,           -- unchanged meaning
  paid_subscribers bigint,
  granted_free bigint,
  paid_by_tier jsonb,
  granted_by_tier jsonb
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
      lower(COALESCE(NULLIF(p.subscription_status::text, ''), NULLIF(us.status::text, ''), 'active')) AS eff_status,
      (
        p.revenuecat_customer_id IS NOT NULL
        OR COALESCE(us.stripe_subscription_id, p.stripe_subscription_id) IS NOT NULL
      ) AS has_payment_record,
      lower(COALESCE(NULLIF(p.subscription_status::text, ''), NULLIF(us.status::text, ''), '')) IN ('active', 'trialing')
        AS status_active,
      COALESCE(
        p.subscription_period_end::timestamptz,
        p.subscription_renewal_date,
        us.subscription_renewal_date,
        us.subscription_ends_at
      ) AS ends_at
    FROM auth.users u
    JOIN public.profiles p ON p.id = u.id
    LEFT JOIN public.user_subscriptions us ON us.user_id = u.id
  ),
  nonfree AS (
    SELECT *,
      (has_payment_record AND status_active AND ends_at IS NOT NULL AND ends_at > now()) AS is_paid
    FROM base
    WHERE eff_tier <> 'free'
  )
  SELECT
    (SELECT COUNT(*)::bigint FROM nonfree) AS total_subscribed,
    COALESCE((SELECT jsonb_object_agg(eff_tier, cnt ORDER BY eff_tier)
              FROM (SELECT eff_tier, COUNT(*)::bigint cnt FROM nonfree GROUP BY eff_tier) t), '{}'::jsonb) AS by_tier,
    COALESCE((SELECT jsonb_object_agg(eff_status, cnt ORDER BY eff_status)
              FROM (SELECT eff_status, COUNT(*)::bigint cnt FROM nonfree GROUP BY eff_status) s), '{}'::jsonb) AS by_status,
    (SELECT COUNT(*)::bigint FROM nonfree WHERE is_paid) AS paid_subscribers,
    (SELECT COUNT(*)::bigint FROM nonfree WHERE NOT is_paid) AS granted_free,
    COALESCE((SELECT jsonb_object_agg(eff_tier, cnt ORDER BY eff_tier)
              FROM (SELECT eff_tier, COUNT(*)::bigint cnt FROM nonfree WHERE is_paid GROUP BY eff_tier) t), '{}'::jsonb) AS paid_by_tier,
    COALESCE((SELECT jsonb_object_agg(eff_tier, cnt ORDER BY eff_tier)
              FROM (SELECT eff_tier, COUNT(*)::bigint cnt FROM nonfree WHERE NOT is_paid GROUP BY eff_tier) t), '{}'::jsonb) AS granted_by_tier;
$$;

REVOKE ALL ON FUNCTION public.admin_user_subscriptions_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_user_subscriptions_summary() TO service_role;

COMMIT;

-- Expected on today's data (2026-12-17): total 99, paid_subscribers 0, granted_free 99.
