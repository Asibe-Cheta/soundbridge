-- Rollback for supabase/migrations/20261129120000_fix_notifications_type_check_and_add_event_lifecycle.sql
--
-- This restores the CORRECT 56-value list (the properly-flattened original
-- types, which the live constraint was silently rejecting, plus upload_nudge
-- which was already live) -- i.e. it undoes only this migration's 11
-- additions (event_cancelled, event_postponed, gig_accepted, gig_confirmed,
-- gig_expired, gig_filled, gig_starting_soon, live_interest,
-- community_update, distribution_live, event_checkin_difficulty).
--
-- It deliberately does NOT restore the broken array-nesting bug this
-- migration fixed -- there is never a reason to reintroduce a constraint
-- that silently rejects 55 legitimate notification types.

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK (
  (type)::text = ANY (ARRAY[
    'follow', 'new_follower', 'like', 'comment', 'event', 'collaboration',
    'collaboration_request', 'collaboration_accepted', 'collaboration_declined',
    'collaboration_confirmed', 'tip', 'message', 'system', 'content_purchase',
    'connection_request', 'connection_accepted', 'subscription', 'payout', 'moderation',
    'live_session', 'track', 'track_approved', 'track_featured', 'withdrawal',
    'event_reminder', 'creator_post', 'creator_goal', 'share', 'repost', 'post_reaction',
    'post_comment', 'comment_reply', 'opportunity_interest', 'opportunity_project_agreement',
    'opportunity_project_payment_required', 'opportunity_project_active',
    'opportunity_project_delivered', 'opportunity_project_completed',
    'opportunity_review_prompt', 'opportunity_project_declined',
    'opportunity_project_disputed', 'opportunity_expiring_no_interest',
    'opportunity_expiring_with_interest', 'opportunity_agreement_received',
    'identity_verified', 'verification_declined', 'live_interest_threshold', 'campaign',
    'ticket_sold', 'event_announcement', 'event_reminder_48h', 'event_reminder_day_of',
    'milestone', 'venue_match', 'event_attendance', 'upload_nudge'
  ]::character varying[])
);
