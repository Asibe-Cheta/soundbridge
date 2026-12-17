-- DRAFT — NOT APPLIED. Review, then move into supabase/migrations/ with a timestamp.
-- 02: Clients (anon / authenticated) can no longer set subscription columns on profiles.
--
-- Today anon/authenticated hold UPDATE on profiles and the only policy check is
-- auth.uid() = id, so any user can PATCH their own subscription_tier to
-- 'unlimited' (how the two probe accounts got Unlimited on 2026-12-03).
-- Extends the existing escalation trigger (role / is_admin) with:
--   UPDATE: any change to a subscription column by anon/authenticated -> error
--   INSERT: a client-inserted profile may not start on a paid tier, as an early
--           adopter, or with payment ids / grant dates (also blocks admin roles,
--           which the UPDATE-only trigger never covered).
--
-- Who can still write them: service_role (all web server routes, webhooks,
-- crons), and the SQL editor / postgres (auth.role() is NULL there).
-- Checked 2026-12-17: no web or mobile flow writes these columns with a user
-- client (become-creator writes only role + agreement fields;
-- clear-grace-period uses the service client).
-- Client-callable SQL functions that write them: grant_institutional_access
-- (revoked in 01 — apply 01 first) and sync_subscription_to_profiles (trigger
-- on user_subscriptions, which clients cannot write).

BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_profiles_admin_self_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_role text := COALESCE(auth.role(), '');
  v_client boolean := v_role IN ('anon', 'authenticated');
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Unchanged from 20261124100000_prevent_profiles_admin_self_escalation.sql
    IF auth.role() IS DISTINCT FROM 'service_role' THEN
      IF NEW.role IS DISTINCT FROM OLD.role
         AND lower(NEW.role::text) IN ('admin', 'super_admin', 'moderator') THEN
        RAISE EXCEPTION 'Cannot self-assign an admin role';
      END IF;

      IF NEW.is_admin IS DISTINCT FROM OLD.is_admin AND NEW.is_admin = true THEN
        RAISE EXCEPTION 'Cannot self-assign is_admin';
      END IF;
    END IF;

    -- New: subscription / entitlement columns are server-only.
    IF v_client AND (
         NEW.subscription_tier         IS DISTINCT FROM OLD.subscription_tier
      OR NEW.subscription_status       IS DISTINCT FROM OLD.subscription_status
      OR NEW.subscription_period       IS DISTINCT FROM OLD.subscription_period
      OR NEW.subscription_start_date   IS DISTINCT FROM OLD.subscription_start_date
      OR NEW.subscription_renewal_date IS DISTINCT FROM OLD.subscription_renewal_date
      OR NEW.subscription_period_start IS DISTINCT FROM OLD.subscription_period_start
      OR NEW.subscription_period_end   IS DISTINCT FROM OLD.subscription_period_end
      OR NEW.subscription_amount       IS DISTINCT FROM OLD.subscription_amount
      OR NEW.subscription_currency     IS DISTINCT FROM OLD.subscription_currency
      OR NEW.subscription_cancel_date  IS DISTINCT FROM OLD.subscription_cancel_date
      OR NEW.stripe_customer_id        IS DISTINCT FROM OLD.stripe_customer_id
      OR NEW.stripe_subscription_id    IS DISTINCT FROM OLD.stripe_subscription_id
      OR NEW.revenuecat_customer_id    IS DISTINCT FROM OLD.revenuecat_customer_id
      OR NEW.early_adopter             IS DISTINCT FROM OLD.early_adopter
      OR NEW.grace_period_ends         IS DISTINCT FROM OLD.grace_period_ends
      OR NEW.grace_periods_used        IS DISTINCT FROM OLD.grace_periods_used
      OR NEW.downgraded_at             IS DISTINCT FROM OLD.downgraded_at
    ) THEN
      RAISE EXCEPTION 'Subscription fields can only be changed by the server'
        USING ERRCODE = '42501';
    END IF;

  ELSIF TG_OP = 'INSERT' THEN
    IF v_client THEN
      IF lower(COALESCE(NEW.role::text, '')) IN ('admin', 'super_admin', 'moderator')
         OR COALESCE(NEW.is_admin, false) THEN
        RAISE EXCEPTION 'Cannot self-assign an admin role';
      END IF;

      IF lower(COALESCE(NEW.subscription_tier::text, 'free')) NOT IN ('free', '')
         OR COALESCE(NEW.early_adopter, false)
         OR NEW.stripe_customer_id IS NOT NULL
         OR NEW.stripe_subscription_id IS NOT NULL
         OR NEW.revenuecat_customer_id IS NOT NULL
         OR NEW.subscription_period_end IS NOT NULL
         OR NEW.subscription_renewal_date IS NOT NULL THEN
        RAISE EXCEPTION 'Subscription fields can only be set by the server'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_prevent_profiles_admin_self_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_profiles_admin_self_escalation
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_profiles_admin_self_escalation();

-- A trigger function never needs to be called directly.
REVOKE EXECUTE ON FUNCTION public.prevent_profiles_admin_self_escalation() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Verify after applying, as an authenticated test user via the API (NOT in prod data):
--   PATCH /rest/v1/profiles?id=eq.<own id>  {"subscription_tier":"unlimited"}  -> 403/42501
--   PATCH /rest/v1/profiles?id=eq.<own id>  {"bio":"x"}                       -> 204 (unaffected)
