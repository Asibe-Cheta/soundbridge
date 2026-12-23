/** Messages shown when an organiser tries to delete an event that has sold tickets. */
export const EVENT_HAS_TICKETS_CODE = 'EVENT_HAS_TICKETS';

export function eventHasTicketsMessage(eventDate: string | null | undefined, now = new Date(), status?: string | null): string {
  if (status === 'cancelled') {
    return 'This event was cancelled and its buyers refunded, so it can’t be deleted. It stays in your events as a record of your sales.';
  }
  const isPast = eventDate ? new Date(eventDate).getTime() < now.getTime() : false;
  return isPast
    ? 'Tickets were sold for this event, so it can’t be deleted. It stays in your past events as a record of your sales.'
    : 'People have bought tickets for this event, so it can’t be deleted. To call it off, use Cancel event instead: every buyer is refunded in full.';
}

export function isEventHasTicketsError(error: { message?: string } | null | undefined): boolean {
  return Boolean(error?.message?.includes(EVENT_HAS_TICKETS_CODE));
}
