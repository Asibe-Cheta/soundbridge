-- Restores subscription_tier/status/period_end/renewal_date from
-- profiles_manual_grants_backup_20261201 for any backed-up profile that is
-- now free -- i.e. reverts a reset that happened before the widened guard
-- went live. Only touches rows currently sitting at subscription_tier =
-- 'free'; a profile that has since genuinely converted to a real paid tier
-- through RevenueCat or Stripe (not 'free') is left untouched.
-- Print only -- do not apply.

-- PART A: read-only preview of exactly what this would change.
SELECT p.id, p.subscription_tier AS current_tier, b.subscription_tier AS restore_to_tier,
       b.subscription_period_end, b.subscription_renewal_date
FROM public.profiles p
JOIN public.profiles_manual_grants_backup_20261201 b ON p.id = b.id
WHERE p.subscription_tier = 'free';

-- PART B: the restore itself.
UPDATE public.profiles p
SET subscription_tier = b.subscription_tier,
    subscription_status = b.subscription_status,
    subscription_period_end = b.subscription_period_end,
    subscription_renewal_date = b.subscription_renewal_date
FROM public.profiles_manual_grants_backup_20261201 b
WHERE p.id = b.id
  AND p.subscription_tier = 'free';

-- PART C: verify. Expect 0 (or only rows backed up with a tier that was
-- already 'free' at backup time, which would be a no-op restore anyway).
SELECT COUNT(*)
FROM public.profiles p
JOIN public.profiles_manual_grants_backup_20261201 b ON p.id = b.id
WHERE p.subscription_tier = 'free'
  AND b.subscription_tier != 'free';
