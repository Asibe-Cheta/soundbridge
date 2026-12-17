import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';

/**
 * /api/onboarding/upgrade-pro creates Stripe subscriptions with
 * payment_behavior 'default_incomplete'. Nothing may be granted until Stripe
 * says the money arrived. A subscription that is 'incomplete' (card needs 3DS,
 * declined, or not confirmed yet) grants nothing.
 */
export function isOnboardingSubscriptionPaid(input: {
  subscriptionStatus: string | null | undefined;
  invoiceStatus?: string | null;
  paymentIntentStatus?: string | null;
}): boolean {
  if (input.subscriptionStatus === 'active') return true;
  if (input.invoiceStatus === 'paid') return true;
  if (input.paymentIntentStatus === 'succeeded') return true;
  return false;
}

/** The user_subscriptions row for a PAID onboarding subscription. */
export function buildPaidOnboardingSubscriptionRow(subscription: Stripe.Subscription) {
  const md = (subscription.metadata ?? {}) as Record<string, string>;
  // Older Stripe API versions put the period on the subscription, newer ones on
  // each item; read whichever is present.
  const periods = subscription as unknown as {
    current_period_start?: number;
    current_period_end?: number;
    items?: { data?: { current_period_start?: number; current_period_end?: number }[] };
  };
  const startSec = periods.current_period_start ?? periods.items?.data?.[0]?.current_period_start;
  const endSec = periods.current_period_end ?? periods.items?.data?.[0]?.current_period_end;
  const start = new Date((startSec ?? Math.floor(Date.now() / 1000)) * 1000);
  const end = endSec ? new Date(endSec * 1000) : null;
  const guaranteeEnd = new Date(start);
  guaranteeEnd.setDate(guaranteeEnd.getDate() + 7);
  const customerId =
    typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id ?? null;

  return {
    user_id: md.userId,
    tier: 'pro',
    status: 'active',
    billing_cycle: md.period === 'annual' ? 'yearly' : 'monthly',
    subscription_platform: 'stripe',
    stripe_customer_id: customerId,
    stripe_subscription_id: subscription.id,
    subscription_price_id: subscription.items?.data?.[0]?.price?.id ?? null,
    subscription_start_date: start.toISOString(),
    subscription_renewal_date: end?.toISOString() ?? null,
    subscription_ends_at: end?.toISOString() ?? null,
    money_back_guarantee_end_date: guaranteeEnd.toISOString(),
    money_back_guarantee_eligible: true,
    updated_at: new Date().toISOString(),
  };
}

/**
 * Called from the signed Stripe webhook (invoice.payment_succeeded) when the
 * subscription is not in user_subscriptions yet, i.e. upgrade-pro returned
 * before payment completed. Grants Pro only for an onboarding subscription
 * that Stripe reports as active. Returns the user id it activated, or null.
 */
export async function activateOnboardingSubscriptionAfterPayment(
  stripe: Stripe,
  supabase: SupabaseClient,
  subscriptionId: string,
): Promise<string | null> {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const md = (subscription.metadata ?? {}) as Record<string, string>;
  if (md.source !== 'onboarding' || !md.userId) return null;
  if (!isOnboardingSubscriptionPaid({ subscriptionStatus: subscription.status })) return null;

  const { error } = await supabase
    .from('user_subscriptions')
    .upsert(buildPaidOnboardingSubscriptionRow(subscription), { onConflict: 'user_id', ignoreDuplicates: false });
  if (error) {
    console.error('[onboarding-subscription] activation upsert failed:', subscriptionId, error.message);
    return null;
  }
  return md.userId;
}
