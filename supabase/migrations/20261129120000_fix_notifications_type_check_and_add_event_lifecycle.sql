-- Two things in one migration:
--
-- 1. FIX A LIVE BUG: notifications_type_check is currently corrupted. Its
--    first array element is a double-quoted STRING containing the entire
--    original 55-value list (e.g. '"{follow,new_follower,...,event_attendance}"'),
--    which can never equal any real `type` value -- so all 55 of those
--    original types (follow, like, subscription, payout, track, moderation,
--    withdrawal, identity_verified, and ~45 others) are currently REJECTED
--    by this constraint. Confirmed directly via
--    `SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname =
--    'notifications_type_check'` -- not guessed. This migration properly
--    flattens that list back into real individual array elements.
--
-- 2. Adds the new types this migration was originally written for
--    (event_cancelled, event_postponed), plus values confirmed still live
--    via a full repo-wide scan of every `.from('notifications').insert(...)`
--    call (gig_accepted, gig_confirmed, gig_expired, gig_filled,
--    gig_starting_soon) and values confirmed live on the mobile side
--    (live_interest, community_update, distribution_live,
--    event_checkin_difficulty). upload_nudge was already present and
--    functional before this migration -- kept as-is.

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
    'milestone', 'venue_match', 'event_attendance', 'upload_nudge',
    'event_cancelled', 'event_postponed',
    'gig_accepted', 'gig_confirmed', 'gig_expired', 'gig_filled', 'gig_starting_soon',
    'live_interest', 'community_update', 'distribution_live', 'event_checkin_difficulty'
  ]::character varying[])
);
