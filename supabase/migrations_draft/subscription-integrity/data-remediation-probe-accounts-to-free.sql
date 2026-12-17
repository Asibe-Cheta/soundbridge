-- DRAFT DATA REMEDIATION — NOT RUN. Needs the founder's go-ahead.
-- Sets the two hostile probe accounts (created 2026-12-03, self-granted
-- Unlimited with no end date and no payment record) back to free.
-- Run in the Supabase SQL editor (postgres role, so the 02 column guard does not apply).
-- Scope: subscription columns only. Their 99,999 wallet_balance / creator_revenue,
-- payout requests and withdrawal methods are covered by
-- ~/dev/soundbridge-ops/security-fix/data-remediation.sql (separate approval).

-- ---------- BEFORE (read-only) ----------
SELECT id, subscription_tier, subscription_status, subscription_period_end,
       subscription_renewal_date, revenuecat_customer_id, stripe_subscription_id,
       early_adopter, updated_at
FROM public.profiles
WHERE id IN ('ab7ad036-026b-4cd8-916d-c47f0bae230b', '5e39d4db-8394-4ce5-b7e8-d2d97c1a2be3');
-- Expected 2026-12-17: both unlimited | active | null end | no RC/Stripe ids | early_adopter false

SELECT user_id, tier, status FROM public.user_subscriptions
WHERE user_id IN ('ab7ad036-026b-4cd8-916d-c47f0bae230b', '5e39d4db-8394-4ce5-b7e8-d2d97c1a2be3');
-- Expected: 0 rows

-- ---------- CHANGE ----------
BEGIN;

UPDATE public.profiles
SET subscription_tier   = 'free',
    subscription_status = 'expired',
    updated_at          = now()
WHERE id IN ('ab7ad036-026b-4cd8-916d-c47f0bae230b', '5e39d4db-8394-4ce5-b7e8-d2d97c1a2be3')
  -- only touch them if they are still in the self-granted shape we audited
  AND lower(subscription_tier::text) = 'unlimited'
  AND revenuecat_customer_id IS NULL
  AND stripe_subscription_id IS NULL;
-- Expect: UPDATE 2. If not 2, ROLLBACK and re-check.

-- COMMIT;   -- uncomment after checking the row count
-- ROLLBACK; -- or this

-- ---------- AFTER (read-only) ----------
SELECT id, subscription_tier, subscription_status, updated_at
FROM public.profiles
WHERE id IN ('ab7ad036-026b-4cd8-916d-c47f0bae230b', '5e39d4db-8394-4ce5-b7e8-d2d97c1a2be3');
-- Expected: both free | expired

SELECT * FROM public.admin_user_subscriptions_summary();
-- Expected (if run before 03): total_subscribed 97, by_tier {"premium": 97}

-- ---------- UNDO (only if needed) ----------
-- UPDATE public.profiles SET subscription_tier = 'unlimited', subscription_status = 'active', updated_at = now()
-- WHERE id IN ('ab7ad036-026b-4cd8-916d-c47f0bae230b', '5e39d4db-8394-4ce5-b7e8-d2d97c1a2be3');
