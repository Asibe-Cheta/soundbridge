-- Rollback for 20261203020000_finalize_tip_transaction_skip_wallet_credit.sql.
-- Restores finalize_tip_transaction to its prior 10-argument signature and
-- body (always credits the wallet). Drops the 11-arg version first.
--
-- WARNING: rolling this back reintroduces the double-credit bug for
-- destination-charged tips. Only run this if the code change in
-- src/lib/tip-payment-intent-webhook.ts (which now always passes
-- p_skip_wallet_credit) is rolled back in the same deploy -- otherwise the
-- application will call a function signature that no longer exists.

DROP FUNCTION IF EXISTS public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, BOOLEAN);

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
  p_tip_message TEXT DEFAULT NULL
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

  RETURN jsonb_build_object(
    'already_completed', false,
    'tips_id', v_tips_id,
    'creator_tips_id', v_creator_tips_id,
    'platform_revenue_id', v_platform_revenue_id,
    'wallet_transaction_id', v_wallet_tx_id
  );
END;
$$;

COMMENT ON FUNCTION public.finalize_tip_transaction IS
  'Atomically marks tips/creator_tips completed, records platform_revenue, and credits the creator wallet for one payment_intent_id. One transaction: any failure rolls back all of it. Locks the tips row first, so concurrent calls for the same payment intent serialize and the second is a no-op once the first commits. Called by finalizeTipFromSucceededPaymentIntentInner (shared by both Stripe webhooks, confirm-tip, and the reconciliation job) — never call directly without also updating that caller.';

REVOKE ALL ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_tip_transaction(TEXT, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT) TO service_role;
