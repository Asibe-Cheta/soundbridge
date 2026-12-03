-- Rollback for 20261203010000_agreement_payment_details.sql.
-- Drops the table entirely -- this is a brand new table with no prior state
-- to restore.

DROP TABLE IF EXISTS public.agreement_payment_details;
