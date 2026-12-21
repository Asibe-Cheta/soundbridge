import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createClient } from '@supabase/supabase-js';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, x-authorization, x-auth-token, x-supabase-token',
};

/**
 * POST /api/events/validate-ticket
 * Validate a ticket code for event entry (used by event organizers/door staff)
 */
export async function POST(request: NextRequest) {
  try {
    // Authenticate user
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401, headers: corsHeaders }
      );
    }

    // Parse request body
    const body = await request.json();
    const { ticketCode } = body;

    // Validate required fields
    if (!ticketCode) {
      return NextResponse.json(
        { error: 'Missing required field: ticketCode' },
        { status: 400, headers: corsHeaders }
      );
    }

    // Lookup ticket by code
    const { data: ticket, error: ticketError } = await supabase
      .from('purchased_event_tickets')
      .select(`
        *,
        event:events(
          id,
          title,
          event_date,
          location,
          creator_id
        ),
        user:profiles!purchased_event_tickets_user_id_fkey(
          id,
          display_name,
          username
        )
      `)
      .eq('ticket_code', String(ticketCode).trim())
      .maybeSingle();

    // A fault on our side must never be shown at the door as a bad ticket.
    if (ticketError) {
      console.error('Error looking up ticket:', ticketError);
      return NextResponse.json(
        { error: 'Could not check this ticket. Please try again.' },
        { status: 500, headers: corsHeaders }
      );
    }

    if (!ticket) {
      return NextResponse.json(
        {
          valid: false,
          message: 'Invalid ticket code',
        },
        { headers: corsHeaders }
      );
    }

    // Check if ticket is active (not refunded or cancelled)
    if (ticket.status !== 'active' && ticket.status !== 'used') {
      return NextResponse.json(
        {
          valid: false,
          message: `Ticket is ${ticket.status}`,
        },
        { headers: corsHeaders }
      );
    }

    // Check if requesting user is the event organizer (authorization)
    const { data: event, error: eventError } = await supabase
      .from('events')
      .select('creator_id')
      .eq('id', ticket.event_id)
      .single();

    if (eventError || !event) {
      return NextResponse.json(
        { error: 'Event not found' },
        { status: 404, headers: corsHeaders }
      );
    }

    // Only event organizer can validate tickets
    if (event.creator_id !== user.id) {
      return NextResponse.json(
        { error: 'Not authorized to validate tickets for this event' },
        { status: 403, headers: corsHeaders }
      );
    }

    // Use service role client for updates
    const supabaseAdmin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // Only one scan can turn an active ticket into a used one, even if two happen together.
    const { data: claimed, error: updateError } = await supabaseAdmin
      .from('purchased_event_tickets')
      .update({
        status: 'used',
        used_at: new Date().toISOString(),
        validated_by: user.id,
      })
      .eq('id', ticket.id)
      .eq('status', 'active')
      .select('status, used_at')
      .maybeSingle();

    // Not saved means the ticket could be used again, so do not let anyone in on it.
    if (updateError) {
      console.error('Error updating ticket status:', updateError);
      return NextResponse.json(
        { error: 'Could not check this ticket. Please try again.' },
        { status: 500, headers: corsHeaders }
      );
    }

    let current = claimed;
    if (!current) {
      const { data: latest, error: latestError } = await supabaseAdmin
        .from('purchased_event_tickets')
        .select('status, used_at')
        .eq('id', ticket.id)
        .single();
      if (latestError) {
        console.error('Error re-reading ticket:', latestError);
        return NextResponse.json(
          { error: 'Could not check this ticket. Please try again.' },
          { status: 500, headers: corsHeaders }
        );
      }
      current = latest;
    }

    // Format response
    return NextResponse.json(
      {
        valid: Boolean(claimed),
        already_used: !claimed && current.status === 'used',
        ticket: {
          id: ticket.id,
          event_id: ticket.event_id,
          ticket_code: ticket.ticket_code,
          quantity: ticket.quantity,
          status: current.status,
          purchase_date: ticket.purchase_date,
          used_at: current.used_at,
          user: ticket.user ? {
            id: ticket.user.id,
            display_name: ticket.user.display_name || ticket.user.username,
          } : null,
          event: ticket.event ? {
            id: ticket.event.id,
            title: ticket.event.title,
            event_date: ticket.event.event_date,
            location: ticket.event.location,
          } : null,
        },
        message: claimed
          ? 'Valid ticket - Entry granted'
          : current.status === 'used'
            ? `Ticket already used${current.used_at ? ` at ${new Date(current.used_at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : ''}`
            : `Ticket is ${current.status}`,
      },
      { headers: corsHeaders }
    );

  } catch (error: any) {
    console.error('Error validating ticket:', error);
    return NextResponse.json(
      { 
        error: 'Failed to validate ticket',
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
