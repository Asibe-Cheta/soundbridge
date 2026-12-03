import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendExpoPushIfAllowed } from '@/src/lib/notification-push-preferences';
import { sendTipThankYouDm } from '@/src/lib/tip-thank-you-dm';
import { recordTipRoomTipStat } from '@/src/lib/tip-room-stats';
import { recordLiveSessionTipIfApplicable } from '@/src/lib/live-session-tip-stats';
import { stripe } from '@/src/lib/stripe';
import { getPaymentIntentPaymentMethodType } from '@/src/lib/stripe-payment-intent-metadata';

/**
 * create-tip sets metadata.charge_type = 'tip'. Main Stripe webhook must finalize tips
 * when confirm-tip is never called (mobile error) or user-scoped RLS blocks updates.
 */
export function isTipPaymentIntent(pi: Stripe.PaymentIntent): boolean {
  return pi.metadata?.charge_type === 'tip';
}

/**
 * True when this PaymentIntent was a Stripe destination charge
 * (transfer_data.destination set at creation in create-tip/tip-room-tip/
 * fan-landing-tip) -- the creator's share already landed directly in their
 * own connected Stripe balance, so the wallet must NOT also be credited for
 * it (same principle confirm-ticket-purchase already applies for tickets,
 * just checked via the PaymentIntent's own field here instead of a
 * currency-specific proxy, since tips aren't scoped to one exception
 * currency the way GHS tickets are).
 */
export function isDestinationChargeTip(pi: Stripe.PaymentIntent): boolean {
  return Boolean(pi.transfer_data?.destination);
}

export type FinalizeTipResult = { ok: true } | { ok: false; reason: string };

type TipperProfileRow = {
  email?: string | null;
  username?: string | null;
  display_name?: string | null;
} | null;

/**
 * Notification title: never use first 8 chars of UUID. Prefer profiles, then auth.users
 * user_metadata (common for mobile signups), then email local-part. Requires service-role client.
 */
