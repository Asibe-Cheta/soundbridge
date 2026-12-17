-- DRAFT ROLLBACK for 01 — restores the privileges captured live on 2026-12-17.
BEGIN;

GRANT EXECUTE ON FUNCTION public.grant_institutional_access(uuid, text, text) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_user_subscription(uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_user_subscription_by_id(uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz, boolean, integer) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_user_subscription_to_pro(uuid, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz) TO PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_user_subscription_to_pro(uuid, text, text, text, timestamptz, timestamptz, timestamptz, timestamptz) TO PUBLIC, anon, authenticated;

GRANT INSERT, UPDATE, DELETE, TRUNCATE ON public.partners             TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE, TRUNCATE ON public.institutional_access TO anon, authenticated;
GRANT TRUNCATE ON public.user_subscriptions TO anon, authenticated;

COMMIT;
