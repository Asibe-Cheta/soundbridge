-- Atomic Request Room finalisation (SB-8). Applied to the live database 2026-12-20.
--
-- Today a Request Room payment is recorded in five separate steps (request row,
-- lead, session totals, wallet credit, platform revenue). If the wallet step
-- fails, the request row already exists, so every retry stops early and the
-- creator is never credited. The platform revenue step has never worked live:
-- platform_revenue's charge_type check does not allow 'request_room'
-- (20261109160000 is in the repo but was never applied).
--
-- One function now does it all in one transaction, using the same
-- add_wallet_transaction / insert_platform_revenue pair as tips and gigs.
-- Must be in place BEFORE the code that calls it is deployed.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.platform_revenue
  DROP CONSTRAINT IF EXISTS platform_revenue_charge_type_check;
ALTER TABLE public.platform_revenue
  ADD CONSTRAINT platform_revenue_charge_type_check
  CHECK (charge_type IN ('gig_payment', 'tip', 'event_ticket', 'audio_sale', 'album_sale', 'request_room'));

-- Backstops, independent of the lock inside the function. creator_id is part of
-- the request key because creators may write their own request rows: nobody can
-- block another creator's payment by inserting its payment id first.
CREATE UNIQUE INDEX IF NOT EXISTS idx_request_room_requests_payment_unique
  ON public.request_room_requests (creator_id, payment_intent_id)
  WHERE payment_intent_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_revenue_request_room_unique
  ON public.platform_revenue (stripe_payment_intent_id)
  WHERE charge_type = 'request_room';

