-- Rollback for 20261203000000_gratitude_partnership_agreement_signatures.sql.
-- Drops the table entirely -- this is a brand new table with no prior state
-- to restore. Run only if the table needs to be removed before any rows
-- have been relied on (e.g. the agreement page is pulled before launch).

DROP TABLE IF EXISTS public.gratitude_partnership_agreement_signatures;
