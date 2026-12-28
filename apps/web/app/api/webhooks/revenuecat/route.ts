/**
 * POST /api/webhooks/revenuecat
 * The RevenueCat webhook endpoint (configure THIS URL in the RevenueCat dashboard).
 *
 * - Fails closed: 401 unless REVENUECAT_WEBHOOK_AUTHORIZATION is set and the
 *   Authorization header matches it.
 * - Purchase-type events set tier, status=active, period dates and
 *   revenuecat_customer_id (so the dashboard can tell a paid row from a grant,
 *   and a later EXPIRATION can actually downgrade it).
 * - CANCELLATION only turns off auto-renew: access is kept until EXPIRATION.
 * - EXPIRATION downgrades to free unless RevenueCat still shows a paid
 *   entitlement or the user holds a recorded manual grant.
 * - Safe to receive the same event twice (this endpoint AND the legacy RevenueCat
 *   branch of /api/webhooks/subscription): dates come from the event, the
 *   downgrade is a conditional claim, and conversions are idempotent and owned here.
 * Do not send duplicate email if /api/subscriptions/sync-revenuecat ran within last 60 seconds.
 * @see WEB_TEAM_SUBSCRIPTION_UPGRADE_EMAIL.md
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { SubscriptionEmailService } from '@/src/services/SubscriptionEmailService';
import { SendGridService } from '@/src/lib/sendgrid-service';
import {
  isUpgrade,
  getPlanPriceLabel,
  getPlanFeatures,
  type SubscriptionTier,
} from '@/src/lib/subscription-plan-email';
import { hasRecordedManualGrant } from '@/src/lib/revenuecat-entitlements';
import {
  expireSubscriptionProfile,
  isStaleRevenueCatActivation,
  recordRevenueCatPurchaseConversions,
} from '@/src/lib/revenuecat-profile-transitions';
import {
  getRevenueCatWebhookSecret,
  isRevenueCatWebhookAuthorized,
} from '@/src/lib/revenuecat-webhook-auth';
import { msToIso, planRevenueCatWebhookAction, productIdToPeriod } from '@/src/lib/revenuecat-webhook-plan';
import { recordRevenueCatSubscriptionRevenue } from '@/src/lib/subscription-revenue';

const MANAGE_URL = 'https://soundbridge.live/settings/billing';
const DUPLICATE_EMAIL_WINDOW_MS = 60 * 1000; // 60 seconds

function normalizeTier(value: string): SubscriptionTier {
  const s = String(value || 'free').toLowerCase();
  if (s === 'unlimited') return 'unlimited';
  if (s === 'premium') return 'premium';
  return 'free';
}

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  if (!isRevenueCatWebhookAuthorized(authHeader, getRevenueCatWebhookSecret())) {
    if (!getRevenueCatWebhookSecret()) {
      console.error('[webhooks/revenuecat] REVENUECAT_WEBHOOK_AUTHORIZATION not set; rejecting');
    }
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const event = body.event ?? body;
    const eventType = String(event.type ?? event.event_type ?? '');
    const appUserId = event.app_user_id ?? event.original_app_user_id;

    if (!appUserId) {
      return NextResponse.json({ error: 'Missing app_user_id' }, { status: 400 });
    }

    const action = planRevenueCatWebhookAction({
      type: eventType,
      product_id: event.product_id,
      new_product_id: event.new_product_id,
    });
    if (action.kind === 'ignore') {
      console.log('[webhooks/revenuecat] Ignored:', appUserId, action.reason);
      return NextResponse.json({ received: true, ignored: action.reason });
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Income Statement only: records paid INITIAL_PURCHASE and RENEWAL events in
    // subscription_revenue. Never throws and changes no subscription status.
    await recordRevenueCatSubscriptionRevenue(supabase, event, action.kind === 'activate' ? action.tier : null);

    const { data: profile, error: fetchError } = await supabase
      .from('profiles')
      .select('id, subscription_tier, updated_at')
      .eq('id', appUserId)
      .single();

    if (fetchError || !profile) {
      console.error('[webhooks/revenuecat] Profile not found for app_user_id:', appUserId, fetchError);
      return NextResponse.json({ received: true });
    }

    const nowIso = new Date().toISOString();
    const expiresAt = msToIso(event.expiration_at_ms);

    if (action.kind === 'cancel') {
      if (await hasRecordedManualGrant(supabase, appUserId)) {
        // Don't overwrite a recorded grant's end date with the store expiry.
        return NextResponse.json({ received: true, skipped: 'recorded_manual_grant' });
      }
      // Auto-renew off. Keep tier; record the cancel and the date access runs to.
      const { error } = await supabase
        .from('profiles')
        .update({
          subscription_status: 'cancelled',
          subscription_cancel_date: nowIso,
          ...(expiresAt ? { subscription_period_end: expiresAt, subscription_renewal_date: expiresAt } : {}),
          updated_at: nowIso,
        })
        .eq('id', appUserId);
      if (error) console.error('[webhooks/revenuecat] Error recording cancellation:', error);
      return NextResponse.json({ received: true, action: 'cancelled_access_kept_until_expiry' });
    }

    if (action.kind === 'expire') {
      try {
        const outcome = await expireSubscriptionProfile(supabase, appUserId);
        console.log('[webhooks/revenuecat] EXPIRATION:', appUserId, outcome);
        return NextResponse.json({ received: true, action: outcome });
      } catch (error) {
        console.error('[webhooks/revenuecat] Error expiring profile:', error);
        return NextResponse.json({ received: true });
      }
    }

    // action.kind === 'activate'
    if (isStaleRevenueCatActivation(event.expiration_at_ms)) {
      // Late retry / out-of-order delivery: never re-grant a period that has already ended.
      console.log('[webhooks/revenuecat] Stale activation ignored:', appUserId, eventType);
      return NextResponse.json({ received: true, ignored: 'stale_activation' });
    }
    const isPaidPurchase = eventType.toUpperCase() !== 'TEMPORARY_ENTITLEMENT_GRANT';
    const activePeriod = productIdToPeriod(
      eventType.toUpperCase() === 'PRODUCT_CHANGE'
        ? event.new_product_id ?? event.product_id
        : event.product_id ?? event.new_product_id
    );
    const newTier = action.tier;
    const previousTier = normalizeTier(profile.subscription_tier ?? 'free');
    const updatedAt = profile.updated_at ? new Date(profile.updated_at).getTime() : 0;
    const withinDuplicateWindow = Date.now() - updatedAt < DUPLICATE_EMAIL_WINDOW_MS;

    if (await hasRecordedManualGrant(supabase, appUserId)) {
      // Keep the recorded grant's tier and dates; just remember the RevenueCat customer.
      await supabase
        .from('profiles')
        .update({ revenuecat_customer_id: String(appUserId), updated_at: nowIso })
        .eq('id', appUserId);
      console.log('[webhooks/revenuecat] Recorded manual grant kept; stamped revenuecat_customer_id:', appUserId);
      if (isPaidPurchase) await recordRevenueCatPurchaseConversions(supabase, appUserId, newTier);
      return NextResponse.json({ received: true, skipped: 'recorded_manual_grant' });
    }

    const { error: updateError } = await supabase
      .from('profiles')
      .update({
        subscription_tier: newTier,
        subscription_status: 'active',
        revenuecat_customer_id: String(appUserId),
        ...(activePeriod ? { subscription_period: activePeriod } : {}),
        ...(msToIso(event.purchased_at_ms) ? { subscription_start_date: msToIso(event.purchased_at_ms) } : {}),
        subscription_period_end: expiresAt,
        subscription_renewal_date: expiresAt,
        updated_at: nowIso,
      })
      .eq('id', appUserId);

    if (updateError) {
      console.error('[webhooks/revenuecat] Error updating profile:', updateError);
      return NextResponse.json({ received: true }, { status: 200 });
    }

    if (isPaidPurchase) await recordRevenueCatPurchaseConversions(supabase, appUserId, newTier);

    // Send upgrade email only when tier went up and not within 60s of last update (avoid duplicate with sync-revenuecat)
    if (isUpgrade(previousTier, newTier) && !withinDuplicateWindow) {
      const userInfo = await SubscriptionEmailService.getUserInfo(appUserId);
      if (userInfo?.email) {
        const productId = String(event.new_product_id ?? event.product_id ?? '');
        const activeSubscriptions = event.period_type === 'NORMAL' ? ['monthly'] : [];
        if (productId.toLowerCase().includes('annual')) activeSubscriptions.push('annual');
        const planPrice = getPlanPriceLabel(newTier, activeSubscriptions);
        const planFeatures = getPlanFeatures(newTier);
        await SendGridService.sendSubscriptionUpgradeEmail({
          to: userInfo.email,
          plan_name: newTier === 'premium' ? 'Premium' : 'Unlimited',
          plan_price: planPrice,
          plan_features: planFeatures,
          manage_url: MANAGE_URL,
        });
      }
    }

    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error('[webhooks/revenuecat] Error:', err);
    return NextResponse.json({ received: true }, { status: 200 });
  }
}
