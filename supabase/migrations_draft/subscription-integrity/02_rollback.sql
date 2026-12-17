-- DRAFT ROLLBACK for 02 — restores the live definition captured 2026-12-17
-- (role / is_admin checks only, BEFORE UPDATE only) and its original grants.
BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_profiles_admin_self_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       AND lower(NEW.role::text) IN ('admin', 'super_admin', 'moderator') THEN
      RAISE EXCEPTION 'Cannot self-assign an admin role';
    END IF;

    IF NEW.is_admin IS DISTINCT FROM OLD.is_admin AND NEW.is_admin = true THEN
      RAISE EXCEPTION 'Cannot self-assign is_admin';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_prevent_profiles_admin_self_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_profiles_admin_self_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_profiles_admin_self_escalation();

GRANT EXECUTE ON FUNCTION public.prevent_profiles_admin_self_escalation() TO PUBLIC, anon, authenticated;

COMMIT;
