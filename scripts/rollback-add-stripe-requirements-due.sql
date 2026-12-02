-- Rollback for 20261202110000_add_stripe_requirements_due.sql.
ALTER TABLE public.creator_bank_accounts
  DROP COLUMN IF EXISTS stripe_requirements_due;
