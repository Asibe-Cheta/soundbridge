/**
 * Event Notification Service
 * Handles push notification logic for featured events
 * Implements mobile team's requirements for smart event notifications
 */

import { Expo, ExpoPushMessage, ExpoPushTicket, ExpoPushReceipt } from 'expo-server-sdk';
import { createClient } from '@supabase/supabase-js';
import { getExpoPushClient } from '@/src/lib/expo-push-client';
import { incrementEventNotificationsSent } from '@/src/lib/event-analytics';
import { getPushToken, getPushTokensForUsers } from '@/src/lib/push-notifications';
import { isNotificationStale } from '@/src/lib/notification-staleness';

// Supabase client for server-side operations (lazy so build can run without env)
let _eventNotifSupabase: ReturnType<typeof createClient> | null = null;
function getSupabaseAdmin() {
  if (!_eventNotifSupabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      console.error('❌ Missing Supabase credentials for Event Notification Service');
      throw new Error('Supabase env not configured');
    }
    _eventNotifSupabase = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return _eventNotifSupabase;
}

// Types
interface Event {
  id: string;
  title: string;
  description: string | null;
  category: string;
  event_date: string;
  location: string;
  venue: string | null;
  latitude: number | null;
  longitude: number | null;
  notification_catchphrase: string | null;
  creator_id: string;
}

interface EventOrganizer {
  display_name: string;
  username: string;
}

interface MatchingUser {
  user_id: string;
  push_token: string;
  notification_radius_km: number;
  event_categories: string[];
  max_notifications_per_week: number;
  notifications_sent_this_week: number;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
}

interface NotificationStyle {
  type: 'organizer_focus' | 'event_type_focus' | 'catchphrase' | 'standard';
  title: string;
  body: string;
}

