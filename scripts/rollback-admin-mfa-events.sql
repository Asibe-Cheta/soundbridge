-- Undoes 20261224100000_admin_mfa_events.sql. Turn ADMIN_MFA_ENFORCED off and roll the code back FIRST:
-- with the switch on, the code needs this table. Only log rows are lost.
BEGIN;
DROP TABLE IF EXISTS public.admin_mfa_events;
COMMIT;
