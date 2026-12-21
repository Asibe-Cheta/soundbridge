-- A paid ticket purchase is saved completely, once. DRAFT: not applied to the live database.
--
-- Before: one payment could hold only one ticket, and GHS tickets were refused, so buyers of two
-- or more tickets, or of any GHS ticket, were charged and got nothing. Apply BEFORE the app code:
-- the current code keeps working with these rules.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.purchased_event_tickets
  ADD COLUMN ticket_number INTEGER NOT NULL DEFAULT 1 CHECK (ticket_number > 0),
  DROP CONSTRAINT purchased_event_tickets_payment_intent_id_key,
  ADD CONSTRAINT purchased_event_tickets_payment_ticket_key UNIQUE (payment_intent_id, ticket_number),
  DROP CONSTRAINT purchased_event_tickets_currency_check,
  ADD CONSTRAINT purchased_event_tickets_currency_check CHECK (currency IN ('GBP', 'NGN', 'GHS'));

-- Until now any signed-in user could add a ticket for themselves without paying.
DROP POLICY IF EXISTS "Authenticated users can create ticket purchases" ON public.purchased_event_tickets;
REVOKE INSERT ON public.purchased_event_tickets FROM PUBLIC, anon, authenticated;

-- Tickets, fee record, wallet credit and counts in one transaction. Repeating it changes nothing
-- and returns the same tickets. Amounts are in the smallest unit of their currency.
-- p_ticket_*: what the ticket was priced at. p_charged_*: what the card was charged.
CREATE FUNCTION public.finalize_ticket_purchase(
  p_payment_id TEXT, p_event_id UUID, p_buyer_id UUID, p_quantity INTEGER,
  p_ticket_total_minor INTEGER, p_ticket_currency TEXT,
  p_charged_minor INTEGER, p_charged_currency TEXT,
  p_fee_percent NUMERIC, p_credit_wallet BOOLEAN,
  p_tier_id UUID DEFAULT NULL, p_used_discount BOOLEAN DEFAULT false, p_payment_method_type TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_created BOOLEAN := false;
  v_event events%ROWTYPE;
  v_ticket_fee INTEGER := ROUND(p_ticket_total_minor * p_fee_percent / 100);
  v_charged_fee INTEGER := ROUND(p_charged_minor * p_fee_percent / 100);
  v_price INTEGER;
  v_fee INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ticket:' || p_payment_id, 0));

  IF NOT EXISTS (SELECT 1 FROM purchased_event_tickets WHERE payment_intent_id = p_payment_id) THEN
    IF p_quantity < 1 OR p_ticket_total_minor < p_quantity OR p_charged_minor < 1 THEN
      RAISE EXCEPTION 'invalid ticket purchase %', p_payment_id;
    END IF;
    SELECT * INTO v_event FROM events WHERE id = p_event_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'event % not found for %', p_event_id, p_payment_id; END IF;

    FOR i IN 1..p_quantity LOOP
      -- Leftover pennies go on the first tickets, so the tickets always add up to the total.
      v_price := p_ticket_total_minor / p_quantity + (i <= p_ticket_total_minor % p_quantity)::INTEGER;
      v_fee := v_ticket_fee / p_quantity + (i <= v_ticket_fee % p_quantity)::INTEGER;
      INSERT INTO purchased_event_tickets (event_id, user_id, ticket_code, ticket_number, quantity, amount_paid, currency,
        payment_intent_id, status, platform_fee_amount, organizer_amount, payment_method_type, tier_id)
      VALUES (p_event_id, p_buyer_id, generate_event_ticket_code(), i, 1, v_price / 100.0, upper(p_ticket_currency),
        p_payment_id, 'active', v_fee / 100.0, (v_price - v_fee) / 100.0, p_payment_method_type, p_tier_id);
    END LOOP;

    PERFORM insert_platform_revenue(
      p_charge_type => 'event_ticket',
      p_gross_amount => p_charged_minor,
      p_platform_fee_amount => v_charged_fee,
      p_platform_fee_percent => p_fee_percent,
      p_creator_payout_amount => p_charged_minor - v_charged_fee,
      p_stripe_payment_intent_id => p_payment_id,
      p_reference_id => p_event_id::TEXT,
      p_creator_user_id => v_event.creator_id,
      p_currency => upper(p_charged_currency),
      p_payment_method_type => p_payment_method_type
    );

    -- Only when Stripe did not already pay the organiser.
    IF p_credit_wallet THEN
      PERFORM add_wallet_transaction(
        user_uuid => v_event.creator_id,
        transaction_type => 'ticket_sale',
        amount => (p_charged_minor - v_charged_fee) / 100.0,
        description => 'Ticket sale: ' || v_event.title,
        reference_id => p_payment_id,
        metadata => jsonb_build_object('event_id', p_event_id, 'quantity', p_quantity,
          'display_currency', p_ticket_currency, 'display_amount', p_ticket_total_minor / 100.0),
        p_currency => p_charged_currency,
        p_stripe_payment_intent_id => p_payment_id
      );
    END IF;

    UPDATE events SET current_attendees = COALESCE(current_attendees, 0) + p_quantity WHERE id = p_event_id;
    -- Counts every ticket sold, even past the limit: the buyer has already paid.
    UPDATE event_ticket_tiers SET quantity_sold = quantity_sold + p_quantity,
      discount_quantity_used = discount_quantity_used + CASE WHEN p_used_discount THEN p_quantity ELSE 0 END, updated_at = now()
    WHERE id = p_tier_id;
    v_created := true;
  END IF;

  RETURN jsonb_build_object('created', v_created, 'tickets', (
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.ticket_number) FROM purchased_event_tickets t WHERE t.payment_intent_id = p_payment_id));
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_ticket_purchase(TEXT, UUID, UUID, INTEGER, INTEGER, TEXT, INTEGER, TEXT, NUMERIC, BOOLEAN, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_ticket_purchase(TEXT, UUID, UUID, INTEGER, INTEGER, TEXT, INTEGER, TEXT, NUMERIC, BOOLEAN, UUID, BOOLEAN, TEXT) TO service_role;

COMMIT;
