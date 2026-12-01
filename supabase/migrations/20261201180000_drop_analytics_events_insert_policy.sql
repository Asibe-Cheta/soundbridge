-- Drops the authenticated-direct-insert RLS policy on analytics_events.
-- Confirmed (web + mobile) that nothing writes to this table directly from
-- a client session -- the only writer is POST /api/analytics/events, which
-- always uses the service role client. That route now also allow-lists
-- category/action, caps/sanitises label and properties, strips values that
-- look like an email or phone number, and rate-limits per user (see
-- src/lib/analytics-events-validation.ts and
-- src/lib/analytics-events-rate-limit.ts). The policy below let any
-- authenticated client bypass every one of those checks by inserting rows
-- straight into the table with their own Supabase session, so it is
-- strictly a liability now that nothing legitimate uses it.
--
-- After this runs, analytics_events has RLS enabled with zero policies:
-- unreadable and unwritable by anon or authenticated, service-role only
-- (matching the "service role only" posture already confirmed for reads).

DROP POLICY IF EXISTS "Users can insert their own analytics events" ON public.analytics_events;
