-- Rollback for 20261201180000_drop_analytics_events_insert_policy.sql.
-- Restores the original authenticated-direct-insert policy on
-- analytics_events, exactly as created in 20261022120000_analytics_events.sql.

CREATE POLICY "Users can insert their own analytics events"
  ON public.analytics_events FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);
