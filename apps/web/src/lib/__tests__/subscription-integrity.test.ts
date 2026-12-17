import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRevenueCatWebhookAuthorized } from '../revenuecat-webhook-auth';
import { planRevenueCatWebhookAction, productIdToPaidTier, msToIso } from '../revenuecat-webhook-plan';
import { decideSkipRevenueCatDowngrade, isRecordedManualGrant } from '../revenuecat-entitlements';
import { isOnboardingSubscriptionPaid } from '../onboarding-subscription-payment';
import { shouldDowngradeExpiredEarlyAdopterGrant } from '../early-adopter-conversion';
import { isExpiredGrantToDowngrade, needsUploadCounterReset } from '../subscription-grant-expiry';
import { resolveInstitutionalClaim } from '../partner-referrals';

const NOW = new Date('2026-12-17T12:00:00Z');
const FUTURE = '2027-01-01T00:00:00Z';
const PAST = '2026-07-01T00:00:00Z';

// ---------------------------------------------------------------- webhook auth
test('RevenueCat webhook auth fails closed when the secret is not configured', () => {
  assert.equal(isRevenueCatWebhookAuthorized('Bearer anything', undefined), false);
  assert.equal(isRevenueCatWebhookAuthorized('Bearer anything', ''), false);
  assert.equal(isRevenueCatWebhookAuthorized(null, null), false);
});

test('RevenueCat webhook auth rejects a missing or wrong header', () => {
  assert.equal(isRevenueCatWebhookAuthorized(null, 's3cret'), false);
  assert.equal(isRevenueCatWebhookAuthorized('', 's3cret'), false);
  assert.equal(isRevenueCatWebhookAuthorized('Bearer wrong', 's3cret'), false);
  assert.equal(isRevenueCatWebhookAuthorized('Bearer s3cret-but-longer', 's3cret'), false);
});

test('RevenueCat webhook auth accepts the secret with or without a Bearer prefix on either side', () => {
  assert.equal(isRevenueCatWebhookAuthorized('Bearer s3cret', 's3cret'), true);
  assert.equal(isRevenueCatWebhookAuthorized('s3cret', 's3cret'), true);
  assert.equal(isRevenueCatWebhookAuthorized('Bearer s3cret', 'Bearer s3cret'), true);
});

// ---------------------------------------------------------------- webhook plan
test('CANCELLATION keeps access (no downgrade until EXPIRATION)', () => {
  assert.deepEqual(planRevenueCatWebhookAction({ type: 'CANCELLATION', product_id: 'premium_monthly' }), { kind: 'cancel' });
});

test('EXPIRATION expires', () => {
  assert.deepEqual(planRevenueCatWebhookAction({ type: 'EXPIRATION' }), { kind: 'expire' });
});

test('purchase events map the product to a tier', () => {
  assert.deepEqual(planRevenueCatWebhookAction({ type: 'INITIAL_PURCHASE', product_id: 'soundbridge_premium_monthly' }), {
    kind: 'activate',
    tier: 'premium',
  });
  assert.deepEqual(planRevenueCatWebhookAction({ type: 'RENEWAL', product_id: 'unlimited_annual' }), {
    kind: 'activate',
    tier: 'unlimited',
  });
});

test('PRODUCT_CHANGE uses the NEW product id', () => {
  assert.deepEqual(
    planRevenueCatWebhookAction({ type: 'PRODUCT_CHANGE', product_id: 'premium_monthly', new_product_id: 'unlimited_monthly' }),
    { kind: 'activate', tier: 'unlimited' },
  );
});

test('an unmapped product on a purchase event is ignored, never written as free', () => {
  assert.equal(planRevenueCatWebhookAction({ type: 'INITIAL_PURCHASE', product_id: 'coins_100' }).kind, 'ignore');
});