CREATE OR REPLACE FUNCTION public.finalize_request_room_payment(
  p_payment_id TEXT,              -- Stripe PaymentIntent id, or PayPal capture id
  p_session_id UUID,
  p_creator_id UUID,
  p_song_request TEXT,
  p_tipper_name TEXT,
  p_gross_minor INTEGER,
  p_platform_fee_minor INTEGER,
  p_currency TEXT,
  p_platform_fee_percent NUMERIC,
  p_payment_method_type TEXT DEFAULT NULL,
  p_lead_email TEXT DEFAULT NULL  -- only passed when the fan gave consent
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_currency TEXT := upper(trim(p_currency));
  v_earnings_minor INTEGER := p_gross_minor - p_platform_fee_minor;
  v_gross NUMERIC := p_gross_minor / 100.0;
  v_earnings NUMERIC := (p_gross_minor - p_platform_fee_minor) / 100.0;
  v_session_creator UUID;
  v_session_found BOOLEAN;
  v_already_credited BOOLEAN;
  v_tx_id UUID;
  v_tx wallet_transactions%ROWTYPE;
  v_revenue_id UUID;
  v_revenue platform_revenue%ROWTYPE;
  v_request_id UUID;
BEGIN
  IF COALESCE(trim(p_payment_id), '') = '' OR p_session_id IS NULL OR p_creator_id IS NULL
     OR COALESCE(p_gross_minor, 0) <= 0 OR p_platform_fee_minor IS NULL
     OR p_platform_fee_minor < 0 OR p_platform_fee_minor >= p_gross_minor
     OR v_currency IS NULL OR v_currency !~ '^[A-Z]{3}$' THEN
    RAISE EXCEPTION 'finalize_request_room_payment: invalid input for %', p_payment_id;
  END IF;

  -- No row exists before payment (tips lock theirs), so lock on the payment id.
  -- A second call for the same payment waits here, then sees the first one's rows.
  PERFORM pg_advisory_xact_lock(hashtextextended('request_room:' || p_payment_id, 0));

  -- Locking the session stops two payments overwriting each other's totals.
  SELECT creator_id INTO v_session_creator
  FROM request_room_sessions WHERE id = p_session_id FOR UPDATE;
  v_session_found := FOUND;
  IF v_session_found AND v_session_creator <> p_creator_id THEN
    RAISE EXCEPTION 'finalize_request_room_payment: creator does not own session for %', p_payment_id;
  END IF;

  v_already_credited := EXISTS (
    SELECT 1 FROM wallet_transactions wt
    WHERE wt.transaction_type = 'tip_received'
      AND (wt.stripe_payment_intent_id = p_payment_id OR wt.reference_id = p_payment_id)
  );

  -- Same idempotent credit as tips and gigs: returns the existing row on a repeat.
  v_tx_id := add_wallet_transaction(
    user_uuid => p_creator_id,
    transaction_type => 'tip_received',
    amount => v_earnings,
    description => 'Request Room tip: ' || p_song_request,
    reference_id => p_payment_id,
    metadata => jsonb_build_object(
      'source', 'request_room',
      'session_id', p_session_id,
      'tipper_name', p_tipper_name,
      'gross_amount', v_gross,
      'platform_fee', p_platform_fee_minor / 100.0,
      'creator_earnings', v_earnings,
      'platform_fee_percent', p_platform_fee_percent
    ) || CASE WHEN p_payment_method_type = 'paypal'
           THEN '{"payment_method":"paypal"}'::jsonb ELSE '{}'::jsonb END,
    p_currency => v_currency,
    p_stripe_payment_intent_id => p_payment_id
  );
  SELECT * INTO v_tx FROM wallet_transactions WHERE id = v_tx_id;
  IF v_tx.amount IS DISTINCT FROM v_earnings::numeric(10,2) OR v_tx.currency IS DISTINCT FROM v_currency THEN
    RAISE EXCEPTION 'finalize_request_room_payment: % was already credited with a different amount or currency', p_payment_id;
  END IF;

  v_revenue_id := insert_platform_revenue(
    p_charge_type => 'request_room',
    p_gross_amount => p_gross_minor,
    p_platform_fee_amount => p_platform_fee_minor,
    p_platform_fee_percent => p_platform_fee_percent,
    p_creator_payout_amount => v_earnings_minor,
    p_stripe_payment_intent_id => p_payment_id,
    p_reference_id => p_payment_id,
    p_creator_user_id => p_creator_id,
    p_currency => v_currency,
    p_payment_method_type => p_payment_method_type
  );
  SELECT * INTO v_revenue FROM platform_revenue WHERE id = v_revenue_id;
  IF v_revenue.gross_amount IS DISTINCT FROM p_gross_minor
     OR v_revenue.platform_fee_amount IS DISTINCT FROM p_platform_fee_minor THEN
    RAISE EXCEPTION 'finalize_request_room_payment: % already has a different revenue row', p_payment_id;
  END IF;

  -- A creator can delete a session while a fan is paying. The money still counts,
  -- so only the song request is skipped in that case.
  IF v_session_found THEN
    INSERT INTO request_room_requests (
      session_id, creator_id, song_request, tipper_name, tip_amount,
      payment_intent_id, status, payment_method_type
    ) VALUES (
      p_session_id, p_creator_id, p_song_request, p_tipper_name, v_gross,
      p_payment_id, 'pending', p_payment_method_type
    )
    ON CONFLICT (creator_id, payment_intent_id) WHERE payment_intent_id IS NOT NULL DO NOTHING
    RETURNING id INTO v_request_id;

    -- Only when this call created the request, so totals count each payment once.
    IF v_request_id IS NOT NULL THEN
      UPDATE request_room_sessions
      SET total_tips_collected = COALESCE(total_tips_collected, 0) + v_gross,
          total_requests_received = COALESCE(total_requests_received, 0) + 1
      WHERE id = p_session_id;

      IF COALESCE(trim(p_lead_email), '') <> '' THEN
        INSERT INTO request_room_leads (
          session_id, creator_id, email, tip_amount, song_request, gdpr_consent, converted
        ) VALUES (
          p_session_id, p_creator_id, p_lead_email, v_gross, p_song_request, true, false
        );
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'already_credited', v_already_credited,
    'wallet_transaction_id', v_tx.id,
    'platform_revenue_id', v_revenue.id,
    'request_created', v_request_id IS NOT NULL,
    'session_missing', NOT v_session_found
  );
END;
$$;

COMMENT ON FUNCTION public.finalize_request_room_payment IS
  'Credits one Request Room payment exactly once: wallet credit, platform revenue, song request, session totals and lead in one transaction. Safe to repeat; a repeat also fills in anything an older partial attempt missed. Server only.';

-- Credits money, so never callable by signed-in or signed-out users.
REVOKE ALL ON FUNCTION public.finalize_request_room_payment(TEXT, UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_request_room_payment(TEXT, UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, TEXT, NUMERIC, TEXT, TEXT) TO service_role;

COMMIT;
