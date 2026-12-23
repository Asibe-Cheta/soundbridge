-- SB-5: log of admin authenticator-code events, and the server's record of when each admin session
-- last entered a code (event = 'code_ok'). DRAFT: not applied to the live database.
-- Codes and secrets are never stored here. Only the server (service_role) can read or write it.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.admin_mfa_events (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  session_id UUID,
  action     TEXT NOT NULL CHECK (action ~ '^[a-z_]{1,40}$'),
  event      TEXT NOT NULL CHECK (event IN ('enrolled', 'factor_removed', 'code_ok', 'code_failed', 'step_up_required')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "Did this session enter a code in the last 10 minutes?" and "how many wrong codes lately?"
CREATE INDEX admin_mfa_events_user_event_time ON public.admin_mfa_events (user_id, event, created_at DESC);

ALTER TABLE public.admin_mfa_events ENABLE ROW LEVEL SECURITY;
-- No policies: nobody but the server may touch it. Grants are explicit (Supabase Data API rule).
REVOKE ALL ON public.admin_mfa_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.admin_mfa_events FROM service_role;
GRANT SELECT, INSERT ON public.admin_mfa_events TO service_role;
-- Add-only: the server can never edit or delete a log row.

COMMIT;