async function resolveTipperDisplayForPush(
  supabase: SupabaseClient,
  senderId: string,
  profile: TipperProfileRow
): Promise<{ atHandle: string | null; titleName: string }> {
  const rawU = profile?.username?.trim();
  const cleanHandle = rawU ? rawU.replace(/^@/, '') : null;
  if (cleanHandle) return { atHandle: cleanHandle, titleName: cleanHandle };

  const d = profile?.display_name?.trim();
  if (d) return { atHandle: null, titleName: d };

  const localPart = profile?.email?.split('@')[0]?.trim();
  if (localPart && localPart.length > 0) return { atHandle: null, titleName: localPart };

  try {
    const { data, error } = await supabase.auth.admin.getUserById(senderId);
    if (!error && data?.user) {
      const meta = (data.user.user_metadata || {}) as Record<string, unknown>;
      const fromMetaUser =
        (typeof meta.username === 'string' && meta.username.trim()) ||
        (typeof meta.preferred_username === 'string' && meta.preferred_username.trim());
      if (fromMetaUser) {
        const h = fromMetaUser.replace(/^@/, '');
        return { atHandle: h, titleName: h };
      }
      const fromMetaName =
        (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
        (typeof meta.name === 'string' && meta.name.trim()) ||
        (typeof meta.display_name === 'string' && meta.display_name.trim());
      if (fromMetaName) return { atHandle: null, titleName: fromMetaName };
      if (data.user.email) {
        const el = data.user.email.split('@')[0]?.trim();
        if (el && el.length > 0) return { atHandle: null, titleName: el };
      }
    }
  } catch {
    // non-fatal
  }

  return { atHandle: null, titleName: 'Someone' };
}

/** True if creator was already credited for this Stripe PI (idempotency for webhooks + resends). */
export async function tipWalletAlreadyCredited(
  supabase: SupabaseClient,
  paymentIntentId: string
): Promise<boolean> {
  const { data: byRef, error: errRef } = await supabase
    .from('wallet_transactions')
    .select('id')
    .eq('transaction_type', 'tip_received')
    .eq('reference_id', paymentIntentId)
    .maybeSingle();
  if (errRef) {
    console.warn('[finalizeTip] wallet lookup by reference_id:', errRef.message);
  }
  if (byRef) return true;

  const { data: byPi } = await supabase
    .from('wallet_transactions')
    .select('id')
    .eq('transaction_type', 'tip_received')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .maybeSingle();
  return !!byPi;
}

/**
 * create-tip can fail after Stripe charges; metadata still has creatorId, tipperId, amounts.
 * Inserts pending rows so finalize can complete wallet + push.
 */
export async function recoverMissingTipRowsFromMetadata(
  paymentIntent: Stripe.PaymentIntent,
  supabase: SupabaseClient
): Promise<{
  creatorTip: Record<string, unknown> | null;
  tipsRow: Record<string, unknown> | null;
  tipAnalytics: Record<string, unknown> | null;
} | null> {
  const meta = paymentIntent.metadata || {};
  const paymentIntentId = paymentIntent.id;
  const creatorId = String(meta.creatorId || meta.creator_id || meta.creator_user_id || '').trim();
  const tipperId = String(meta.tipperId || '').trim();
  if (!creatorId || !tipperId) {
    console.error('[finalizeTip] recover: missing creatorId or tipperId in metadata');
    return null;
  }

  const gross = paymentIntent.amount ?? 0;
  const amountMajor = gross > 0 ? gross / 100 : 0;
  if (!(amountMajor > 0)) {
    console.error('[finalizeTip] recover: invalid PaymentIntent amount');
    return null;
  }

  const platformFee = parseFloat(String(meta.platformFee ?? '0'));
  const creatorEarnings = parseFloat(String(meta.creatorEarnings ?? '0'));
  const rawTier = String(meta.userTier || 'free').toLowerCase();
  const analyticsTier = ['free', 'pro', 'enterprise'].includes(rawTier)
    ? rawTier
    : ['premium', 'unlimited'].includes(rawTier)
      ? 'pro'
      : 'free';
  const feePct = parseFloat(String(meta.platform_fee_percent ?? '15'));
  const currency = (paymentIntent.currency || 'usd').toUpperCase();
  const message = typeof meta.tipMessage === 'string' ? meta.tipMessage : '';
  const isAnonymous = meta.isAnonymous === 'true';
  const trackId = typeof meta.trackId === 'string' && meta.trackId.trim() ? meta.trackId.trim() : null;
  const liveStreamId =
    typeof meta.liveStreamId === 'string' && meta.liveStreamId.trim() ? meta.liveStreamId.trim() : null;

  const { error: ctErr } = await supabase.from('creator_tips').insert({
    creator_id: creatorId,
    tipper_id: tipperId,
    amount: amountMajor,
    currency,
    message: message || null,
    is_anonymous: isAnonymous,
    stripe_payment_intent_id: paymentIntentId,
    status: 'pending',
    ...(liveStreamId ? { live_stream_id: liveStreamId } : {}),
  });
  if (ctErr && (ctErr as { code?: string }).code !== '23505') {
    console.error('[finalizeTip] recover creator_tips insert:', ctErr);
  }

  const { error: tipsErr } = await supabase.from('tips').insert({
    sender_id: tipperId,
    recipient_id: creatorId,
    amount: amountMajor,
    currency,
    message: message || null,
    is_anonymous: isAnonymous,
    status: 'pending',
    payment_intent_id: paymentIntentId,
    platform_fee: platformFee,
    creator_earnings: creatorEarnings,
    ...(trackId ? { track_id: trackId } : {}),
    ...(liveStreamId ? { live_stream_id: liveStreamId } : {}),
  });
  if (tipsErr && (tipsErr as { code?: string }).code !== '23505') {
    console.error('[finalizeTip] recover tips insert:', tipsErr);
  }

  const { error: taErr } = await supabase.from('tip_analytics').insert({
    creator_id: creatorId,
    tipper_id: tipperId,
    tipper_tier: analyticsTier,
    tip_amount: amountMajor,
    platform_fee: platformFee,
    creator_earnings: creatorEarnings,
    fee_percentage: feePct,
    tip_message: message || null,
    is_anonymous: isAnonymous,
    stripe_payment_intent_id: paymentIntentId,
    status: 'pending',
  });
  if (taErr && (taErr as { code?: string }).code !== '23505') {
    console.error('[finalizeTip] recover tip_analytics insert:', taErr);
  }

  const { data: creatorTip } = await supabase
    .from('creator_tips')
    .select('*')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .maybeSingle();
  const { data: tipsRow } = await supabase
    .from('tips')
    .select('*')
    .eq('payment_intent_id', paymentIntentId)
    .maybeSingle();
  const { data: tipAnalytics } = await supabase
    .from('tip_analytics')
    .select('*')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .maybeSingle();

  if (!creatorTip && !tipsRow) {
    return null;
  }
  console.log('[finalizeTip] recovered DB rows from Stripe metadata for', paymentIntentId);
  return {
    creatorTip: creatorTip as Record<string, unknown> | null,
    tipsRow: tipsRow as Record<string, unknown> | null,
    tipAnalytics: tipAnalytics as Record<string, unknown> | null,
  };
}

/** Web fan landing guest tip: row may be missing if webhook races create; recover from Stripe metadata. */
async function recoverFanLandingTipRowFromMetadata(
  paymentIntent: Stripe.PaymentIntent,
  supabase: SupabaseClient
): Promise<Record<string, unknown> | null> {
  const meta = paymentIntent.metadata || {};
  if (meta.guest_tip !== 'true') return null;
  const paymentIntentId = paymentIntent.id;
  const creatorId = String(meta.creatorId || meta.creator_id || meta.creator_user_id || '').trim();
  const email = String(meta.tipper_email || '').trim();
  if (!creatorId || !email) {
    console.error('[finalizeFanLanding] recover: missing creatorId or tipper_email');
    return null;
  }
  const gross = paymentIntent.amount ?? 0;
  const amountMajor = gross > 0 ? gross / 100 : 0;
  const currency = (paymentIntent.currency || 'gbp').toUpperCase();
  const nameRaw = typeof meta.guest_tipper_name === 'string' ? meta.guest_tipper_name.trim() : '';
  const msgRaw = typeof meta.tipMessage === 'string' ? meta.tipMessage.trim() : '';
  const source =
    meta.tip_source === 'tip_room' ? 'tip_room' : 'fan_landing_page';
  const { error } = await supabase.from('fan_landing_tips').insert({
    creator_id: creatorId,
    guest_email: email,
    guest_name: nameRaw || null,
    amount: amountMajor,
    currency,
    stripe_payment_intent_id: paymentIntentId,
    source,
    status: 'pending',
    message: msgRaw || null,
  });
  if (error && (error as { code?: string }).code !== '23505') {
    console.error('[finalizeFanLanding] recover insert:', error);
    return null;
  }
  const { data: row } = await supabase
    .from('fan_landing_tips')
    .select('*')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .maybeSingle();
  return (row as Record<string, unknown>) ?? null;
}

async function finalizeFanLandingGuestTipFromPaymentIntent(
  paymentIntent: Stripe.PaymentIntent,
  supabase: SupabaseClient
): Promise<FinalizeTipResult> {
  const paymentIntentId = paymentIntent.id;
  const meta = paymentIntent.metadata || {};

  let { data: fanRow } = await supabase
    .from('fan_landing_tips')
    .select('*')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .maybeSingle();

  if (!fanRow) {
    fanRow = (await recoverFanLandingTipRowFromMetadata(paymentIntent, supabase)) as typeof fanRow;
  }

  if (!fanRow) {
    console.error('[finalizeFanLanding] No fan_landing_tips row for', paymentIntentId);
    return { ok: false, reason: 'no_fan_landing_row' };
  }

  // Gate on the row's own completion flag, not on a wallet credit existing --
  // a destination-charged tip (see below) never gets a wallet credit at all,
  // so tipWalletAlreadyCredited would never be true for it and this branch
  // would never fire on retry, re-running push/DM side effects on every
  // Stripe webhook redelivery. fan_landing_tips.status is set exactly once,
  // below, regardless of charge type, so it's the reliable idempotency gate.
  if (fanRow.status === 'completed') {
    console.log('[finalizeFanLanding] Already completed (idempotent):', paymentIntentId);
    if (meta.tip_source === 'tip_room') {
      const amountMajor =
        Number(fanRow?.amount) ||
        (paymentIntent.amount != null && paymentIntent.amount > 0 ? paymentIntent.amount / 100 : 0);
      await recordTipRoomTipStat(supabase, {
        creatorId: String(fanRow?.creator_id || meta.creatorId || meta.creator_id),
        amount: amountMajor,
        currency: 'gbp',
        paymentIntentId,
      });
    }
    return { ok: true };
  }

  const creatorId = String(fanRow.creator_id);
  const guestEmail = String(fanRow.guest_email || meta.tipper_email || '').trim();
  const guestDisplayName =
    (typeof fanRow.guest_name === 'string' && fanRow.guest_name.trim()) ||
    (typeof meta.guest_tipper_name === 'string' && meta.guest_tipper_name.trim()) ||
    guestEmail.split('@')[0] ||
    'A fan';

  await supabase
    .from('fan_landing_tips')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('id', fanRow.id)
    .eq('status', 'pending');

  const grossMinor = paymentIntent.amount ?? 0;
  const platformFeeMinor = meta.platform_fee_amount
    ? parseInt(String(meta.platform_fee_amount), 10)
    : Math.round(grossMinor * 0.15);
  const creatorPayoutMinor = meta.creator_payout_amount
    ? parseInt(String(meta.creator_payout_amount), 10)
    : grossMinor - platformFeeMinor;
  const feePct = meta.platform_fee_percent ? parseFloat(String(meta.platform_fee_percent)) : 15;

  try {
    const paymentMethodType = stripe ? await getPaymentIntentPaymentMethodType(stripe, paymentIntent) : null;
    const { error: insertPrErr } = await supabase.rpc('insert_platform_revenue', {
      p_charge_type: 'tip',
      p_gross_amount: grossMinor,
      p_platform_fee_amount: platformFeeMinor,
      p_platform_fee_percent: feePct,
      p_creator_payout_amount: creatorPayoutMinor,
      p_stripe_payment_intent_id: paymentIntentId,
      p_reference_id: paymentIntentId,
      p_creator_user_id: creatorId,
      p_currency: (paymentIntent.currency || 'usd').toUpperCase(),
      p_payment_method_type: paymentMethodType,
    });
    if (insertPrErr) {
      console.error('[finalizeFanLanding] insert_platform_revenue:', insertPrErr);
    }
  } catch (err) {
    console.error('[finalizeFanLanding] insert_platform_revenue:', err);
  }

  const amount = Number(fanRow.amount ?? (grossMinor > 0 ? grossMinor / 100 : 0));
  const currency = String(fanRow.currency || paymentIntent.currency || 'gbp').toUpperCase();
  const platformFeeFromMeta = parseFloat(String(meta.platformFee ?? meta.platform_fee ?? ''));
  const platformFee =
    Number.isFinite(platformFeeFromMeta) && platformFeeFromMeta >= 0
      ? platformFeeFromMeta
      : Number.isFinite(feePct)
        ? Math.round(amount * (feePct / 100) * 100) / 100
        : amount * 0.15;
  let creatorEarnings = NaN;
  const metaEarningsStr = meta.creatorEarnings ?? meta.creator_earnings;
  if (metaEarningsStr !== undefined && metaEarningsStr !== null && String(metaEarningsStr).trim() !== '') {
    creatorEarnings = Number(metaEarningsStr);
  }
  if (!Number.isFinite(creatorEarnings) || creatorEarnings < 0) {
    const minor = meta.creator_payout_amount != null ? parseInt(String(meta.creator_payout_amount), 10) : NaN;
    if (Number.isFinite(minor) && minor >= 0) {
      creatorEarnings = minor / 100;
    }
  }
  if (!Number.isFinite(creatorEarnings) || creatorEarnings < 0) {
    creatorEarnings = Math.max(0, amount - platformFee);
  }

  const tipMessage = String(fanRow.message || meta.tipMessage || '');

  // Destination charge: the creator's share already landed directly in
  // their own connected Stripe balance at charge time (transfer_data on the
  // PaymentIntent) -- crediting the wallet too would let the same money be
  // paid out a second time via the payout_request flow. Platform-revenue
  // recording above still happens either way; only the wallet credit is
  // conditional. Same principle confirm-ticket-purchase and the booking
  // route already apply, via the PaymentIntent's own field instead of a
  // currency-specific proxy.
  if (!isDestinationChargeTip(paymentIntent)) {
    try {
      const { error: walletError } = await supabase.rpc('add_wallet_transaction', {
        user_uuid: creatorId,
        transaction_type: 'tip_received',
        amount: creatorEarnings,
        description: `Tip received (fan page)${tipMessage ? `: ${tipMessage}` : ''}`,
        reference_id: paymentIntentId,
        metadata: {
          tipper_id: 'fan_landing_guest',
          fan_landing_guest: true,
          guest_email: guestEmail,
          original_amount: amount,
          creator_earnings: creatorEarnings,
          platform_fee: platformFee,
          tip_message: tipMessage,
          tip_source: 'fan_landing_page',
        },
        p_currency: currency,
        p_stripe_payment_intent_id: paymentIntentId,
      });
      if (walletError) {
        console.error('[finalizeFanLanding] add_wallet_transaction:', walletError);
        return { ok: false, reason: 'wallet_failed' };
      }
    } catch (e) {
      console.error('[finalizeFanLanding] wallet:', e);
      return { ok: false, reason: 'wallet_failed' };
    }
  } else {
    console.log('[finalizeFanLanding] Skipping wallet credit: destination charge already paid the creator directly, PI', paymentIntentId);
  }

  try {
    await supabase.rpc('record_revenue_transaction', {
      user_uuid: creatorId,
      transaction_type_param: 'tip',
      amount_param: amount,
      customer_email_param: guestEmail,
      customer_name_param: guestDisplayName,
      stripe_payment_intent_id_param: paymentIntentId,
    });
  } catch (e) {
    console.error('[finalizeFanLanding] record_revenue_transaction:', e);
  }

  try {
    const formattedAmount =
      currency === 'USD' ? `$${amount.toFixed(2)}` : currency === 'GBP' ? `£${amount.toFixed(2)}` : `${currency} ${amount.toFixed(2)}`;
    const tipTitle = `A fan tipped you ${formattedAmount}`;
    await sendExpoPushIfAllowed(supabase, creatorId, 'tip', {
      title: tipTitle,
      body: guestEmail ? `From ${guestEmail}` : 'Check your wallet',
      data: {
        type: 'tip',
        entityId: String(fanRow.id ?? paymentIntentId),
        entityType: 'fan_landing_tip',
        creatorId: '',
        username: '',
        amount: formattedAmount,
        tipperId: 'fan_landing_guest',
        currency,
      },
      channelId: 'tips',
      priority: 'high',
    });
  } catch (e) {
    console.error('[finalizeFanLanding] push:', e);
  }

  console.log('✅ [finalizeFanLanding] Guest tip finalized for PI', paymentIntentId);

  if (meta.tip_source === 'tip_room') {
    await recordTipRoomTipStat(supabase, {
      creatorId,
      amount,
      currency: 'gbp',
      paymentIntentId,
    });
  }

  return { ok: true };
}

/**
 * Idempotent: safe to call on every payment_intent.succeeded for tip PIs.
 * Expects service-role Supabase client (bypasses RLS on tips / creator_tips updates).
 */
export async function finalizeTipFromSucceededPaymentIntent(
  paymentIntent: Stripe.PaymentIntent,
  supabase: SupabaseClient
): Promise<FinalizeTipResult> {
  try {
    return await finalizeTipFromSucceededPaymentIntentInner(paymentIntent, supabase);
  } catch (e) {
    console.error('[finalizeTip] unhandled exception (must not throw to Stripe webhook):', e);
    return { ok: false, reason: 'exception' };
  }
}

async function finalizeTipFromSucceededPaymentIntentInner(
  paymentIntent: Stripe.PaymentIntent,
  supabase: SupabaseClient
): Promise<FinalizeTipResult> {
  if (!isTipPaymentIntent(paymentIntent)) return { ok: true };

  if (paymentIntent.metadata?.guest_tip === 'true') {
    return finalizeFanLandingGuestTipFromPaymentIntent(paymentIntent, supabase);
  }

  const paymentIntentId = paymentIntent.id;
  const meta = paymentIntent.metadata || {};

  const { data: creatorTip } = await supabase
    .from('creator_tips')
    .select('*')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .maybeSingle();

  const { data: tipsRow } = await supabase
    .from('tips')
    .select('*')
    .eq('payment_intent_id', paymentIntentId)
    .maybeSingle();

  let { data: tipAnalytics } = await supabase
    .from('tip_analytics')
    .select('*')
    .eq('stripe_payment_intent_id', paymentIntentId)
    .maybeSingle();

  let creatorTipResolved = creatorTip;
  let tipsRowResolved = tipsRow;

  if (!creatorTipResolved && !tipsRowResolved) {
    const recovered = await recoverMissingTipRowsFromMetadata(paymentIntent, supabase);
    if (recovered) {
      creatorTipResolved = recovered.creatorTip as typeof creatorTip;
      tipsRowResolved = recovered.tipsRow as typeof tipsRow;
      tipAnalytics = recovered.tipAnalytics as typeof tipAnalytics;
    }
  }

  if (!creatorTipResolved && !tipsRowResolved) {
    console.error(
      '[finalizeTip] No tip rows and could not recover from metadata:',
      paymentIntentId
    );
    return { ok: false, reason: 'no_tip_rows' };
  }

  if (await tipWalletAlreadyCredited(supabase, paymentIntentId)) {
    console.log('[finalizeTip] Wallet already credited for PI (idempotent):', paymentIntentId);
    const { data: idempotentTipsRow } = await supabase
      .from('tips')
      .select('id, sender_id, recipient_id, is_anonymous')
      .eq('payment_intent_id', paymentIntentId)
      .maybeSingle();
    if (idempotentTipsRow?.sender_id && idempotentTipsRow?.recipient_id) {
      await sendTipThankYouDm(supabase, {
        creatorId: idempotentTipsRow.recipient_id,
        tipperId: idempotentTipsRow.sender_id,
        paymentIntentId,
        isAnonymous: Boolean(idempotentTipsRow.is_anonymous),
        tipRowId: idempotentTipsRow.id,
      });
    }
    return { ok: true };
  }

  const tipData = creatorTipResolved;
  const updatedTips = tipsRowResolved;

  const grossMinor = paymentIntent.amount ?? 0;
  const platformFeeMinor = meta.platform_fee_amount ? parseInt(meta.platform_fee_amount, 10) : Math.round(grossMinor * 0.15);
  const feePct = meta.platform_fee_percent ? parseFloat(meta.platform_fee_percent) : 15;

  const creatorId =
    updatedTips?.recipient_id || tipData?.creator_id || meta.creator_user_id || meta.creatorId || null;
  const senderId = updatedTips?.sender_id || tipData?.tipper_id || meta.tipperId || null;

  if (!creatorId || !senderId) {
    console.error('[finalizeTip] Missing creator or tipper id for', paymentIntentId);
    return { ok: false, reason: 'missing_ids' };
  }

  const amount = Number(
    tipAnalytics?.tip_amount ?? updatedTips?.amount ?? tipData?.amount ?? (paymentIntent.amount ? paymentIntent.amount / 100 : 0)
  );
  const currency = String(
    updatedTips?.currency || tipData?.currency || paymentIntent.currency || 'usd'
  ).toUpperCase();
  const platformFee =
    Number(tipAnalytics?.platform_fee) || Number(meta.platformFee || meta.platform_fee || 0) || platformFeeMinor / 100;

  /** Prefer Stripe PI metadata for this charge — tip_analytics rows can be wrong or cumulative. */
  let creatorEarnings = NaN;
  const metaEarningsStr = meta.creatorEarnings ?? meta.creator_earnings;
  if (metaEarningsStr !== undefined && metaEarningsStr !== null && String(metaEarningsStr).trim() !== '') {
    creatorEarnings = Number(metaEarningsStr);
  }
  if (!Number.isFinite(creatorEarnings) || creatorEarnings < 0) {
    const minor = meta.creator_payout_amount != null ? parseInt(String(meta.creator_payout_amount), 10) : NaN;
    if (Number.isFinite(minor) && minor >= 0) {
      creatorEarnings = minor / 100;
    }
  }
  if (!Number.isFinite(creatorEarnings) || creatorEarnings < 0) {
    creatorEarnings =
      Number(tipAnalytics?.creator_earnings) ||
      Number(updatedTips?.creator_earnings) ||
      Math.max(0, amount - platformFee);
  }

  const tipMessage = updatedTips?.message || tipData?.message || meta.tipMessage || '';
  const isAnonymous = Boolean(updatedTips?.is_anonymous ?? tipData?.is_anonymous ?? meta.isAnonymous === 'true');

  const { data: tipperProfile } = await supabase
    .from('profiles')
    .select('email, username, display_name')
    .eq('id', senderId)
    .maybeSingle();

  const tipperDisplay = await resolveTipperDisplayForPush(supabase, senderId, tipperProfile);

  // Atomic: marks tips/creator_tips completed, records platform_revenue, and
  // credits the wallet in a single Postgres transaction (finalize_tip_transaction).
  // This replaces three separate, non-transactional steps that previously let
  // a tip sit "pending" forever even after the wallet was already credited —
  // see 20261108140000_atomic_tip_finalization.sql for why.
  console.log('[finalizeTip] Finalizing (atomic) for PI', paymentIntentId);
  const paymentMethodType = stripe ? await getPaymentIntentPaymentMethodType(stripe, paymentIntent) : null;

  // Destination charge: the creator's 85% already landed directly in their
  // own connected Stripe balance at charge time -- finalize_tip_transaction
  // still marks the tip completed and records platform_revenue, but must
  // not also credit the wallet, or the same money becomes payable twice via
  // the payout_request flow.
  const skipWalletCredit = isDestinationChargeTip(paymentIntent);

  const { data: txResult, error: txError } = await supabase.rpc('finalize_tip_transaction', {
    p_payment_intent_id: paymentIntentId,
    p_creator_id: creatorId,
    p_tipper_id: senderId,
    p_amount: amount,
    p_creator_earnings: creatorEarnings,
    p_platform_fee: platformFee,
    p_currency: currency,
    p_platform_fee_percent: feePct,
    p_payment_method_type: paymentMethodType,
    p_tip_message: isAnonymous ? null : tipMessage,
    p_skip_wallet_credit: skipWalletCredit,
  });

  if (txError) {
    console.error('[finalizeTip] finalize_tip_transaction failed:', txError);
    const { error: logErr } = await supabase.from('tip_finalize_failures').insert({
      payment_intent_id: paymentIntentId,
      source: 'finalizeTipFromSucceededPaymentIntent',
      error_message: txError.message,
      error_detail: txError as unknown as Record<string, unknown>,
    });
    if (logErr) {
      console.error('[finalizeTip] could not even log the failure:', logErr);
    }
    return { ok: false, reason: 'finalize_transaction_failed' };
  }

  if ((txResult as { already_completed?: boolean } | null)?.already_completed) {
    console.log('[finalizeTip] Already completed (atomic no-op) for PI:', paymentIntentId);
    return { ok: true };
  }

  if (tipAnalytics?.id && tipAnalytics.status !== 'completed') {
    await supabase.from('tip_analytics').update({ status: 'completed' }).eq('id', tipAnalytics.id);
  }

  try {
    await supabase.rpc('record_revenue_transaction', {
      user_uuid: creatorId,
      transaction_type_param: 'tip',
      amount_param: amount,
      customer_email_param: tipperProfile?.email || '',
      customer_name_param: isAnonymous
        ? 'Anonymous'
        : tipperProfile?.display_name?.trim() ||
          tipperProfile?.username?.trim() ||
          tipperDisplay.titleName,
      stripe_payment_intent_id_param: paymentIntentId,
    });
  } catch (e) {
    console.error('[finalizeTip] record_revenue_transaction:', e);
  }

  try {
    const formattedAmount = currency === 'USD' ? `$${amount.toFixed(2)}` : `${currency} ${amount.toFixed(2)}`;

    const tipTitle = isAnonymous
      ? `Someone tipped you ${formattedAmount}`
      : tipperDisplay.atHandle
        ? `@${tipperDisplay.atHandle} tipped you ${formattedAmount}`
        : `${tipperDisplay.titleName} tipped you ${formattedAmount}`;

    const tipRowId = updatedTips?.id || tipData?.id;

    const pushUsername =
      tipperDisplay.atHandle ||
      tipperProfile?.username?.replace(/^@/, '') ||
      (tipperDisplay.titleName !== 'Someone' ? tipperDisplay.titleName : '');

    // Use the same service-role client (webhook/admin pass service client; no second createClient).
    await sendExpoPushIfAllowed(supabase, creatorId, 'tip', {
      title: tipTitle,
      body: 'Check your wallet',
      data: {
        type: 'tip',
        entityId: tipRowId ?? paymentIntentId,
        entityType: 'tip',
        creatorId: isAnonymous ? '' : senderId,
        username: isAnonymous ? '' : pushUsername,
        amount: formattedAmount,
        tipperId: isAnonymous ? 'anonymous' : senderId,
        currency,
        ...(tipRowId ? { tipId: tipRowId } : {}),
      },
      channelId: 'tips',
      priority: 'high',
    });
  } catch (e) {
    console.error('[finalizeTip] push:', e);
  }

  await sendTipThankYouDm(supabase, {
    creatorId,
    tipperId: senderId,
    paymentIntentId,
    isAnonymous,
    tipRowId: updatedTips?.id ?? null,
  });

  const trackId =
    (updatedTips as { track_id?: string } | null)?.track_id ||
    (typeof meta.trackId === 'string' && meta.trackId.trim() ? meta.trackId.trim() : null);
  if (trackId) {
    try {
      const { error: qualityErr } = await supabase.rpc('sync_track_quality_from_tip', {
        p_track_id: trackId,
        p_tipper_id: isAnonymous ? null : senderId,
        p_tip_amount: amount,
      });
      if (qualityErr) {
        console.error('[finalizeTip] sync_track_quality_from_tip:', qualityErr);
      }
    } catch (e) {
      console.error('[finalizeTip] sync_track_quality_from_tip:', e);
    }
  }

  // Live Sessions is a separate feature/id space from Live Streams (which
  // is what live_stream_id on tips/creator_tips refers to) -- the Live
  // Tipping modal sends sessionId specifically for this.
  const sessionId =
    typeof meta.sessionId === 'string' && meta.sessionId.trim() ? meta.sessionId.trim() : null;
  await recordLiveSessionTipIfApplicable(supabase, {
    sessionId,
    creatorId,
    tipperId: senderId,
    amount,
    currency,
    platformFee,
    creatorEarnings,
    message: isAnonymous ? null : tipMessage,
    paymentIntentId,
  });

  console.log('✅ [finalizeTip] Tip finalized for PI', paymentIntentId);
  return { ok: true };
}
