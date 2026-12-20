-- Refunds and disputes take money back from wallets. Applied live 2026-12-20.
--
-- One row per refund or dispute id. settle_payment_reversals compares what SHOULD have been
-- taken back for a payment with what the ledger says HAS been taken back, and posts only the
-- difference. Repeating an event, or receiving events out of order, therefore changes nothing.
-- A wallet may go below zero: that is the amount owed, and new earnings repay it first.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.payment_reversals (
  id TEXT PRIMARY KEY,                       -- Stripe refund (re_) or dispute (du_) id
  payment_id TEXT NOT NULL,                  -- Stripe PaymentIntent id
  kind TEXT NOT NULL CHECK (kind IN ('refund', 'dispute')),
  -- open: refund pending or dispute undecided. final: refunded or lost. returned: refund failed or dispute won.
  state TEXT NOT NULL CHECK (state IN ('open', 'final', 'returned')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  gross_minor INTEGER NOT NULL CHECK (gross_minor > 0),
  currency TEXT NOT NULL,
  provider_fee_minor INTEGER NOT NULL DEFAULT 0,  -- dispute fee, paid by SoundBridge, in our Stripe account's currency
  paid_directly BOOLEAN NOT NULL DEFAULT false,   -- creator was paid by Stripe Connect, not the wallet
  transfer_reversed BOOLEAN NOT NULL DEFAULT false,
  creator_id UUID,
  wallet_currency TEXT,
  balance_after NUMERIC(10,2),
  needs_attention TEXT[] NOT NULL DEFAULT '{}',
  handled_at TIMESTAMPTZ,                    -- an admin dealt with needs_attention
  handled_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payment_reversals_payment ON public.payment_reversals (payment_id);
ALTER TABLE public.payment_reversals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_reversals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.payment_reversals TO service_role;

-- Caller must hold the payment's advisory lock. p_cause is the reversal row that triggered this.
CREATE FUNCTION public.settle_payment_reversals(p_payment_id TEXT, p_cause TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_row payment_reversals%ROWTYPE;
  v_ref TEXT;
  v_share NUMERIC;
  v_credit wallet_transactions%ROWTYPE;
  v_delta NUMERIC(10,2) := 0;
  v_balance NUMERIC(10,2);
  v_revenue platform_revenue%ROWTYPE;
  v_gross INTEGER;
  v_fee INTEGER;
  v_gift gift_bundle_transactions%ROWTYPE;
  v_gift_delta INTEGER := 0;
  v_gift_taken INTEGER;
  v_gift_balance INTEGER;
  v_attention TEXT[] := '{}';
  v_money TEXT;
BEGIN
  SELECT * INTO v_row FROM payment_reversals WHERE id = p_cause;
  v_ref := v_row.id || ':' || v_row.state;

  -- How much of the payment is currently taken back. Never more than all of it, so a refund
  -- and a dispute on the same payment cannot take the money twice.
  SELECT LEAST(COALESCE(SUM(amount_minor), 0)::NUMERIC / v_row.gross_minor, 1) INTO v_share
  FROM payment_reversals WHERE payment_id = p_payment_id AND state <> 'returned';

  -- 1. The creator's wallet. Gigs may be stored under the project id.
  SELECT * INTO v_credit FROM wallet_transactions w
  WHERE w.amount > 0
    AND w.transaction_type IN ('tip_received', 'gig_payment', 'content_sale', 'ticket_sale')
    AND (w.stripe_payment_intent_id = p_payment_id OR w.reference_id = p_payment_id
      OR (w.transaction_type = 'gig_payment' AND w.reference_id IN (
        SELECT p.id::TEXT FROM opportunity_projects p WHERE p.stripe_payment_intent_id = p_payment_id)))
  LIMIT 1;

  IF v_credit.id IS NOT NULL THEN
    -- Includes refunds written before this table existed (those carry the payment id itself).
    SELECT -ROUND(v_credit.amount * v_share, 2) - COALESCE(SUM(w.amount), 0) INTO v_delta
    FROM wallet_transactions w
    WHERE w.user_id = v_credit.user_id AND w.transaction_type IN ('refund', 'gig_refund')
      AND (w.stripe_payment_intent_id = p_payment_id OR w.metadata->>'reversed_payment_id' = p_payment_id
        OR (w.transaction_type = 'gig_refund' AND w.reference_id = v_credit.reference_id));

    IF v_delta <> 0 THEN
      -- No payment id in the last argument: add_wallet_transaction allows one 'refund' per
      -- payment id, which would silently drop a second partial refund.
      PERFORM add_wallet_transaction(
        user_uuid => v_credit.user_id,
        transaction_type => 'refund',
        amount => v_delta,
        description => CASE
          WHEN v_delta > 0 AND v_row.kind = 'dispute' THEN 'Dispute won: money returned'
          WHEN v_delta > 0 THEN 'Refund cancelled: money returned'
          WHEN v_row.kind = 'dispute' THEN 'On hold: payment disputed by the payer''s bank'
          ELSE 'Refund to payer' END,
        reference_id => v_ref,
        metadata => jsonb_build_object('reversed_payment_id', p_payment_id, 'reversal_id', v_row.id, 'kind', v_row.kind),
        p_currency => v_credit.currency,
        p_stripe_payment_intent_id => NULL
      );
    END IF;
    SELECT balance INTO v_balance FROM user_wallets WHERE id = v_credit.wallet_id;
    IF v_balance < 0 THEN v_attention := v_attention || 'wallet_below_zero'::TEXT; END IF;
    IF v_balance < (SELECT SUM(r.amount) FROM payout_requests r WHERE r.creator_id = v_credit.user_id
        AND r.currency = v_credit.currency AND r.status IN ('pending', 'approved', 'processing')) THEN
      v_attention := v_attention || 'waiting_payout_not_covered'::TEXT;
    END IF;
  END IF;
  IF v_row.paid_directly AND NOT v_row.transfer_reversed AND v_row.state = 'final' THEN
    v_attention := v_attention || 'reverse_the_stripe_transfer'::TEXT;
  END IF;

  -- 2. SoundBridge's fee record: the same share of gross, fee and payout is reversed.
  SELECT * INTO v_revenue FROM platform_revenue
  WHERE stripe_payment_intent_id = p_payment_id AND gross_amount > 0 LIMIT 1;
  IF v_revenue.id IS NOT NULL THEN
    SELECT -ROUND(v_revenue.gross_amount * v_share)::INTEGER - COALESCE(SUM(p.gross_amount), 0)::INTEGER,
           -ROUND(v_revenue.platform_fee_amount * v_share)::INTEGER - COALESCE(SUM(p.platform_fee_amount), 0)::INTEGER
    INTO v_gross, v_fee
    FROM platform_revenue p
    WHERE p.id <> v_revenue.id AND (p.reference_id = p_payment_id OR p.stripe_payment_intent_id IN (
      SELECT w.reference_id FROM wallet_transactions w
      WHERE w.transaction_type = 'refund' AND w.stripe_payment_intent_id = p_payment_id));
    IF v_gross <> 0 OR v_fee <> 0 THEN
      PERFORM insert_platform_revenue(
        p_charge_type => v_revenue.charge_type,
        p_gross_amount => v_gross,
        p_platform_fee_amount => v_fee,
        p_platform_fee_percent => v_revenue.platform_fee_percent,
        p_creator_payout_amount => v_gross - v_fee,
        p_stripe_payment_intent_id => v_ref,
        p_reference_id => p_payment_id,
        p_creator_user_id => v_revenue.creator_user_id,
        p_currency => v_revenue.currency,
        p_payment_method_type => v_revenue.payment_method_type
      );
    END IF;
  END IF;

  -- 3. A refunded Gift Bundle top-up: take back what the fan has not spent yet. Tips already
  -- paid from it stay with the creators.
  SELECT * INTO v_gift FROM gift_bundle_transactions
  WHERE type = 'credit' AND reference_type = 'stripe_payment_intent' AND reference_id = p_payment_id LIMIT 1;
  IF v_gift.id IS NOT NULL THEN
    SELECT balance INTO v_gift_balance FROM gift_bundle_balances WHERE user_id = v_gift.user_id FOR UPDATE;
    SELECT COALESCE(SUM(CASE type WHEN 'debit' THEN amount ELSE -amount END), 0) INTO v_gift_taken
    FROM gift_bundle_transactions
    WHERE user_id = v_gift.user_id AND reference_type = 'top_up_refund:' || p_payment_id;
    v_gift_delta := ROUND(v_gift.amount * v_share)::INTEGER - v_gift_taken;
    IF v_gift_delta > v_gift_balance THEN
      v_attention := v_attention || 'gift_bundle_already_spent'::TEXT;
      v_gift_delta := v_gift_balance;
    END IF;
    IF v_gift_delta <> 0 THEN
      UPDATE gift_bundle_balances SET balance = balance - v_gift_delta, updated_at = now() WHERE user_id = v_gift.user_id;
      INSERT INTO gift_bundle_transactions (user_id, type, amount, currency, reference_type, reference_id)
      VALUES (v_gift.user_id, CASE WHEN v_gift_delta > 0 THEN 'debit' ELSE 'credit' END, ABS(v_gift_delta),
        v_gift.currency, 'top_up_refund:' || p_payment_id, v_ref);
    END IF;
  END IF;

  IF v_credit.id IS NULL AND v_gift.id IS NULL AND NOT v_row.paid_directly THEN
    v_attention := v_attention || 'no_wallet_credit_found'::TEXT;
  END IF;

  IF v_row.state = 'returned' AND EXISTS (
      SELECT 1 FROM content_purchases WHERE transaction_id = p_payment_id AND status = 'refunded') THEN
    v_attention := v_attention || 'give_buyer_access_back'::TEXT;
  END IF;

  UPDATE payment_reversals SET creator_id = v_credit.user_id, wallet_currency = v_credit.currency,
    balance_after = v_balance, needs_attention = v_attention, updated_at = now(),
    -- Something new to look at puts it back on the admin list; a repeated event does not.
    handled_at = CASE WHEN v_attention <@ needs_attention THEN handled_at END
  WHERE id = p_cause;

  -- 4. Tell the creator, without naming the payer.
  IF v_delta <> 0 THEN
    v_money := v_credit.currency || ' ' || to_char(ABS(v_delta), 'FM999990.00');
    INSERT INTO notifications (user_id, type, title, body, dedupe_key)
    SELECT v_credit.user_id, 'system',
      CASE WHEN v_delta > 0 THEN 'Money returned to your wallet'
           WHEN v_row.kind = 'dispute' THEN 'A payment is being disputed'
           ELSE 'A payment was refunded' END,
      CASE WHEN v_delta > 0 THEN v_money || ' is back in your wallet.'
           WHEN v_row.kind = 'dispute' THEN v_money || ' is on hold while the payer''s bank decides. If we win, it returns to your wallet.'
           ELSE v_money || ' was taken from your wallet because the payer was refunded.' END
        || CASE WHEN v_balance < 0 THEN ' Your balance is below zero, so new earnings will cover it first.' ELSE '' END,
      'reversal:' || v_ref
    WHERE EXISTS (SELECT 1 FROM profiles WHERE id = v_credit.user_id)
    ON CONFLICT (user_id, dedupe_key) DO NOTHING;
  END IF;
END;
$$;

CREATE FUNCTION public.record_payment_reversal(
  p_id TEXT, p_payment_id TEXT, p_kind TEXT, p_state TEXT,
  p_amount_minor INTEGER, p_gross_minor INTEGER, p_currency TEXT,
  p_provider_fee_minor INTEGER DEFAULT 0, p_paid_directly BOOLEAN DEFAULT false, p_transfer_reversed BOOLEAN DEFAULT false
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_row payment_reversals%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('reversal:' || p_payment_id, 0));

  INSERT INTO payment_reversals AS r (id, payment_id, kind, state, amount_minor, gross_minor, currency,
    provider_fee_minor, paid_directly, transfer_reversed)
  VALUES (p_id, p_payment_id, p_kind, p_state, p_amount_minor, p_gross_minor, upper(p_currency),
    p_provider_fee_minor, p_paid_directly, p_transfer_reversed)
  ON CONFLICT (id) DO UPDATE SET
    -- Only ever moves forward (open, final, returned), so a late or repeated event cannot undo a newer one.
    state = CASE WHEN array_position(ARRAY['open', 'final', 'returned'], EXCLUDED.state)
                    > array_position(ARRAY['open', 'final', 'returned'], r.state)
                 THEN EXCLUDED.state ELSE r.state END,
    provider_fee_minor = GREATEST(r.provider_fee_minor, EXCLUDED.provider_fee_minor),
    transfer_reversed = r.transfer_reversed OR EXCLUDED.transfer_reversed,
    updated_at = now();

  PERFORM settle_payment_reversals(p_payment_id, p_id);
  SELECT * INTO v_row FROM payment_reversals WHERE id = p_id;
  RETURN to_jsonb(v_row);
END;
$$;

-- The admin page. Counts and flags are worked out now, so a wallet that new earnings have
-- repaid, or a payout that is no longer waiting, drops off the list by itself.
CREATE FUNCTION public.admin_payment_reversals(p_view TEXT, p_limit INTEGER, p_offset INTEGER) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH r AS (
    SELECT p.*, w.balance AS balance_now, v.charge_type, COALESCE(p.creator_id, v.creator_user_id) AS who,
      (SELECT COALESCE(array_agg(f), '{}') FROM unnest(p.needs_attention) f
       WHERE NOT (f = 'wallet_below_zero' AND w.balance >= 0)
         AND NOT (f = 'waiting_payout_not_covered' AND w.balance >= COALESCE((
           SELECT SUM(q.amount) FROM payout_requests q WHERE q.creator_id = p.creator_id
             AND q.currency = p.wallet_currency AND q.status IN ('pending', 'approved', 'processing')), 0))) AS attention
    FROM payment_reversals p
    LEFT JOIN user_wallets w ON w.user_id = p.creator_id AND w.currency = p.wallet_currency
    LEFT JOIN LATERAL (SELECT charge_type, creator_user_id FROM platform_revenue
      WHERE stripe_payment_intent_id = p.payment_id AND gross_amount > 0 LIMIT 1) v ON true
  ), picked AS (
    SELECT * FROM r WHERE CASE p_view
      WHEN 'attention' THEN attention <> '{}' AND handled_at IS NULL
      WHEN 'held' THEN kind = 'dispute' AND state = 'open'
      ELSE true END
  )
  SELECT jsonb_build_object(
    'attention', (SELECT count(*) FROM r WHERE attention <> '{}' AND handled_at IS NULL),
    'held', (SELECT count(*) FROM r WHERE kind = 'dispute' AND state = 'open'),
    'below_zero', (SELECT COALESCE(jsonb_agg(x), '[]') FROM (
      SELECT currency, count(*) AS wallets, -SUM(balance) AS owed FROM user_wallets WHERE balance < 0 GROUP BY currency ORDER BY currency) x),
    'total', (SELECT count(*) FROM picked),
    'rows', (SELECT COALESCE(jsonb_agg(x ORDER BY x.created_at DESC, x.id), '[]') FROM (
      SELECT p.id, p.payment_id, p.kind, p.state, p.amount_minor, p.gross_minor, p.currency, p.provider_fee_minor, p.charge_type,
        p.wallet_currency, p.balance_now, p.attention, p.handled_at, p.created_at,
        (SELECT username FROM profiles WHERE id = p.who) AS creator,
        (SELECT COALESCE(SUM(t.amount), 0) FROM wallet_transactions t WHERE t.user_id = p.creator_id
          AND t.transaction_type = 'refund' AND t.metadata->>'reversal_id' = p.id) AS wallet_change
      FROM picked p ORDER BY p.created_at DESC, p.id LIMIT p_limit OFFSET p_offset) x)
  );
$$;

-- A refund can be recorded before the credit exists (a gig is paid out only on delivery, and
-- webhooks can arrive late). The credit is then taken back in the same transaction that adds it.
CREATE FUNCTION public.settle_reversals_for_new_credit() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  -- Read as JSON because the three tables have different columns.
  v_new JSONB := to_jsonb(NEW);
  v_payment_id TEXT := v_new->>'stripe_payment_intent_id';
  v_cause TEXT;
BEGIN
  IF TG_TABLE_NAME = 'gift_bundle_transactions' THEN
    v_payment_id := v_new->>'reference_id';
  ELSIF v_payment_id IS NULL AND v_new->>'transaction_type' = 'gig_payment' THEN
    SELECT stripe_payment_intent_id INTO v_payment_id FROM opportunity_projects WHERE id::TEXT = v_new->>'reference_id';
  END IF;
  IF v_payment_id IS NULL THEN RETURN NULL; END IF;

  -- Taken before looking, so a refund being recorded at this very moment is not missed.
  PERFORM pg_advisory_xact_lock(hashtextextended('reversal:' || v_payment_id, 0));
  SELECT id INTO v_cause FROM payment_reversals
  WHERE payment_id = v_payment_id AND state <> 'returned' ORDER BY created_at DESC, id LIMIT 1;
  IF v_cause IS NOT NULL THEN
    -- A problem here must never block the payment itself: flag it for a person instead.
    BEGIN
      PERFORM settle_payment_reversals(v_payment_id, v_cause);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'reversal % not settled: %', v_cause, SQLERRM;
      UPDATE payment_reversals SET needs_attention = ARRAY['not_settled'], updated_at = now() WHERE id = v_cause;
    END;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_settle_reversals_wallet AFTER INSERT ON public.wallet_transactions
  FOR EACH ROW WHEN (NEW.amount > 0 AND NEW.transaction_type IN ('tip_received', 'gig_payment', 'content_sale', 'ticket_sale'))
  EXECUTE FUNCTION public.settle_reversals_for_new_credit();
CREATE TRIGGER trg_settle_reversals_revenue AFTER INSERT ON public.platform_revenue
  FOR EACH ROW WHEN (NEW.gross_amount > 0 AND NEW.stripe_payment_intent_id NOT LIKE '%:returned')
  EXECUTE FUNCTION public.settle_reversals_for_new_credit();
CREATE TRIGGER trg_settle_reversals_gift AFTER INSERT ON public.gift_bundle_transactions
  FOR EACH ROW WHEN (NEW.type = 'credit' AND NEW.reference_type = 'stripe_payment_intent')
  EXECUTE FUNCTION public.settle_reversals_for_new_credit();

REVOKE ALL ON FUNCTION public.settle_payment_reversals(TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.settle_reversals_for_new_credit() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_payment_reversal(TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, INTEGER, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_payment_reversal(TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, INTEGER, BOOLEAN, BOOLEAN) TO service_role;
REVOKE ALL ON FUNCTION public.admin_payment_reversals(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_payment_reversals(TEXT, INTEGER, INTEGER) TO service_role;

COMMIT;
