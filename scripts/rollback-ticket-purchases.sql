-- Undoes 20261222100000_ticket_purchases.sql. Roll the app code back FIRST.
-- If a multi-ticket or GHS ticket has been sold, the old rules cannot hold it: those two rules are
-- then left relaxed, because no paid ticket may be deleted. Users stay unable to add their own tickets.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.finalize_ticket_purchase(TEXT, UUID, UUID, INTEGER, INTEGER, TEXT, INTEGER, TEXT, NUMERIC, BOOLEAN, UUID, BOOLEAN, TEXT);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.purchased_event_tickets WHERE ticket_number > 1 OR currency = 'GHS') THEN
    RAISE NOTICE 'Multi-ticket or GHS tickets exist: the relaxed rules stay.';
  ELSE
    ALTER TABLE public.purchased_event_tickets
      DROP COLUMN ticket_number,
      ADD CONSTRAINT purchased_event_tickets_payment_intent_id_key UNIQUE (payment_intent_id),
      DROP CONSTRAINT purchased_event_tickets_currency_check,
      ADD CONSTRAINT purchased_event_tickets_currency_check CHECK (currency IN ('GBP', 'NGN'));
  END IF;
END $$;
COMMIT;