test('TEMPORARY_ENTITLEMENT_GRANT with an unknown product grants premium; other events are ignored', () => {
  assert.deepEqual(planRevenueCatWebhookAction({ type: 'TEMPORARY_ENTITLEMENT_GRANT' }), { kind: 'activate', tier: 'premium' });
  assert.equal(planRevenueCatWebhookAction({ type: 'BILLING_ISSUE' }).kind, 'ignore');
  assert.equal(planRevenueCatWebhookAction({ type: 'TEST' }).kind, 'ignore');
});

test('product id and timestamp helpers', () => {
  assert.equal(productIdToPaidTier(null), null);
  assert.equal(productIdToPaidTier('PREMIUM_annual'), 'premium');
  assert.equal(msToIso(1798761600000), '2027-01-01T00:00:00.000Z');
  assert.equal(msToIso(null), null);
  assert.equal(msToIso(0), null);
});

// ---------------------------------------------------------------- recorded grants
const baseGrant = { tier: 'unlimited', periodEnd: null, earlyAdopter: false, isPartner: false, activeInstitutionalExpiries: [] };

test('the probe-account shape (paid tier, active, no end date, nothing recorded) is NOT a protected grant', () => {
  assert.equal(isRecordedManualGrant(baseGrant, NOW), false);
});

test('recorded grants: partner (no end or future end), early adopter (future end), active institutional row', () => {
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'premium', isPartner: true }, NOW), true);
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'premium', isPartner: true, periodEnd: FUTURE }, NOW), true);
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'premium', isPartner: true, periodEnd: PAST }, NOW), false);
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'premium', earlyAdopter: true, periodEnd: FUTURE }, NOW), true);
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'premium', earlyAdopter: true, periodEnd: PAST }, NOW), false);
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'premium', activeInstitutionalExpiries: [FUTURE] }, NOW), true);
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'premium', activeInstitutionalExpiries: [PAST] }, NOW), false);
  assert.equal(isRecordedManualGrant({ ...baseGrant, tier: 'free', isPartner: true }, NOW), false);
});

test('RevenueCat expiry: a paid tier, status active and NO end date can now be downgraded', () => {
  // RC unreachable, nothing recorded, no end date -> downgrade (used to be skipped forever)
  assert.equal(decideSkipRevenueCatDowngrade({ revenueCatActive: null, recordedGrant: false, periodEnd: null }, NOW), false);
  // RC says nothing active -> downgrade
  assert.equal(decideSkipRevenueCatDowngrade({ revenueCatActive: false, recordedGrant: false, periodEnd: FUTURE }, NOW), false);
});

test('RevenueCat expiry is skipped while RC is active, a recorded grant runs, or RC is unreachable with a future end', () => {
  assert.equal(decideSkipRevenueCatDowngrade({ revenueCatActive: true, recordedGrant: false, periodEnd: null }, NOW), true);
  assert.equal(decideSkipRevenueCatDowngrade({ revenueCatActive: false, recordedGrant: true, periodEnd: null }, NOW), true);
  assert.equal(decideSkipRevenueCatDowngrade({ revenueCatActive: null, recordedGrant: false, periodEnd: FUTURE }, NOW), true);
  assert.equal(decideSkipRevenueCatDowngrade({ revenueCatActive: null, recordedGrant: false, periodEnd: PAST }, NOW), false);
});

// ---------------------------------------------------------------- upgrade-pro
test('an incomplete Stripe subscription grants nothing', () => {
  assert.equal(
    isOnboardingSubscriptionPaid({ subscriptionStatus: 'incomplete', invoiceStatus: 'open', paymentIntentStatus: 'requires_action' }),
    false,
  );
  assert.equal(
    isOnboardingSubscriptionPaid({ subscriptionStatus: 'incomplete', invoiceStatus: 'open', paymentIntentStatus: 'requires_payment_method' }),
    false,
  );
  assert.equal(isOnboardingSubscriptionPaid({ subscriptionStatus: 'trialing' }), false);
});

