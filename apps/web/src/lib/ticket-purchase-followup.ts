import type { SupabaseClient } from '@supabase/supabase-js';
import { incrementEventTicketSales } from '@/src/lib/event-analytics';
import { linkEventPromotionTicketPurchase } from '@/src/lib/event-promotion-tracking';
import { getPushTokensForUsers } from '@/src/lib/push-notifications';
import { getExpoPushClient } from '@/src/lib/expo-push-client';
import { SubscriptionEmailService } from '@/src/services/SubscriptionEmailService';
import type { PurchasedTicket } from '@/src/lib/ticket-purchase';

const SYMBOL: Record<string, string> = { GBP: '£', NGN: '₦', GHS: '₵' };

/**
 * Statistics, organiser notice and buyer email. Call only when finalizeTicketPurchase says created,
 * so they happen once. The tickets are already saved: a failure here is logged and never thrown.
 */
export async function followUpTicketPurchase(
  service: SupabaseClient,
  tickets: PurchasedTicket[],
  chargedMajor: number,
): Promise<void> {
  const [{ event_id: eventId, user_id: buyerId, currency, payment_intent_id: paymentId, purchase_date: purchaseDate }] = tickets;
  const step = (name: string, work: Promise<unknown>) => work.catch((e) => console.error(`[ticket-purchase] ${name}:`, paymentId, e));

  const { data: event } = await service.from('events').select('title, creator_id, event_date, location, venue').eq('id', eventId).maybeSingle();
  if (!event) return;

  const notifyOrganiser = async () => {
    const { data: buyer } = await service.from('profiles').select('display_name, username').eq('id', buyerId).maybeSingle();
    const title = `New ticket sold for ${event.title}`;
    const body = `${buyer?.display_name || buyer?.username || 'Someone'} bought ${tickets.length === 1 ? 'a ticket' : `${tickets.length} tickets`} to ${event.title}`;
    const { error } = await service.from('notifications').insert({
      user_id: event.creator_id, type: 'ticket_sold', title, body, related_id: eventId, related_type: 'event',
      action_url: `/events/${eventId}`, data: { eventId, ticketId: tickets[0].id }, read: false,
    });
    if (error) console.error('[ticket-purchase] notification:', paymentId, error.message);
    const token = (await getPushTokensForUsers(service, [event.creator_id])).get(event.creator_id);
    if (token) {
      await getExpoPushClient().sendPushNotificationsAsync([{
        to: token, sound: 'default', title, body, data: { type: 'event', eventId, action: 'VIEW_EVENT' }, channelId: 'events', priority: 'high',
      }]);
    }
  };

  const emailBuyer = async () => {
    const [{ data: buyer }, { data: organiser }, { data: organiserProfile }] = await Promise.all([
      service.auth.admin.getUserById(buyerId),
      service.auth.admin.getUserById(event.creator_id),
      service.from('profiles').select('display_name').eq('id', event.creator_id).maybeSingle(),
    ]);
    if (!buyer?.user?.email) return;
    const total = tickets.reduce((sum, t) => sum + Number(t.amount_paid), 0);
    await SubscriptionEmailService.sendTicketConfirmation({
      userEmail: buyer.user.email,
      userName: buyer.user.user_metadata?.full_name || buyer.user.email,
      eventTitle: event.title,
      eventDate: event.event_date,
      eventLocation: event.location,
      eventVenue: event.venue,
      ticketCodes: tickets.map((t) => t.ticket_code),
      quantity: tickets.length,
      amountPaid: `${SYMBOL[currency] ?? `${currency} `}${total.toFixed(2)}`,
      currency,
      purchaseDate,
      paymentIntentId: paymentId,
      organizerName: organiserProfile?.display_name,
      organizerEmail: organiser?.user?.email,
    });
  };

  await Promise.all([
    step('analytics', incrementEventTicketSales(service, eventId, tickets.length, chargedMajor)),
    step('promotion link', linkEventPromotionTicketPurchase(service, buyerId, eventId)),
    step('organiser notice', notifyOrganiser()),
    step('buyer email', emailBuyer()),
  ]);
}
