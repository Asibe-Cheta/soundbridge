-- Stores the human-readable list of what's still missing before a Stripe
-- Connect account can receive a payout, so the admin payouts list can show
-- "not ready: <reason>" without an extra live Stripe call per row.
ALTER TABLE public.creator_bank_accounts
  ADD COLUMN IF NOT EXISTS stripe_requirements_due TEXT[] DEFAULT '{}';
