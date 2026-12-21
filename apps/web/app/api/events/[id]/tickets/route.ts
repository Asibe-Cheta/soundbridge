import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
};

/**
 * GET /api/events/[id]/tickets
 * Get ticket sales for an event (organizer only)
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Authenticate user
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: corsHeaders }
      );
    }

    const resolvedParams = await params;
    const eventId = resolvedParams.id;

    // Verify user is the event creator
    const { data: event, error: eventError } = await supabase
      .from('events')
      .select('id, title, creator_id, price_gbp, price_ngn, price_ghs, max_attendees, current_attendees')
      .eq('id', eventId)
      .single();

    if (eventError || !event) {
      return NextResponse.json(
        { error: 'Event not found' },
        { status: 404, headers: corsHeaders }
      );
    }

    // Check if user is the event creator
    if (event.creator_id !== user.id) {
      return NextResponse.json(
        { error: 'Forbidden: You are not the event organizer' },
        { status: 403, headers: corsHeaders }
      );
    }

    // Fetch all tickets for this event
    const { data: tickets, error: ticketsError } = await supabase
      .from('purchased_event_tickets')
      .select(`
        id,
        ticket_code,
        quantity,
        amount_paid,
        currency,
        purchase_date,
        status,
        payment_intent_id,
        platform_fee_amount,
        organizer_amount,
        user_id,
        profiles:user_id (
          display_name,
          username
        )
      `)
      .eq('event_id', eventId)
      .order('purchase_date', { ascending: false });

    if (ticketsError) {
      console.error('Error fetching tickets:', ticketsError);
      return NextResponse.json(
        { error: 'Failed to fetch tickets' },
        { status: 500, headers: corsHeaders }
      );
    }

    // Calculate statistics
    const activeTickets = tickets?.filter(t => t.status === 'active' || t.status === 'used') || [];
    const totalTicketsSold = activeTickets.reduce((sum, t) => sum + (t.quantity || 1), 0);
    const refundedTickets = tickets?.filter(t => t.status === 'refunded') || [];

    // One event can sell in several currencies, and those must never be added together.
    // Amounts are stored in pounds, naira or cedis, not in pence.
    const fallbackCurrency = event.price_gbp > 0 ? 'GBP' : event.price_ngn > 0 ? 'NGN' : event.price_ghs > 0 ? 'GHS' : 'GBP';
    const totalsByCurrency = (rows: Array<{ currency: string }>, field: 'organizer_amount' | 'amount_paid') => {
      const minor: Record<string, number> = {};
      for (const row of rows as any[]) {
        minor[row.currency] = (minor[row.currency] ?? 0) + Math.round(Number(row[field]) * 100);
      }
      if (rows.length === 0) minor[fallbackCurrency] = 0;
      return Object.entries(minor).map(([currency, total]) => ({ currency, amount: total / 100 }));
    };

    // Format tickets for response
    const formattedTickets = tickets?.map((ticket: any) => ({
      id: ticket.id,
      ticket_code: ticket.ticket_code,
      buyer_name: ticket.profiles?.display_name || ticket.profiles?.username || 'Unknown',
      quantity: ticket.quantity,
      amount_paid: ticket.amount_paid,
      currency: ticket.currency,
      organizer_amount: ticket.organizer_amount,
      platform_fee: ticket.platform_fee_amount,
      purchase_date: ticket.purchase_date,
      status: ticket.status,
      payment_intent_id: ticket.payment_intent_id,
    })) || [];

    return NextResponse.json(
      {
        event: {
          id: event.id,
          title: event.title,
          max_attendees: event.max_attendees,
          current_attendees: event.current_attendees,
        },
        statistics: {
          total_tickets_sold: totalTicketsSold,
          revenue: totalsByCurrency(activeTickets, 'organizer_amount'),
          refunded: totalsByCurrency(refundedTickets, 'amount_paid'),
          active_tickets: activeTickets.length,
          refunded_tickets: refundedTickets.length,
          remaining_capacity: event.max_attendees ? event.max_attendees - totalTicketsSold : null,
        },
        tickets: formattedTickets,
      },
      { headers: corsHeaders }
    );

  } catch (error: any) {
    console.error('Error fetching event tickets:', error);
    return NextResponse.json(
      {
        error: 'Failed to fetch event tickets',
        details: error.message
      },
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, {
    status: 200,
    headers: corsHeaders,
  });
}
