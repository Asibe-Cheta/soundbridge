import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';
import { notifyEventPostponed, didEventDateChange } from '@/src/lib/event-lifecycle-notifications';
import { EVENT_HAS_TICKETS_CODE, eventHasTicketsMessage, isEventHasTicketsError } from '@/src/lib/event-delete';

// Same mapping POST /api/events applies before insert — kept identical so an edit form
// reusing the creation form's category picker (mobile-friendly labels) doesn't need its
// own copy of this map or to know the underlying DB enum values.
const EVENT_CATEGORY_MAP: Record<string, string> = {
  'Music Concert': 'Secular',
  'Birthday Party': 'Other',
  'Carnival': 'Carnival',
  'Get Together': 'Other',
  'Music Karaoke': 'Secular',
  'Comedy Night': 'Other',
  'Gospel Concert': 'Gospel',
  'Instrumental': 'Classical',
  'Jazz Room': 'Jazz',
  'Workshop': 'Other',
  'Conference': 'Conference',
  'Festival': 'Carnival',
  'Other': 'Other',
};

// Union of the DB enum values and every possible EVENT_CATEGORY_MAP output — accepts
// either a raw enum value or one of the mobile-friendly labels above (already normalized
// by the time this is checked).
const VALID_EVENT_CATEGORIES = [
  'Christian', 'Secular', 'Carnival', 'Gospel', 'Hip-Hop',
  'Afrobeat', 'Jazz', 'Classical', 'Rock', 'Pop', 'Other', 'Conference',
];

// Only these columns may be changed via PUT/PATCH — matches exactly what POST accepts on
// create, minus creation-only fields (creator_id, current_attendees, the disclaimer pair).
// Prevents a client from mass-assigning arbitrary columns through an update body.
const EVENT_UPDATABLE_FIELDS = [
  'title', 'description', 'event_date', 'location', 'venue', 'category',
  'city', 'country', 'latitude', 'longitude',
  'price_gbp', 'price_ngn', 'max_attendees', 'image_url',
] as const;

/**
 * Normalizes category (if present) through EVENT_CATEGORY_MAP and strips any field not in
 * EVENT_UPDATABLE_FIELDS. Returns an error string if category is present but invalid after
 * normalization, otherwise null.
 */
