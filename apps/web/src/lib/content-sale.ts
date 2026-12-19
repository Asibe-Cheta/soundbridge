import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SendGridService } from '@/src/lib/sendgrid-service';
import { notifyCreatorContentPurchasePush } from '@/src/lib/content-purchase-push';
import { PLATFORM_FEE_DECIMAL, PLATFORM_FEE_PERCENT } from '@/src/lib/platform-fees';

/**
 * The single place that records a paid track/album sale and its refund.
 *
 * The buyer's browser (/api/content/purchase) and Stripe's webhook both report the same payment,
 * often within milliseconds. Whichever inserts the content_purchases row does all the follow-up
 * work (wallet, platform revenue, sales counts, emails, push), exactly once. The other one is told
 * the sale is already recorded. All writes need a service-role client.
 */
export interface ContentSale {
  transactionId: string;
  buyerId: string;
  creatorId: string;
  contentId: string;
  contentType: 'track' | 'album';
  /** Major units, e.g. 2.00 */
  price: number;
  platformFee: number;
  creatorEarnings: number;
  currency: string;
  /** The charge already sent the creator's share to their own Stripe account: do not credit the wallet too. */
  paidCreatorDirectly: boolean;
}

export interface ContentPurchaseRow {
  id: string;
  user_id: string;
  content_id: string;
  content_type: string;
  price_paid: number | string;
  currency: string;
  platform_fee: number | string;
  creator_earnings: number | string;
  transaction_id: string;
  status: string;
  purchased_at: string | null;
  download_count: number | null;
}

export type RecordSaleResult =
  | { outcome: 'recorded' | 'already_recorded'; purchase: ContentPurchaseRow }
  /** This payment was refunded, so it no longer gives access. */
  | { outcome: 'refunded' }
  /** The buyer already owns it through a different payment: they have paid twice. */
  | { outcome: 'owned_by_other_payment' }
  | { outcome: 'failed'; error: unknown };

const UNIQUE_VIOLATION = '23505';

function cents(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n / 100 : null;
}

