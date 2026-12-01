-- Backup of every manually-granted premium/unlimited profile (no Stripe,
-- no RevenueCat) before widening shouldPreserveGrantOnRevenueCatSync.
-- Expect 96 rows (38 non-early-adopter + 58 early-adopter, per the
-- 2026-12-01 audit -- all 96 already have a future subscription_period_end).
-- Print only -- do not apply until explicitly confirmed.

-- PART A: read-only count. Expect 96.
SELECT COUNT(*) AS would_back_up
FROM public.profiles
WHERE lower(subscription_tier) IN ('premium', 'unlimited')
  AND stripe_subscription_id IS NULL
  AND revenuecat_customer_id IS NULL;

-- PART B: the backup itself.
CREATE TABLE IF NOT EXISTS public.profiles_manual_grants_backup_20261201 AS
SELECT
  id,
  subscription_tier,
  subscription_status,
  subscription_period_end,
  subscription_renewal_date,
  early_adopter,
  now() AS backed_up_at
FROM public.profiles
WHERE lower(subscription_tier) IN ('premium', 'unlimited')
  AND stripe_subscription_id IS NULL
  AND revenuecat_customer_id IS NULL;

ALTER TABLE public.profiles_manual_grants_backup_20261201 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.profiles_manual_grants_backup_20261201 FROM anon;
REVOKE ALL ON public.profiles_manual_grants_backup_20261201 FROM authenticated;

-- PART C: verify the backup row count matches Part A's count.
SELECT COUNT(*) FROM public.profiles_manual_grants_backup_20261201;