test('a paid onboarding subscription is recognised by subscription, invoice or payment status', () => {
  assert.equal(isOnboardingSubscriptionPaid({ subscriptionStatus: 'active' }), true);
  assert.equal(isOnboardingSubscriptionPaid({ subscriptionStatus: 'incomplete', invoiceStatus: 'paid' }), true);
  assert.equal(isOnboardingSubscriptionPaid({ subscriptionStatus: 'incomplete', paymentIntentStatus: 'succeeded' }), true);
});

// ---------------------------------------------------------------- early adopter expiry
const ea = {
  tier: 'premium',
  endsAt: new Date(PAST),
  now: NOW,
  hasStripeSubscription: false,
  hasRevenueCatCustomer: false,
};

test('an expired early-adopter grant is downgraded even though its status says active', () => {
  // status is not an input any more: the waitlist script set every grant to 'active'
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant(ea), true);
});

test('early-adopter grants that have not ended, or are free, are left alone', () => {
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, endsAt: new Date(FUTURE) }), false);
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, endsAt: null }), false);
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, tier: 'free' }), false);
});

test('early adopters with real payment evidence keep access', () => {
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, hasStripeSubscription: true, stripeLegacyStatus: 'active' }), false);
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, hasStripeSubscription: true, stripeLegacyStatus: 'cancelled' }), true);
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, hasRevenueCatCustomer: true, revenueCatActive: true }), false);
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, hasRevenueCatCustomer: true, revenueCatActive: null }), false);
  assert.equal(shouldDowngradeExpiredEarlyAdopterGrant({ ...ea, hasRevenueCatCustomer: true, revenueCatActive: false }), true);
});

// ---------------------------------------------------------------- subscription-management cron
test('subscription-management expires grants by end date, whatever the status', () => {
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'premium', subscription_period_end: PAST }, NOW), true);
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'premium', subscription_renewal_date: PAST }, NOW), true);
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'premium', subscription_period_end: FUTURE }, NOW), false);
});

test('subscription-management leaves early adopters, real payers, free rows and no-end rows to their owners', () => {
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'premium', subscription_period_end: PAST, early_adopter: true }, NOW), false);
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'premium', subscription_period_end: PAST, stripe_subscription_id: 'sub_1' }, NOW), false);
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'premium', subscription_period_end: PAST, revenuecat_customer_id: 'rc' }, NOW), false);
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'free', subscription_period_end: PAST }, NOW), false);
  assert.equal(isExpiredGrantToDowngrade({ subscription_tier: 'unlimited' }, NOW), false);
});

test('upload counter reset is monthly by upload_period_start', () => {
  assert.equal(needsUploadCounterReset(null, NOW), true);
  assert.equal(needsUploadCounterReset('2026-11-17T12:00:00Z', NOW), true);
  assert.equal(needsUploadCounterReset('2026-12-01T00:00:00Z', NOW), false);
});

// ---------------------------------------------------------------- institutional claim
test('institutional claim: allowlisted source from auth metadata is granted', () => {
  assert.deepEqual(resolveInstitutionalClaim({ metadataSource: 'sound_academy' }), { institution: 'sound_academy' });
  assert.deepEqual(resolveInstitutionalClaim({ metadataSource: 'Sound_Academy', requestedInstitution: 'sound_academy' }), {
    institution: 'sound_academy',
  });
});

test('institutional claim: unknown sources and mismatched requests are refused', () => {
  assert.deepEqual(resolveInstitutionalClaim({ metadataSource: 'made_up_partner' }), { refused: 'not_allowlisted' });
  assert.deepEqual(resolveInstitutionalClaim({ metadataSource: null, requestedInstitution: 'sound_academy' }), {
    refused: 'not_allowlisted',
  });
  assert.deepEqual(resolveInstitutionalClaim({ metadataSource: 'sound_academy', requestedInstitution: 'abbey_road_institute' }), {
    refused: 'institution_mismatch',
  });
});
