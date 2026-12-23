-- Undoes 20261223100000_keep_events_with_tickets.sql. Deleting events with tickets becomes possible again.
BEGIN;
DROP TRIGGER IF EXISTS trg_prevent_deleting_events_with_tickets ON public.events;
DROP FUNCTION IF EXISTS public.prevent_deleting_events_with_tickets();
COMMIT;