function amount(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Null when the payment is not a track/album sale. Both checkout routes set the *_amount keys, in cents. */
export function contentSaleFromPaymentIntent(pi: Stripe.PaymentIntent): ContentSale | null {
  const m = pi.metadata || {};
  if (!m.buyer_id || !m.creator_id || !m.content_id) return null;
  if (m.content_type !== 'track' && m.content_type !== 'album') return null;

  const price = pi.amount / 100;
  const platformFee =
    cents(m.platform_fee_amount) ?? amount(m.platform_fee) ?? Math.round(price * PLATFORM_FEE_DECIMAL * 100) / 100;

  return {
    transactionId: pi.id,
    buyerId: m.buyer_id,
    creatorId: m.creator_id,
    contentId: m.content_id,
    contentType: m.content_type,
    price,
    platformFee,
    creatorEarnings:
      cents(m.creator_payout_amount) ?? amount(m.creator_earnings) ?? Math.round((price - platformFee) * 100) / 100,
    currency: pi.currency.toUpperCase(),
    paidCreatorDirectly: Boolean(pi.transfer_data?.destination),
  };
}

export async function findPurchaseByTransaction(
  service: SupabaseClient,
  transactionId: string
): Promise<ContentPurchaseRow | null> {
  const { data, error } = await service
    .from('content_purchases')
    .select('*')
    .eq('transaction_id', transactionId)
    .maybeSingle();
  if (error) throw error;
  return data as ContentPurchaseRow | null;
}

function resultForExisting(purchase: ContentPurchaseRow): RecordSaleResult {
  return purchase.status === 'refunded' ? { outcome: 'refunded' } : { outcome: 'already_recorded', purchase };
}

export async function recordContentSale(
  service: SupabaseClient,
  sale: ContentSale,
  paymentMethodType: string | null = null
): Promise<RecordSaleResult> {
  try {
    const existing = await findPurchaseByTransaction(service, sale.transactionId);
    if (existing) return resultForExisting(existing);

    const row = {
      user_id: sale.buyerId,
      content_id: sale.contentId,
      content_type: sale.contentType,
      price_paid: sale.price,
      currency: sale.currency,
      platform_fee: sale.platformFee,
      creator_earnings: sale.creatorEarnings,
      transaction_id: sale.transactionId,
      status: 'completed',
      payment_method_type: paymentMethodType,
    };

    const inserted = await service.from('content_purchases').insert(row).select().single();
    let purchase = inserted.data as ContentPurchaseRow | null;

    if (inserted.error) {
      if (inserted.error.code !== UNIQUE_VIOLATION) return { outcome: 'failed', error: inserted.error };

      // One row per buyer and item. Either the other path recorded this same payment a moment ago...
      const raced = await findPurchaseByTransaction(service, sale.transactionId);
      if (raced) return resultForExisting(raced);

      // ...or the buyer was refunded earlier and has bought it again...
      purchase = await replaceRefundedPurchase(service, sale, row);
      if (!purchase) {
        const replacedByOtherPath = await findPurchaseByTransaction(service, sale.transactionId);
        if (replacedByOtherPath) return resultForExisting(replacedByOtherPath);
        // ...or they own it through a different payment.
        console.error('[content-sale] buyer charged for something they already own:', sale.transactionId);
        return { outcome: 'owned_by_other_payment' };
      }
    }

    if (!purchase) return { outcome: 'failed', error: new Error('Purchase insert returned no row') };

    await creditCreator(service, sale);
    await recordPlatformRevenue(service, sale, paymentMethodType);
    await bumpSalesCounts(service, sale.contentType, sale.contentId, 1, sale.price);
    await notifySale(service, sale);

    return { outcome: 'recorded', purchase };
  } catch (error) {
    console.error('[content-sale] record failed:', sale.transactionId, error);
    return { outcome: 'failed', error };
  }
}

async function replaceRefundedPurchase(
  service: SupabaseClient,
  sale: ContentSale,
  row: Record<string, unknown>
): Promise<ContentPurchaseRow | null> {
  // A payment that was already credited once is an old, refunded one being sent again.
  const { data: alreadyUsed, error: usedError } = await service
    .from('wallet_transactions')
    .select('id')
    .eq('reference_id', sale.transactionId)
    .eq('transaction_type', 'content_sale')
    .limit(1);
  if (usedError) throw usedError;
  if (alreadyUsed?.length) return null;

  const { data, error } = await service
    .from('content_purchases')
    .update({ ...row, purchased_at: new Date().toISOString(), download_count: 0 })
    .eq('user_id', sale.buyerId)
    .eq('content_id', sale.contentId)
    .eq('content_type', sale.contentType)
    .eq('status', 'refunded')
    .select()
    .maybeSingle();
  if (error) throw error;
  return data as ContentPurchaseRow | null;
}

async function creditCreator(service: SupabaseClient, sale: ContentSale): Promise<void> {
  if (sale.paidCreatorDirectly) return;

  const credit = () =>
    service.rpc('add_wallet_transaction', {
      user_uuid: sale.creatorId,
      transaction_type: 'content_sale',
      amount: sale.creatorEarnings,
      description: 'Sale: Content purchase',
      reference_id: sale.transactionId,
      metadata: {
        content_id: sale.contentId,
        content_type: sale.contentType,
        buyer_id: sale.buyerId,
        original_price: sale.price,
        platform_fee: sale.platformFee,
      },
      p_currency: sale.currency,
      p_stripe_payment_intent_id: sale.transactionId,
    });

  // Safe to repeat: the function returns the existing entry for the same reference.
  let { error } = await credit();
  if (error) ({ error } = await credit());
  if (error) console.error('[content-sale] CREATOR NOT CREDITED, fix by hand:', sale.transactionId, error);
}

async function recordPlatformRevenue(
  service: SupabaseClient,
  sale: ContentSale,
  paymentMethodType: string | null
): Promise<void> {
  const { error } = await service.rpc('insert_platform_revenue', {
    p_charge_type: sale.contentType === 'album' ? 'album_sale' : 'audio_sale',
    p_gross_amount: Math.round(sale.price * 100),
    p_platform_fee_amount: Math.round(sale.platformFee * 100),
    p_platform_fee_percent: PLATFORM_FEE_PERCENT,
    p_creator_payout_amount: Math.round(sale.creatorEarnings * 100),
    p_stripe_payment_intent_id: sale.transactionId,
    p_reference_id: sale.contentId,
    p_creator_user_id: sale.creatorId,
    p_currency: sale.currency,
    p_payment_method_type: paymentMethodType,
  });
  if (error) console.error('[content-sale] platform revenue not recorded:', sale.transactionId, error);
}

async function bumpSalesCounts(
  service: SupabaseClient,
  contentType: string,
  contentId: string,
  sales: 1 | -1,
  price: number
): Promise<void> {
  const table = contentType === 'album' ? 'albums' : 'audio_tracks';
  const { data } = await service.from(table).select('total_sales_count, total_revenue').eq('id', contentId).maybeSingle();
  if (!data) return;
  const { error } = await service
    .from(table)
    .update({
      total_sales_count: Math.max(0, Number(data.total_sales_count || 0) + sales),
      total_revenue: Math.max(0, Math.round((Number(data.total_revenue || 0) + sales * price) * 100) / 100),
    })
    .eq('id', contentId);
  if (error) console.error('[content-sale] sales counts not updated:', contentId, error);
}

async function notifySale(service: SupabaseClient, sale: ContentSale): Promise<void> {
  let title = 'Content';
  try {
    const table = sale.contentType === 'album' ? 'albums' : 'audio_tracks';
    const { data: item } = await service.from(table).select('title').eq('id', sale.contentId).maybeSingle();
    title = item?.title || title;

    const profile = async (id: string) =>
      (await service.from('profiles').select('email, username, display_name').eq('id', id).maybeSingle()).data;
    const [buyer, creator] = await Promise.all([profile(sale.buyerId), profile(sale.creatorId)]);
    const site = process.env.NEXT_PUBLIC_SITE_URL || 'https://www.soundbridge.live';

    if (buyer?.email) {
      await SendGridService.sendPurchaseConfirmationEmail({
        to: buyer.email,
        userName: buyer.display_name || buyer.username || 'User',
        contentTitle: title,
        creatorName: creator?.display_name || creator?.username || 'Creator',
        pricePaid: sale.price,
        currency: sale.currency,
        transactionId: sale.transactionId,
        purchaseDate: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
        libraryUrl: `${site}/user/purchases`,
      });
    }
    if (creator?.email) {
      await SendGridService.sendSaleNotificationEmail({
        to: creator.email,
        creatorName: creator.display_name || creator.username || 'Creator',
        contentTitle: title,
        buyerUsername: buyer?.username || 'User',
        amountEarned: sale.creatorEarnings,
        currency: sale.currency,
        analyticsUrl: `${site}/creator/sales`,
      });
    }
  } catch (error) {
    console.error('[content-sale] email:', error);
  }

  void notifyCreatorContentPurchasePush({
    creatorId: sale.creatorId,
    buyerId: sale.buyerId,
    contentId: sale.contentId,
    contentType: sale.contentType,
    title,
    amount: sale.price,
    currency: sale.currency,
  }).catch((error) => console.error('[content-sale] push:', error));
}

export type RefundResult = 'refunded' | 'already_refunded' | 'partial_ignored' | 'not_a_content_sale';

/**
 * Full refund: the buyer loses access and the creator gives back exactly what they were credited.
 * Partial refunds change nothing here and are logged for a person to handle.
 * Throws if it could not finish, so the webhook can answer with an error and Stripe tries again.
 */
export async function refundContentSale(service: SupabaseClient, charge: Stripe.Charge): Promise<RefundResult> {
  const transactionId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!transactionId) return 'not_a_content_sale';

  const purchase = await findPurchaseByTransaction(service, transactionId);
  if (!purchase) return 'not_a_content_sale';

  if (!charge.refunded) {
    console.warn('[content-sale] partial refund, needs a person:', transactionId);
    return 'partial_ignored';
  }

  // Only one caller can move the row from completed to refunded, so the steps below run once.
  const { data: claimed, error: claimError } = await service
    .from('content_purchases')
    .update({ status: 'refunded' })
    .eq('id', purchase.id)
    .eq('transaction_id', transactionId)
    .eq('status', 'completed')
    .select('id')
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return 'already_refunded';

  try {
    await debitCreator(service, transactionId, charge.id);
  } catch (error) {
    // Undo the claim so Stripe's retry does the whole refund. The debit itself cannot repeat.
    await service.from('content_purchases').update({ status: 'completed' }).eq('id', purchase.id);
    throw error;
  }

  await reversePlatformRevenue(service, transactionId, charge.id);
  await bumpSalesCounts(service, purchase.content_type, purchase.content_id, -1, Number(purchase.price_paid));
  return 'refunded';
}

