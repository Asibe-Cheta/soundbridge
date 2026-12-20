-- Undoes 20261220150000_atomic_request_room_finalization.sql.
-- Roll the app code back FIRST: the new code cannot record a payment without this function.
-- Deletes no payment data. If request_room revenue rows exist, that charge type stays allowed,
-- because the old rule would reject real rows.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.finalize_request_room_payment(TEXT, UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, TEXT, NUMERIC, TEXT, TEXT);
DROP INDEX IF EXISTS public.idx_request_room_requests_payment_unique;
DROP INDEX IF EXISTS public.idx_platform_revenue_request_room_unique;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.platform_revenue WHERE charge_type = 'request_room') THEN
    RAISE NOTICE 'request_room revenue rows exist: keeping that charge type allowed';
  ELSE
    ALTER TABLE public.platform_revenue DROP CONSTRAINT platform_revenue_charge_type_check;
    ALTER TABLE public.platform_revenue ADD CONSTRAINT platform_revenue_charge_type_check
      CHECK (charge_type IN ('gig_payment', 'tip', 'event_ticket', 'audio_sale', 'album_sale'));
  END IF;
END $$;

COMMIT;
