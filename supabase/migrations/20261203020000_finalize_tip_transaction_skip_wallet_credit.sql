-- Fix: a destination-charged tip (creator has a connected Stripe account,
-- so SoundBridge sent application_fee_amount + transfer_data.destination on
-- the PaymentIntent) already pays the creator's 85% directly into their own
-- Stripe balance. finalize_tip_transaction credited the wallet for every
-- tip regardless, so that same money also became payable a second time via
-- the normal payout_request flow (Fincra, or the Stripe Connect transfer
-- rail) -- a real double-payment risk, not just a display bug. tickets
-- (confirm-ticket-purchase) and bookings already avoid this by skipping the
-- wallet credit when money already moved via Stripe; tips never did.
--
-- Adds p_skip_wallet_credit, defaulting to false so any other caller (there
-- is none today besides finalizeTipFromSucceededPaymentIntentInner, per this
-- function's own comment, but a default keeps the signature change
-- non-breaking regardless) keeps today's behavior unless it opts in.
-- platform_revenue is still recorded either way -- only the wallet credit
-- is conditional, since the creator's earnings and the platform's fee are
-- real facts regardless of which Stripe balance the money sits in.
--
-- The old 10-arg signature is dropped explicitly rather than left to
-- coexist as a second overload: this function is SECURITY DEFINER and
-- credits money, so having two live versions (one with the bug, one
-- without) that both still work is worse than a clean replacement -- the
-- one known caller is updated in this same change.

DROP FUNCTION IF EXISTS public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.finalize_tip_transaction(
  p_payment_intent_id TEXT,
  p_creator_id UUID,
  p_tipper_id UUID,
  p_amount NUMERIC,
  p_creator_earnings NUMERIC,
  p_platform_fee NUMERIC,
  p_currency TEXT DEFAULT 'USD',
  p_platform_fee_percent NUMERIC DEFAULT 15,
  p_payment_method_type TEXT DEFAULT NULL,
  p_tip_message TEXT DEFAULT NULL,
  p_skip_wallet_credit BOOLEAN DEFAULT FALSE
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tips_id UUID;
  v_tips_status TEXT;
  v_creator_tips_id UUID;
  v_platform_revenue_id UUID;
  v_wallet_tx_id UUID;
BEGIN
  -- Lock the tip row first. A concurrent second call for the same PI blocks
  -- here until the first transaction commits or rolls back.
  SELECT id, status INTO v_tips_id, v_tips_status
  FROM tips
  WHERE payment_intent_id = p_payment_intent_id
  FOR UPDATE;

  IF v_tips_id IS NULL THEN
    RAISE EXCEPTION 'finalize_tip_transaction: no tips row for payment_intent_id %', p_payment_intent_id;
  END IF;

  IF v_tips_status = 'completed' THEN
    SELECT wt.id INTO v_wallet_tx_id
    FROM wallet_transactions wt
    WHERE wt.transaction_type = 'tip_received'
      AND (wt.stripe_payment_intent_id = p_payment_intent_id OR wt.reference_id = p_payment_intent_id)
    LIMIT 1;
    RETURN jsonb_build_object(
      'already_completed', true,
      'tips_id', v_tips_id,
      'wallet_transaction_id', v_wallet_tx_id
    );
  END IF;

  UPDATE tips
  SET status = 'completed', completed_at = now()
  WHERE id = v_tips_id;

  UPDATE creator_tips
  SET status = 'completed'
  WHERE stripe_payment_intent_id = p_payment_intent_id
  RETURNING id INTO v_creator_tips_id;

  v_platform_revenue_id := insert_platform_revenue(
    p_charge_type => 'tip',
    p_gross_amount => ROUND(p_amount * 100)::INTEGER,
    p_platform_fee_amount => ROUND(p_platform_fee * 100)::INTEGER,
    p_platform_fee_percent => p_platform_fee_percent,
    p_creator_payout_amount => ROUND(p_creator_earnings * 100)::INTEGER,
    p_stripe_payment_intent_id => p_payment_intent_id,
    p_reference_id => p_payment_intent_id,
    p_creator_user_id => p_creator_id,
    p_currency => p_currency,
    p_payment_method_type => p_payment_method_type
  );

  IF NOT p_skip_wallet_credit THEN
    v_wallet_tx_id := add_wallet_transaction(
      user_uuid => p_creator_id,
      transaction_type => 'tip_received',
      amount => p_creator_earnings,
      description => CASE WHEN p_tip_message IS NOT NULL AND p_tip_message <> ''
                       THEN 'Tip received: ' || p_tip_message
                       ELSE 'Tip received' END,
      reference_id => p_payment_intent_id,
      metadata => jsonb_build_object(
        'tipper_id', p_tipper_id,
        'original_amount', p_amount,
        'creator_earnings', p_creator_earnings,
        'platform_fee', p_platform_fee
      ),
      p_currency => p_currency,
      p_stripe_payment_intent_id => p_payment_intent_id
    );
  ELSE
    v_wallet_tx_id := NULL;
  END IF;

  RETURN jsonb_build_object(
    'already_completed', false,
    'tips_id', v_tips_id,
    'creator_tips_id', v_creator_tips_id,
    'platform_revenue_id', v_platform_revenue_id,
    'wallet_transaction_id', v_wallet_tx_id,
    'wallet_credit_skipped', p_skip_wallet_credit
  );
END;
$$;

COMMENT ON FUNCTION public.finalize_tip_transaction IS
  'Atomically marks tips/creator_tips completed, records platform_revenue, and (unless p_skip_wallet_credit, used when the PaymentIntent was a destination charge and the creator was already paid directly by Stripe) credits the creator wallet, for one payment_intent_id. One transaction: any failure rolls back all of it. Locks the tips row first, so concurrent calls for the same payment intent serialize and the second is a no-op once the first commits. Called by finalizeTipFromSucceededPaymentIntentInner (shared by both Stripe webhooks, confirm-tip, and the reconciliation job) — never call directly without also updating that caller.';

-- SECURITY DEFINER + credits money: must NOT be callable by anon or
-- authenticated via the API (unlike add_wallet_transaction/insert_platform_revenue,
-- which this project grants to `authenticated` too — that pattern is not safe to
-- copy for a function that single-handedly completes a payment). PostgREST
-- would otherwise let any logged-in user ring up arbitrary wallet credits by
-- calling this directly with a made-up payment_intent_id and amount.
REVOKE ALL ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, BOOLEAN) FROM anon;
REVOKE ALL ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, BOOLEAN) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, BOOLEAN) TO service_role;
