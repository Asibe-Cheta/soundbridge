import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';
import { stripe } from '@/src/lib/stripe';
import { notifyEventCancelled } from '@/src/lib/event-lifecycle-notifications';
import { CANCELLATION_REASONS, formatRefund, refundEventTickets, type PaymentRefund } from '@/src/lib/event-ticket-refunds';

export const maxDuration = 300;

/**
 * POST /api/events/[id]/cancel  { cancellationReason }
 * The organiser cancels their event and every buyer is refunded in full. If some refunds fail,
 * sending the same request again retries only those.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 });

    const eventId = (await params).id;
    const reason = (await request.json().catch(() => ({})))?.cancellationReason;
    if (typeof reason !== 'string' || !Object.hasOwn(CANCELLATION_REASONS, reason)) {
      return NextResponse.json({ error: 'Please choose why you are cancelling.', allowed: Object.keys(CANCELLATION_REASONS) }, { status: 400 });
    }
    if (!stripe) return NextResponse.json({ error: 'Payment system not configured' }, { status: 500 });

    const service = createServiceClient();
    const { data: event, error: eventError } = await service
      .from('events')
      .select('id, creator_id, title, status, event_date, cancellation_reason')
      .eq('id', eventId)
      .maybeSingle();
    if (eventError) throw new Error(eventError.message);
    if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    if (event.creator_id !== user.id) return NextResponse.json({ error: 'Only the organiser can cancel this event.' }, { status: 403 });
    // A finished event is not refunded from here: that needs a person to look at it.
    // A cancelled event can be sent again, to retry refunds that failed.
    if (event.status !== 'cancelled' && new Date(event.event_date).getTime() < Date.now()) {
      return NextResponse.json({ error: 'This event has already taken place, so it can’t be cancelled. If something went wrong, email contact@soundbridge.live.' }, { status: 400 });
    }

    // Only one request wins this, so buyers are told once even if the button is pressed twice.
    const { data: cancelled, error: cancelError } = await service
      .from('events')
      .update({ status: 'cancelled', cancellation_reason: reason, cancelled_at: new Date().toISOString(), cancelled_by: user.id })
      .eq('id', eventId)
      .neq('status', 'cancelled')
      .select('id');
    if (cancelError) throw new Error(cancelError.message);
    if (cancelled?.length) {
      // Before the refunds: it looks for buyers whose tickets are still open.
      await notifyEventCancelled(service, { eventId, eventTitle: event.title }).catch((e) => console.error('[event-cancel] notify:', e));
    }

    const refunds = await refundEventTickets(service, stripe, eventId);
    const failed = refunds.filter((r) => !r.ok);
    const savedReason = (cancelled?.length ? reason : event.cancellation_reason) as keyof typeof CANCELLATION_REASONS;
    await emailBuyers(service, event, CANCELLATION_REASONS[savedReason] ?? '', refunds.filter((r) => r.ok && r.amountMinor > 0));

    return NextResponse.json({
      success: failed.length === 0,
      eventId,
      message: failed.length
        ? `Event cancelled, but ${failed.length} of ${refunds.length} refunds failed. Send the request again to retry them.`
        : 'Event cancelled and all refunds started',
      refunds: {
        total: refunds.length,
        successful: refunds.length - failed.length,
        failed: failed.length,
        failures: failed.map((f) => ({ ticketCodes: f.ticketCodes })),
      },
    });
  } catch (error) {
    console.error('[event-cancel]', error);
    return NextResponse.json({ error: 'Could not cancel this event. Please try again, or email contact@soundbridge.live.' }, { status: 500 });
  }
}

async function emailBuyers(
  service: ReturnType<typeof createServiceClient>,
  event: { title: string; event_date: string },
  cancellationReason: string,
  refunds: PaymentRefund[],
) {
  if (!refunds.length) return;
  const { SubscriptionEmailService } = await import('@/src/services/SubscriptionEmailService');
  for (const refund of refunds) {
    try {
      // profiles has no email column: it lives with the login.
      const [{ data: auth }, { data: profile }] = await Promise.all([
        service.auth.admin.getUserById(refund.userId),
        service.from('profiles').select('display_name').eq('id', refund.userId).maybeSingle(),
      ]);
      if (!auth?.user?.email) continue;
      await SubscriptionEmailService.sendEventCancellation({
        userEmail: auth.user.email,
        userName: profile?.display_name || 'there',
        eventTitle: event.title,
        eventDate: event.event_date,
        ticketCodes: refund.ticketCodes,
        refundAmount: formatRefund(refund.amountMinor, refund.currency),
        cancellationReason,
      });
    } catch (e) {
      console.error('[event-cancel] email:', refund.paymentId, (e as Error).message);
    }
  }
}
