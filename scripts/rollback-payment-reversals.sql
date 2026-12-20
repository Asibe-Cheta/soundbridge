-- Undoes 20261221100000_payment_reversals.sql. Roll the app code back FIRST.
-- Wallet and revenue entries already posted stay: they are real money movements.
-- If any refund was recorded, the table is kept (renamed) as the record of what happened.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER IF EXISTS trg_settle_reversals_wallet ON public.wallet_transactions;
DROP TRIGGER IF EXISTS trg_settle_reversals_revenue ON public.platform_revenue;
DROP TRIGGER IF EXISTS trg_settle_reversals_gift ON public.gift_bundle_transactions;
DROP FUNCTION IF EXISTS public.settle_reversals_for_new_credit();
DROP FUNCTION IF EXISTS public.admin_payment_reversals(TEXT, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.record_payment_reversal(TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, TEXT, INTEGER, BOOLEAN, BOOLEAN);
DROP FUNCTION IF EXISTS public.settle_payment_reversals(TEXT, TEXT);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.payment_reversals) THEN
    EXECUTE format('ALTER TABLE public.payment_reversals RENAME TO payment_reversals_kept_%s', to_char(now(), 'YYYYMMDDHH24MISS'));
  ELSE
    DROP TABLE public.payment_reversals;
  END IF;
END $$;
COMMIT;
