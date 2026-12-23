-- An event with sold tickets can never be deleted: deleting it also deleted its paid tickets
-- (they cascade), with no refund. Tickets of any status count: refunded ones are money records too.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.prevent_deleting_events_with_tickets() RETURNS trigger
-- Runs with full access: it must see every ticket, not only the ones the deleting person may read.
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM purchased_event_tickets WHERE event_id = OLD.id)
     OR EXISTS (SELECT 1 FROM ticket_purchases WHERE event_id = OLD.id) THEN
    RAISE EXCEPTION 'EVENT_HAS_TICKETS: event % has sold tickets and cannot be deleted', OLD.id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION public.prevent_deleting_events_with_tickets() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_prevent_deleting_events_with_tickets
  BEFORE DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_deleting_events_with_tickets();

COMMIT;