async function debitCreator(service: SupabaseClient, transactionId: string, chargeId: string): Promise<void> {
  // Take back what was really credited, from whoever was credited. No credit means nothing to take back.
  const { data: credit, error } = await service
    .from('wallet_transactions')
    .select('user_id, amount, currency')
    .eq('reference_id', transactionId)
    .eq('transaction_type', 'content_sale')
    .maybeSingle();
  if (error) throw error;
  if (!credit) {
    console.warn('[content-sale] refund of a sale that was never credited:', transactionId);
    return;
  }

  const { error: debitError } = await service.rpc('add_wallet_transaction', {
    user_uuid: credit.user_id,
    transaction_type: 'refund',
    amount: -Number(credit.amount),
    description: 'Refund: Content purchase',
    reference_id: chargeId,
    p_currency: credit.currency,
    p_stripe_payment_intent_id: transactionId,
  });
  if (debitError) throw debitError;
}

async function reversePlatformRevenue(service: SupabaseClient, transactionId: string, chargeId: string): Promise<void> {
  const { data: revenue } = await service
    .from('platform_revenue')
    .select('*')
    .eq('stripe_payment_intent_id', transactionId)
    .maybeSingle();
  if (!revenue) return;
  const { error } = await service.rpc('insert_platform_revenue', {
    p_charge_type: revenue.charge_type,
    p_gross_amount: -revenue.gross_amount,
    p_platform_fee_amount: -revenue.platform_fee_amount,
    p_platform_fee_percent: revenue.platform_fee_percent,
    p_creator_payout_amount: -revenue.creator_payout_amount,
    // The charge id keeps this row unique: the function allows one row per id.
    p_stripe_payment_intent_id: chargeId,
    p_reference_id: revenue.reference_id,
    p_creator_user_id: revenue.creator_user_id,
    p_currency: revenue.currency,
    p_payment_method_type: revenue.payment_method_type,
  });
  if (error) console.error('[content-sale] platform revenue not reversed:', transactionId, error);
}
