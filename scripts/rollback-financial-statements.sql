-- Undo supabase/migrations/20261228180000_financial_statements.sql
-- Deletes the two new tables (and every row in them) and the new
-- platform_revenue column. Existing platform_revenue rows are not touched.

BEGIN;

DROP TABLE IF EXISTS public.operating_expenses;
DROP TABLE IF EXISTS public.subscription_revenue;
ALTER TABLE public.platform_revenue DROP COLUMN IF EXISTS processing_fee_amount;

COMMIT;