class EventNotificationService {
  /**
   * Queue notifications for a featured event
   * Called when an event is created/published with is_featured = true
   */
  async queueNotificationsForEvent(eventId: string): Promise<{ success: boolean; queued_count: number; error?: string }> {
    try {
      console.log(`📧 Queuing notifications for event: ${eventId}`);

      // Get event details
      const { data: event, error: eventError } = await getSupabaseAdmin()
        .from('events')
        .select(`
          *,
          creator:profiles!events_creator_id_fkey (
            display_name,
            username
          )
        `)
        .eq('id', eventId)
        .single();

      if (eventError || !event) {
        console.error('❌ Error fetching event:', eventError);
        return { success: false, queued_count: 0, error: 'Event not found' };
      }

      // Get matching users using the database function
      const { data: matchingUsers, error: usersError } = await getSupabaseAdmin()
        .rpc('get_matching_users_for_event', { p_event_id: eventId });

      if (usersError) {
        console.error('❌ Error fetching matching users:', usersError);
        return { success: false, queued_count: 0, error: usersError.message };
      }

      if (!matchingUsers || matchingUsers.length === 0) {
        console.log('ℹ️ No matching users found for this event');
        return { success: true, queued_count: 0 };
      }

      console.log(`✅ Found ${matchingUsers.length} matching users`);

      // Get organizer info
      const organizer = (event.creator as any)?.[0];

      // Queue notifications for each matching user
      const notifications = [];
      for (const user of matchingUsers) {
        // Check if already notified
        const { data: existingNotif } = await getSupabaseAdmin()
          .from('event_notifications')
          .select('id')
          .eq('user_id', user.user_id)
          .eq('event_id', eventId)
          .eq('notification_type', 'event_announcement')
          .single();

        if (existingNotif) {
          console.log(`⏭️ User ${user.user_id} already has notification for this event`);
          continue;
        }

        // Select notification style dynamically
        const notificationStyle = this.selectNotificationStyle(event, organizer);

        // Calculate scheduled time (respect quiet hours and advance days)
        const scheduledFor = this.calculateScheduledTime(
          user.quiet_hours_enabled,
          user.quiet_hours_start,
          user.quiet_hours_end
        );

        notifications.push({
          user_id: user.user_id,
          event_id: eventId,
          notification_type: 'event_announcement',
          notification_style: notificationStyle.type,
          title: notificationStyle.title,
          body: notificationStyle.body,
          status: 'queued',
          scheduled_for: scheduledFor,
        });
      }

      // Bulk insert notifications
      if (notifications.length > 0) {
        const { error: insertError } = await getSupabaseAdmin()
          .from('event_notifications')
          .insert(notifications);

        if (insertError) {
          console.error('❌ Error inserting notifications:', insertError);
          return { success: false, queued_count: 0, error: insertError.message };
        }

        // Update event notification status
        await getSupabaseAdmin()
          .from('events')
          .update({
            notification_sent: true,
            notification_sent_at: new Date().toISOString(),
            notification_count: notifications.length
          })
          .eq('id', eventId);
      }

      console.log(`✅ Queued ${notifications.length} notifications successfully`);

      return {
        success: true,
        queued_count: notifications.length
      };
    } catch (error) {
      console.error('❌ Error in queueNotificationsForEvent:', error);
      return {
        success: false,
        queued_count: 0,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Queue notifications for a newly uploaded track
   */
  async queueNotificationsForTrack(trackId: string): Promise<{ success: boolean; queued_count: number; error?: string }> {
    try {
      const { data: trackRow, error: trackError } = await getSupabaseAdmin()
        .from('audio_tracks')
        .select(`
          id,
          title,
          genre,
          creator_id,
          is_public,
          deleted_at,
          creator:profiles!audio_tracks_creator_id_fkey(
            display_name,
            username
          )
        `)
        .eq('id', trackId)
        .single();

      const track = trackRow as {
        genre: string | null;
        creator_id: string;
        is_public: boolean | null;
        deleted_at: string | null;
        creator: { display_name?: string; username?: string } | { display_name?: string; username?: string }[] | null;
      } | null;
      if (trackError || !track) {
        return { success: false, queued_count: 0, error: 'Track not found' };
      }

      if (!track.is_public || track.deleted_at) {
        return { success: true, queued_count: 0 };
      }

      const { data: matchingUsers, error: usersError } = await getSupabaseAdmin()
        .rpc('get_matching_users_for_track', { p_track_id: trackId });

      if (usersError) {
        return { success: false, queued_count: 0, error: usersError.message };
      }

      if (!matchingUsers || matchingUsers.length === 0) {
        return { success: true, queued_count: 0 };
      }

      const creator = [track.creator].flat()[0];
      const creatorName = creator?.display_name || creator?.username || 'An artist';
      const genreLabel = track.genre || 'music';

      // At most one new-track alert per creator per follower in 24 hours, so an album upload is one alert
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data: recent, error: recentError } = await getSupabaseAdmin()
        .from('track_notifications')
        .select('user_id, track:audio_tracks!inner(creator_id)')
        .eq('track.creator_id', track.creator_id)
        .gte('created_at', since);
      if (recentError) {
        return { success: false, queued_count: 0, error: recentError.message };
      }
      const recentlyAlerted = new Set((recent ?? []).map((row: { user_id: string }) => row.user_id));

      const notifications = [];
      for (const user of matchingUsers) {
        if (recentlyAlerted.has(user.user_id)) continue;

        const scheduledFor = this.calculateScheduledTime(
          user.quiet_hours_enabled,
          user.quiet_hours_start,
          user.quiet_hours_end
        );

        notifications.push({
          user_id: user.user_id,
          track_id: trackId,
          notification_type: 'track_release',
          title: `New music just dropped in ${genreLabel}.`,
          body: `${creatorName} just uploaded a new track we think you'll love. Give it a listen and show some love.`,
          status: 'queued',
          scheduled_for: scheduledFor,
        });
      }

      if (notifications.length > 0) {
        const { error: insertError } = await getSupabaseAdmin()
          .from('track_notifications')
          .upsert(notifications, { onConflict: 'user_id,track_id,notification_type', ignoreDuplicates: true });

        if (insertError) {
          return { success: false, queued_count: 0, error: insertError.message };
        }
      }

      return {
        success: true,
        queued_count: notifications.length,
      };
    } catch (error) {
      return {
        success: false,
        queued_count: 0,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  }

  /**
   * Send queued notifications (called by background job)
   * Processes notifications with status='queued' and scheduled_for <= NOW()
   */
  async sendQueuedNotifications(): Promise<{ success: boolean; sent_count: number; failed_count: number; stale_count: number }> {
    try {
      console.log('📤 Sending queued notifications...');

      // Get queued notifications ready to be sent
      const { data: notifications, error: fetchError } = await getSupabaseAdmin()
        .from('event_notifications')
        .select(`
          *,
          event:events (
            id,
            title,
            event_date,
            location
          )
        `)
        .eq('status', 'queued')
        .lte('scheduled_for', new Date().toISOString())
        .lt('retry_count', 3) // Max 3 retries
        .limit(100); // Process 100 at a time

      if (fetchError) {
        console.error('❌ Error fetching queued notifications:', fetchError);
        return { success: false, sent_count: 0, failed_count: 0, stale_count: 0 };
      }

      if (!notifications || notifications.length === 0) {
        console.log('ℹ️ No queued notifications to send');
        return { success: true, sent_count: 0, failed_count: 0, stale_count: 0 };
      }

      console.log(`📧 Processing ${notifications.length} queued notifications`);

      // Cancel anything that's sat unsent past the staleness cutoff before
      // even looking up a token for it -- a late "event announcement" is
      // often simply wrong by the time it would go out (event may have
      // passed). Not counted as sent or failed.
      let staleCount = 0;
      const liveNotifications: typeof notifications = [];
      for (const notification of notifications) {
        if (isNotificationStale(notification.scheduled_for)) {
          await this.updateNotificationStatus(notification.id, 'cancelled', null, 'stale: exceeded 72h before send');
          staleCount++;
        } else {
          liveNotifications.push(notification);
        }
      }

      if (liveNotifications.length === 0) {
        console.log('ℹ️ No queued notifications left to send after staleness cancellations');
        return { success: true, sent_count: 0, failed_count: 0, stale_count: staleCount };
      }

      // Get push tokens for users -- profiles.expo_push_token first, then
      // user_push_tokens for whoever's left (same precedence as
      // find_nearby_users_for_event / every other correct push path).
      const userIds = liveNotifications.map((n) => n.user_id);
      const tokenMap = await getPushTokensForUsers(getSupabaseAdmin(), userIds);

      // Prepare Expo push messages
      const messages: ExpoPushMessage[] = [];

      for (const notification of liveNotifications) {
        const pushToken = tokenMap.get(notification.user_id);

        if (!pushToken) {
          console.log(`⚠️ No push token found for user ${notification.user_id}`);
          // Mark as failed
          await this.updateNotificationStatus(notification.id, 'failed', null, 'No push token found');
          continue;
        }

        // Validate push token
        if (!Expo.isExpoPushToken(pushToken)) {
          console.log(`⚠️ Invalid push token for user ${notification.user_id}`);
          await this.updateNotificationStatus(notification.id, 'failed', null, 'Invalid push token');
          continue;
        }

        messages.push({
          to: pushToken,
          sound: 'default',
          title: notification.title,
          body: notification.body,
          data: {
            // Must be exactly 'event' or 'event_reminder' — mobile's handleDeepLink only
            // builds soundbridge://event/{eventId} for those two values; 'event.announcement'
            // silently matched nothing, so tapping the notification just opened the app.
            type: 'event',
            eventId: notification.event_id,
            notificationId: notification.id,
            action: 'VIEW_EVENT',
          },
          channelId: 'events',
          priority: 'high',
          badge: 1,
        });

      }

      if (messages.length === 0) {
        console.log('ℹ️ No valid messages to send');
        return { success: true, sent_count: 0, failed_count: 0, stale_count: staleCount };
      }

      // Send notifications in chunks
      const chunks = getExpoPushClient().chunkPushNotifications(messages);
      let sentCount = 0;
      let failedCount = 0;
      const sentByEvent = new Map<string, number>();

      for (const chunk of chunks) {
        try {
          const ticketChunk = await getExpoPushClient().sendPushNotificationsAsync(chunk);

          // Process tickets
          for (let i = 0; i < ticketChunk.length; i++) {
            const ticket = ticketChunk[i];
            const message = chunk[i];
            const notificationId = (message.data as { notificationId?: string } | undefined)?.notificationId;

            if (!notificationId) continue;

            if (ticket.status === 'ok') {
              // Mark as sent
              await this.updateNotificationStatus(
                notificationId,
                'sent',
                ticket.id,
                null
              );

              const notificationRow = notifications.find((n) => n.id === notificationId);
              if (notificationRow?.event_id) {
                sentByEvent.set(
                  notificationRow.event_id,
                  (sentByEvent.get(notificationRow.event_id) ?? 0) + 1,
                );
              }

              // Increment user notification count
              await getSupabaseAdmin().rpc('increment_user_notification_count', {
                p_user_id: notifications.find(n => n.id === notificationId)?.user_id
              });

              // Mirror into the app's canonical in-app-notification-feed table (same one
              // AdminDistributionScreen/MyCommunityScreen/AudioPlayerContext already write
              // to on mobile) — event_notifications alone never surfaced this push in the
              // user's Notifications screen, only as a device-level push.
              // notifications.type has a CHECK constraint — confirmed 'event' is allowed
              // ('event_announcement' is not), matching the same value used in the push
              // payload's data.type above.
              if (notificationRow) {
                const { error: notifInsertError } = await getSupabaseAdmin().from('notifications').insert({
                  user_id: notificationRow.user_id,
                  type: 'event',
                  title: notificationRow.title,
                  body: notificationRow.body,
                  related_id: notificationRow.event_id,
                  related_type: 'event',
                  action_url: `/events/${notificationRow.event_id}`,
                  data: { eventId: notificationRow.event_id, notificationId: notificationRow.id },
                  read: false,
                });
                if (notifInsertError) {
                  console.error('❌ Failed to insert in-app notification row:', notifInsertError);
                }
              }

              sentCount++;
            } else {
              // Mark as failed
              await this.updateNotificationStatus(
                notificationId,
                'failed',
                null,
                ticket.message
              );
              failedCount++;
            }
          }
        } catch (error) {
          console.error('❌ Error sending notification chunk:', error);
          failedCount += chunk.length;
        }
      }

      console.log(`✅ Sent ${sentCount} notifications, ${failedCount} failed`);

      for (const [eventId, count] of sentByEvent) {
        await incrementEventNotificationsSent(getSupabaseAdmin(), eventId, count);
      }

      return {
        success: true,
        sent_count: sentCount,
        failed_count: failedCount,
        stale_count: staleCount,
      };
    } catch (error) {
      console.error('❌ Error in sendQueuedNotifications:', error);
      return {
        success: false,
        sent_count: 0,
        failed_count: 0,
        stale_count: 0,
      };
    }
  }

  /**
   * Send queued track notifications (called by background job)
   */
  async sendQueuedTrackNotifications(): Promise<{ success: boolean; sent_count: number; failed_count: number; stale_count: number }> {
    try {
      const { data: notifications, error: fetchError } = await getSupabaseAdmin()
        .from('track_notifications')
        .select(`
          id,
          user_id,
          track_id,
          title,
          body,
          retry_count,
          scheduled_for,
          track:audio_tracks (
            id,
            title
          )
        `)
        .eq('status', 'queued')
        .lte('scheduled_for', new Date().toISOString())
        .lt('retry_count', 3)
        .limit(100);

      if (fetchError) {
        return { success: false, sent_count: 0, failed_count: 0, stale_count: 0 };
      }

      if (!notifications || notifications.length === 0) {
        return { success: true, sent_count: 0, failed_count: 0, stale_count: 0 };
      }

      // Cancel anything that's sat unsent past the staleness cutoff -- a
      // "new music just dropped" push days late is simply no longer true.
      let staleCount = 0;
      const liveNotifications: typeof notifications = [];
      for (const notification of notifications) {
        if (isNotificationStale(notification.scheduled_for)) {
          await this.updateTrackNotificationStatus(notification.id, 'cancelled', null, 'stale: exceeded 72h before send', notification.retry_count || 0);
          staleCount++;
        } else {
          liveNotifications.push(notification);
        }
      }

      if (liveNotifications.length === 0) {
        return { success: true, sent_count: 0, failed_count: 0, stale_count: staleCount };
      }

      // profiles.expo_push_token first, then user_push_tokens -- same
      // precedence as find_nearby_users_for_event / every other correct
      // push path (this previously read user_push_tokens only).
      const userIds = liveNotifications.map((n) => n.user_id);
      const tokenMap = await getPushTokensForUsers(getSupabaseAdmin(), userIds);

      const messages: ExpoPushMessage[] = [];

      for (const notification of liveNotifications) {
        const pushToken = tokenMap.get(notification.user_id);
        if (!pushToken) {
          await this.updateTrackNotificationStatus(
            notification.id,
            'failed',
            null,
            'No push token found',
            (notification.retry_count || 0) + 1
          );
          continue;
        }

        if (!Expo.isExpoPushToken(pushToken)) {
          await this.updateTrackNotificationStatus(
            notification.id,
            'failed',
            null,
            'Invalid push token',
            (notification.retry_count || 0) + 1
          );
          continue;
        }

        messages.push({
          to: pushToken,
          sound: 'default',
          title: notification.title,
          body: notification.body,
          data: {
            type: 'track.release',
            trackId: notification.track_id,
            notificationId: notification.id,
            action: 'LISTEN_NOW',
          },
          channelId: 'music',
          priority: 'high',
          badge: 1,
        });

      }

      if (messages.length === 0) {
        return { success: true, sent_count: 0, failed_count: 0, stale_count: staleCount };
      }

      const chunks = getExpoPushClient().chunkPushNotifications(messages);
      let sentCount = 0;
      let failedCount = 0;

      for (const chunk of chunks) {
        try {
          const ticketChunk = await getExpoPushClient().sendPushNotificationsAsync(chunk);

          for (let i = 0; i < ticketChunk.length; i++) {
            const ticket = ticketChunk[i];
            const message = chunk[i];
            const notificationId = (message.data as { notificationId?: string } | undefined)?.notificationId;

            if (!notificationId) continue;

            if (ticket.status === 'ok') {
              await this.updateTrackNotificationStatus(notificationId, 'sent', ticket.id, null, 0);
              sentCount++;
            } else {
              const current = liveNotifications.find((n) => n.id === notificationId)?.retry_count || 0;
              await this.updateTrackNotificationStatus(
                notificationId,
                'failed',
                null,
                ticket.message,
                current + 1
              );
              failedCount++;
            }
          }
        } catch (error) {
          console.error('❌ Error sending track notification chunk:', error);
          failedCount += chunk.length;
        }
      }

      return {
        success: true,
        sent_count: sentCount,
        failed_count: failedCount,
        stale_count: staleCount,
      };
    } catch (error) {
      console.error('❌ Error in sendQueuedTrackNotifications:', error);
      return {
        success: false,
        sent_count: 0,
        failed_count: 0,
        stale_count: 0,
      };
    }
  }

  /**
   * Send a test notification to a specific user
   */
  async sendTestNotification(
    userId: string,
    title: string,
    body: string,
    eventId?: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      // profiles.expo_push_token first, then user_push_tokens.
      const pushToken = await getPushToken(getSupabaseAdmin(), userId);

      if (!pushToken) {
        return { success: false, error: 'No active push token found for user' };
      }

      if (!Expo.isExpoPushToken(pushToken)) {
        return { success: false, error: 'Invalid push token' };
      }

      const message: ExpoPushMessage = {
        to: pushToken,
        sound: 'default',
        title,
        body,
        data: {
          type: 'test',
          eventId: eventId || 'test',
          action: 'VIEW_EVENT',
        },
        channelId: 'events',
        priority: 'high',
      };

      const ticketChunk = await getExpoPushClient().sendPushNotificationsAsync([message]);
      const ticket = ticketChunk[0];

      if (ticket.status === 'ok') {
        console.log('✅ Test notification sent successfully');
        return { success: true };
      } else {
        console.error('❌ Test notification failed:', ticket.message);
        return { success: false, error: ticket.message };
      }
    } catch (error) {
      console.error('❌ Error sending test notification:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  /**
   * Select notification style dynamically
   * 40% catchphrase, 30% organizer focus, 20% event type, 10% standard
   */
  private selectNotificationStyle(event: Event, organizer?: EventOrganizer): NotificationStyle {
    const random = Math.random();

    // 40% chance for catchphrase if available
    if (event.notification_catchphrase && random < 0.4) {
      return {
        type: 'catchphrase',
        title: event.title,
        body: event.notification_catchphrase
      };
    }

    // 30% chance for organizer focus (40-70% range)
    if (organizer && random < 0.7) {
      const timeFrame = this.getTimeFrame(event.event_date);
      return {
        type: 'organizer_focus',
        title: 'New Event Near You!',
        body: `${organizer.display_name} has a ${event.category.toLowerCase()} event in ${event.location} ${timeFrame}`
      };
    }

    // 20% chance for event type focus (70-90% range)
    if (random < 0.9) {
      const timeFrame = this.getTimeFrame(event.event_date);
      return {
        type: 'event_type_focus',
        title: 'Featured Event',
        body: `There's a ${event.category.toLowerCase()} event in ${event.location} ${timeFrame}`
      };
    }

    // 10% standard format
    return {
      type: 'standard',
      title: event.title,
      body: `${this.formatDate(event.event_date)} at ${event.venue || event.location}`
    };
  }

  /**
   * Get time frame description (e.g., "next week", "this month")
   */
  private getTimeFrame(eventDate: string): string {
    const date = new Date(eventDate);
    const now = new Date();
    const daysUntil = Math.ceil((date.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

    if (daysUntil <= 1) return 'tomorrow';
    if (daysUntil <= 7) return 'this week';
    if (daysUntil <= 14) return 'next week';
    if (daysUntil <= 30) return 'this month';
    return 'next month';
  }

  /**
   * Format date for notification
   */
  private formatDate(dateString: string): string {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });
  }

  /**
   * Calculate scheduled time respecting quiet hours
   */
  private calculateScheduledTime(
    quietHoursEnabled: boolean,
    quietHoursStart: string,
    quietHoursEnd: string
  ): string {
    const now = new Date();

    if (!quietHoursEnabled) {
      return now.toISOString();
    }

    const currentHour = now.getUTCHours();
    const currentMinute = now.getUTCMinutes();
    
    const [startHour, startMinute] = quietHoursStart.split(':').map(Number);
    const [endHour, endMinute] = quietHoursEnd.split(':').map(Number);

    // Check if currently in quiet hours
    const isInQuietHours = this.isTimeInRange(
      currentHour,
      currentMinute,
      startHour,
      startMinute,
      endHour,
      endMinute
    );

    if (isInQuietHours) {
      // Schedule for end of quiet hours
      const scheduledDate = new Date(now);
      scheduledDate.setUTCHours(endHour, endMinute, 0, 0);
      
      // If end time is earlier than current time, it means it's tomorrow
      if (scheduledDate.getTime() < now.getTime()) {
        scheduledDate.setDate(scheduledDate.getDate() + 1);
      }
      
      return scheduledDate.toISOString();
    }

    return now.toISOString();
  }

  /**
   * Check if time is within range (handles midnight crossing)
   */
  private isTimeInRange(
    hour: number,
    minute: number,
    startHour: number,
    startMinute: number,
    endHour: number,
    endMinute: number
  ): boolean {
    const current = hour * 60 + minute;
    const start = startHour * 60 + startMinute;
    const end = endHour * 60 + endMinute;

    if (start > end) {
      // Range crosses midnight
      return current >= start || current <= end;
    } else {
      return current >= start && current <= end;
    }
  }

  /**
   * Update notification status in database
   */
  private async updateNotificationStatus(
    notificationId: string,
    status: string,
    expoTicketId: string | null,
    errorMessage: string | null
  ): Promise<void> {
    await getSupabaseAdmin().rpc('update_notification_status', {
      p_notification_id: notificationId,
      p_status: status,
      p_expo_ticket_id: expoTicketId,
      p_error_message: errorMessage
    });
  }

  private async updateTrackNotificationStatus(
    notificationId: string,
    status: string,
    expoTicketId: string | null,
    errorMessage: string | null,
    retryCount: number
  ): Promise<void> {
    await getSupabaseAdmin()
      .from('track_notifications')
      .update({
        status,
        expo_ticket_id: expoTicketId,
        error_message: errorMessage,
        sent_at: status === 'sent' ? new Date().toISOString() : null,
        retry_count: retryCount,
      })
      .eq('id', notificationId);
  }
}

// Export singleton instance
export const eventNotificationService = new EventNotificationService();