function sanitizeEventUpdate(rawBody: Record<string, unknown>): { data: Record<string, unknown>; error: string | null } {
  const data: Record<string, unknown> = {};
  for (const field of EVENT_UPDATABLE_FIELDS) {
    if (rawBody[field] !== undefined) {
      data[field] = rawBody[field];
    }
  }

  if (typeof data.category === 'string') {
    const normalized = EVENT_CATEGORY_MAP[data.category] || data.category;
    if (!VALID_EVENT_CATEGORIES.includes(normalized)) {
      return { data, error: 'Invalid category' };
    }
    data.category = normalized;
  }

  return { data, error: null };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, user: viewer } = await getSupabaseRouteClient(request, false);
    const resolvedParams = await params;
    const blockedUserIds = new Set<string>();
    if (viewer?.id) {
      const service = createServiceClient();
      const { data: blockRows } = await service
        .from('user_blocks')
        .select('blocker_id, blocked_id')
        .or(`blocker_id.eq.${viewer.id},blocked_id.eq.${viewer.id}`);
      for (const row of blockRows ?? []) {
        if (row.blocker_id === viewer.id) blockedUserIds.add(row.blocked_id);
        if (row.blocked_id === viewer.id) blockedUserIds.add(row.blocker_id);
      }
    }

    const { data: event, error } = await supabase
      .from('events')
      .select(`
        *,
        creator:profiles!events_creator_id_fkey(
          id,
          username,
          display_name,
          avatar_url,
          banner_url,
          bio,
          location,
          country,
          social_links
        ),
        attendees:event_attendees(
          user_id,
          status,
          created_at,
          updated_at,
          user:profiles(
            id,
            username,
            display_name,
            avatar_url
          )
        )
      `)
      .eq('id', resolvedParams.id)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        return NextResponse.json(
          { error: 'Event not found' },
          { status: 404 }
        );
      }
      console.error('Event fetch error:', error);
      return NextResponse.json(
        { error: 'Failed to fetch event' },
        { status: 500 }
      );
    }

    const visibleAttendees = blockedUserIds.size > 0
      ? (event.attendees || []).filter((a: { user_id: string }) => !blockedUserIds.has(a.user_id))
      : (event.attendees || []);

    // Transform event data
    const transformedEvent = {
      ...event,
      attendees: visibleAttendees,
      attendeeCount: visibleAttendees.length,
      attendingUsers: visibleAttendees.filter((a: { status: string }) => a.status === 'attending') || [],
      interestedUsers: visibleAttendees.filter((a: { status: string }) => a.status === 'interested') || [],
      formattedDate: formatEventDate(event.event_date),
      formattedPrice: formatPrice(event.price_gbp, event.price_ngn),
      isFeatured: isFeaturedEvent(event),
      rating: calculateEventRating()
    };

    return NextResponse.json({
      success: true,
      event: transformedEvent
    });
  } catch (error) {
    console.error('Event fetch API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    const resolvedParams = await params;

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }

    // Verify user owns the event
    const { data: existingEvent, error: fetchError } = await supabase
      .from('events')
      .select('creator_id, title, event_date')
      .eq('id', resolvedParams.id)
      .single();

    if (fetchError || !existingEvent) {
      return NextResponse.json(
        { error: 'Event not found' },
        { status: 404 }
      );
    }

    if (existingEvent.creator_id !== user.id) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 403 }
      );
    }

    const rawBody = await request.json();

    // Validate date if provided
    if (rawBody.event_date) {
      const eventDate = new Date(rawBody.event_date);
      if (isNaN(eventDate.getTime())) {
        return NextResponse.json(
          { error: 'Invalid event date' },
          { status: 400 }
        );
      }
    }

    const { data: updateData, error: sanitizeError } = sanitizeEventUpdate(rawBody);
    if (sanitizeError) {
      return NextResponse.json({ error: sanitizeError }, { status: 400 });
    }

    // Update event
    const { data: event, error: updateError } = await supabase
      .from('events')
      .update(updateData)
      .eq('id', resolvedParams.id)
      .select(`
        *,
        creator:profiles!events_creator_id_fkey(
          id,
          username,
          display_name,
          avatar_url,
          banner_url
        )
      `)
      .single();

    if (updateError) {
      console.error('Event update error:', updateError);
      return NextResponse.json(
        { error: 'Failed to update event' },
        { status: 500 }
      );
    }

    // Notify existing ticket holders if the date actually changed -- never
    // block the response on this, the event is already saved either way.
    if (rawBody.event_date && didEventDateChange(existingEvent.event_date, event.event_date)) {
      try {
        const service = createServiceClient();
        const pushResult = await notifyEventPostponed(service, {
          eventId: resolvedParams.id,
          eventTitle: event.title,
          newEventDate: event.event_date,
        });
        console.log(`🔔 Postponement push/in-app sent to ${pushResult.notified_count} ticket holders`);
      } catch (notifyError) {
        console.error('❌ Error sending postponement push/in-app notifications:', notifyError);
      }
    }

    // Transform event data
    const transformedEvent = {
      ...event,
      attendeeCount: 0,
      formattedDate: formatEventDate(event.event_date),
      formattedPrice: formatPrice(event.price_gbp, event.price_ngn),
      isFeatured: isFeaturedEvent(event),
      rating: calculateEventRating()
    };

    return NextResponse.json({
      success: true,
      event: transformedEvent
    });
  } catch (error) {
    console.error('Event update API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    const resolvedParams = await params;

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }

    // Verify user owns the event
    const { data: existingEvent, error: fetchError } = await supabase
      .from('events')
      .select('creator_id, title, event_date')
      .eq('id', resolvedParams.id)
      .single();

    if (fetchError || !existingEvent) {
      return NextResponse.json(
        { error: 'Event not found' },
        { status: 404 }
      );
    }

    if (existingEvent.creator_id !== user.id) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 403 }
      );
    }

    const rawBody = await request.json();

    if (rawBody.event_date) {
      const eventDate = new Date(rawBody.event_date);
      if (isNaN(eventDate.getTime())) {
        return NextResponse.json(
          { error: 'Invalid event date' },
          { status: 400 }
        );
      }
    }

    const { data: updateData, error: sanitizeError } = sanitizeEventUpdate(rawBody);
    if (sanitizeError) {
      return NextResponse.json({ error: sanitizeError }, { status: 400 });
    }

    // Update event
    const { data: event, error: updateError } = await supabase
      .from('events')
      .update(updateData)
      .eq('id', resolvedParams.id)
      .select(`
        *,
        creator:profiles!events_creator_id_fkey(
          id,
          username,
          display_name,
          avatar_url,
          banner_url
        )
      `)
      .single();

    if (updateError) {
      console.error('Event update error:', updateError);
      return NextResponse.json(
        { error: 'Failed to update event' },
        { status: 500 }
      );
    }

    // Notify existing ticket holders if the date actually changed -- never
    // block the response on this, the event is already saved either way.
    if (rawBody.event_date && didEventDateChange(existingEvent.event_date, event.event_date)) {
      try {
        const service = createServiceClient();
        const pushResult = await notifyEventPostponed(service, {
          eventId: resolvedParams.id,
          eventTitle: event.title,
          newEventDate: event.event_date,
        });
        console.log(`🔔 Postponement push/in-app sent to ${pushResult.notified_count} ticket holders`);
      } catch (notifyError) {
        console.error('❌ Error sending postponement push/in-app notifications:', notifyError);
      }
    }

    // Transform event data
    const transformedEvent = {
      ...event,
      attendeeCount: 0,
      formattedDate: formatEventDate(event.event_date),
      formattedPrice: formatPrice(event.price_gbp, event.price_ngn),
      isFeatured: isFeaturedEvent(event),
      rating: calculateEventRating()
    };

    return NextResponse.json({
      success: true,
      event: transformedEvent
    });
  } catch (error) {
    console.error('Event update API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    const resolvedParams = await params;

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }

    // Verify user owns the event
    const { data: existingEvent, error: fetchError } = await supabase
      .from('events')
      .select('creator_id, event_date, status')
      .eq('id', resolvedParams.id)
      .single();

    if (fetchError || !existingEvent) {
      return NextResponse.json(
        { error: 'Event not found' },
        { status: 404 }
      );
    }

    if (existingEvent.creator_id !== user.id) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 403 }
      );
    }

    // Tickets of any status are money records, so an event with any sold ticket is kept.
    // Counted with the service client: the organiser's own view could miss rows.
    const service = createServiceClient();
    const { count: ticketCount, error: ticketsError } = await service
      .from('purchased_event_tickets')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', resolvedParams.id);

    if (ticketsError) {
      console.error('Error checking for purchased tickets:', ticketsError);
      return NextResponse.json(
        { error: 'Could not delete this event. Please try again.' },
        { status: 500 }
      );
    }

    const refuse = () => NextResponse.json(
      {
        error: eventHasTicketsMessage(existingEvent.event_date, new Date(), existingEvent.status),
        code: EVENT_HAS_TICKETS_CODE,
        purchasedTicketsCount: ticketCount ?? undefined,
      },
      { status: 409 }
    );

    if ((ticketCount ?? 0) > 0) return refuse();

    const { error: deleteError } = await supabase
      .from('events')
      .delete()
      .eq('id', resolvedParams.id);

    if (deleteError) {
      // A ticket bought a moment ago: the database refuses too.
      if (isEventHasTicketsError(deleteError)) return refuse();
      console.error('Event delete error:', deleteError);
      return NextResponse.json(
        { error: 'Could not delete this event. Please try again.' },
        { status: 500 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Event delete API error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

// Helper functions
function formatEventDate(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffTime = date.getTime() - now.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    return 'Today';
  } else if (diffDays === 1) {
    return 'Tomorrow';
  } else if (diffDays < 7) {
    return `${diffDays} days`;
  } else {
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  }
}

function formatPrice(priceGbp: number | null, priceNgn: number | null): string {
  if (priceGbp === 0 && priceNgn === 0) {
    return 'Free Entry';
  }

  if (priceGbp && priceGbp > 0) {
    return `£${priceGbp}`;
  }

  if (priceNgn && priceNgn > 0) {
    return `₦${priceNgn.toLocaleString()}`;
  }

  return 'Free Entry';
}

function isFeaturedEvent(event: { current_attendees?: number }): boolean {
  return (event.current_attendees || 0) > 100;
}

function calculateEventRating(): number {
  return 4.5 + Math.random() * 0.5;
} 