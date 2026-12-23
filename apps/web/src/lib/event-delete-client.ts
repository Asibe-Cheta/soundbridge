import { fetchWithSupabaseAuth } from './fetch-with-supabase-auth';

/**
 * Deletes an event through the server, which refuses when tickets were sold.
 * Never delete events straight from the browser: that skipped the check and removed paid tickets.
 */
export async function deleteEventViaApi(eventId: string): Promise<{ success: boolean; error: string | null }> {
  try {
    const response = await fetchWithSupabaseAuth(`/api/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
    const body = await response.json().catch(() => ({}));
    if (response.ok && body?.success !== false) return { success: true, error: null };
    return { success: false, error: typeof body?.error === 'string' ? body.error : 'Could not delete this event. Please try again.' };
  } catch {
    return { success: false, error: 'Could not delete this event. Please check your connection and try again.' };
  }
}
