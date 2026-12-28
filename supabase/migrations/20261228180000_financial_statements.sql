-- Financial statements for the admin platform revenue page:
--   1. subscription_revenue: subscription payments (Stripe web, RevenueCat mobile).
--      100% SoundBridge revenue, so no creator split columns.
--   2. processing_fee_amount on platform_revenue and subscription_revenue:
--      the real Stripe fee, filled in by /api/cron/record-processing-fees.
--      Stored in the same currency as the row (converted with Stripe's own
--      exchange rate when Stripe settled in a different currency).
--      Historic rows stay NULL.
--   3. operating_expenses: costs entered by hand by an admin.
-- All amounts are integers in minor units (pence/cents).
-- Server-only: RLS on with no policies, and only service_role has grants.
-- Rollback: scripts/rollback-financial-statements.sql

BEGIN;

-- 1. Subscription revenue
CREATE TABLE public.subscription_revenue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL CHECK (source IN ('stripe_web', 'revenuecat_mobile')),
  gross_amount INTEGER NOT NULL CHECK (gross_amount >= 0),
  currency TEXT NOT NULL,
  -- No foreign key on purpose: a payment must still be recorded even if the
  -- account is later deleted or the store sends an id we cannot match.
  user_id UUID,
  subscription_tier TEXT,
  stripe_subscription_id TEXT,
  -- One row per paid Stripe invoice (renewals share a subscription id, so the
  -- invoice id is what keeps webhook retries from recording a payment twice).
  stripe_invoice_id TEXT UNIQUE,
  revenuecat_transaction_id TEXT UNIQUE,
  processing_fee_amount INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (source = 'stripe_web' AND stripe_invoice_id IS NOT NULL)
    OR (source = 'revenuecat_mobile' AND revenuecat_transaction_id IS NOT NULL)
  )
);

CREATE INDEX idx_subscription_revenue_created_at ON public.subscription_revenue(created_at);

COMMENT ON TABLE public.subscription_revenue IS
  'Subscription payments (Premium, Unlimited). All of it is SoundBridge revenue. Amounts in minor units.';

ALTER TABLE public.subscription_revenue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscription_revenue FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.subscription_revenue TO service_role;

-- 2. Processing fee on marketplace payments
ALTER TABLE public.platform_revenue
  ADD COLUMN processing_fee_amount INTEGER;

COMMENT ON COLUMN public.platform_revenue.processing_fee_amount IS
  'Stripe processing fee in minor units of this row''s currency. NULL for rows recorded before fee tracking started.';
COMMENT ON COLUMN public.subscription_revenue.processing_fee_amount IS
  'Stripe processing fee in minor units of this row''s currency. NULL for mobile store purchases and rows not yet looked up.';

-- 3. Operating expenses
CREATE TABLE public.operating_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL CHECK (category IN ('hosting', 'tools', 'marketing', 'legal', 'other')),
  description TEXT NOT NULL CHECK (char_length(description) BETWEEN 1 AND 500),
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  incurred_on DATE NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_operating_expenses_incurred_on ON public.operating_expenses(incurred_on);

COMMENT ON TABLE public.operating_expenses IS
  'Running costs entered by hand in the admin. Amounts in minor units.';

ALTER TABLE public.operating_expenses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.operating_expenses FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.operating_expenses TO service_role;

COMMIT;
