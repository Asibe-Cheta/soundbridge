/**
 * Expo Push Notification Service
 * Handles sending push notifications via Expo Push API
 */

import { Expo, ExpoPushMessage, ExpoPushTicket, ExpoPushReceipt } from 'expo-server-sdk';
import { createClient } from '@supabase/supabase-js';
import { getExpoPushClient } from '@/src/lib/expo-push-client';

let _expoSupabaseAdmin: ReturnType<typeof createClient> | null = null;
function getSupabaseAdmin() {
  if (!_expoSupabaseAdmin) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('Supabase env not configured');
    _expoSupabaseAdmin = createClient(url, key);
  }
  return _expoSupabaseAdmin;
}

// =====================================================
// TYPE DEFINITIONS
// =====================================================

export interface PushNotificationPayload {
  userId: string;
  title: string;
  body: string;
  data?: Record<string, any>;
  sound?: 'default' | null;
  badge?: number;
  priority?: 'default' | 'normal' | 'high';
  channelId?: string;
}

export interface PushNotificationResult {
  success: boolean;
  tickets: ExpoPushTicket[];
  errors?: string[];
}

// =====================================================
// CORE FUNCTIONS
// =====================================================

/**
 * Active Expo tokens for a user: prefer profiles.expo_push_token, then user_push_tokens (deduped).
 * Matches @/src/lib/push-notifications getPushToken resolution, but returns all devices.
 */
async function getUserPushTokens(userId: string): Promise<string[]> {
  const supabase = getSupabaseAdmin();
  const out: string[] = [];
  const seen = new Set<string>();

  const { data: profile } = await supabase
    .from('profiles')
    .select('expo_push_token:private_push_token')
    .eq('id', userId)
    .maybeSingle();
  const profileToken = (profile as { expo_push_token?: string } | null)?.expo_push_token;
  if (profileToken && Expo.isExpoPushToken(profileToken)) {
    seen.add(profileToken);
    out.push(profileToken);
  }

  const { data, error } = await supabase
    .from('user_push_tokens')
    .select('push_token')
    .eq('user_id', userId)
    .eq('active', true);

  if (error) {
    console.error('Error fetching push tokens:', error);
    return out;
  }

  for (const row of data ?? []) {
    const token = row.push_token;
    if (token && Expo.isExpoPushToken(token) && !seen.has(token)) {
      seen.add(token);
      out.push(token);
    }
  }

  return out;
}

/**
 * Get unread notification count for badge
 */
async function getUnreadCount(userId: string): Promise<number> {
  const { count, error } = await getSupabaseAdmin()
    .from('notification_logs')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .is('read_at', null);
  
  if (error) {
    console.error('Error fetching unread count:', error);
    return 0;
  }
  
  return count || 0;
}

/**
 * Log notification in database
 */
async function logNotification(
  userId: string,
  notificationType: string,
  title: string,
  body: string,
  data: Record<string, any>,
  tickets: ExpoPushTicket[]
): Promise<void> {
  const { error } = await getSupabaseAdmin().from('notification_logs').insert({
    user_id: userId,
    notification_type: notificationType,
    title,
    body,
    data,
    expo_status: tickets[0]?.status || 'unknown',
    expo_receipt_id: tickets[0]?.id || null,
    related_entity_type: data.entityType || null,
    related_entity_id: data.entityId || null,
  });
  
  if (error) {
    console.error('Error logging notification:', error);
  }
}

/**
 * Increment user's daily notification count
 */
async function incrementNotificationCount(userId: string): Promise<void> {
  // Use the database function
  const { error } = await getSupabaseAdmin().rpc('increment_notification_count', {
    p_user_id: userId,
  });
  
  if (error) {
    console.error('Error incrementing notification count:', error);
  }
}

/**
 * Send push notification to a user
 */
export async function sendPushNotification(
  payload: PushNotificationPayload
): Promise<PushNotificationResult> {
  try {
    // Get user's push tokens
    const tokens = await getUserPushTokens(payload.userId);
    
    if (tokens.length === 0) {
      console.warn(`No push tokens found for user: ${payload.userId}`);
      return {
        success: false,
        tickets: [],
        errors: ['No push tokens found'],
      };
    }
    
    // Get badge count
    const badge = payload.badge ?? (await getUnreadCount(payload.userId)) + 1;
    
    // Create messages
    const messages: ExpoPushMessage[] = tokens.map((token) => ({
      to: token,
      sound: payload.sound ?? 'default',
      title: payload.title,
      body: payload.body,
      data: payload.data || {},
      badge,
      priority: payload.priority ?? 'high',
      channelId: payload.channelId ?? 'default',
    }));
    
    // Send notifications in chunks
    const chunks = getExpoPushClient().chunkPushNotifications(messages);
    const tickets: ExpoPushTicket[] = [];
    const errors: string[] = [];
    
    for (const chunk of chunks) {
      try {
        const ticketChunk = await getExpoPushClient().sendPushNotificationsAsync(chunk);
        tickets.push(...ticketChunk);
        
        // Check for errors
        ticketChunk.forEach((ticket) => {
          if (ticket.status === 'error') {
            console.error('Push notification error:', ticket.message);
            errors.push(ticket.message || 'Unknown error');
          }
        });
      } catch (error: any) {
        console.error('Error sending push notification chunk:', error);
        errors.push(error.message || 'Failed to send chunk');
      }
    }
    
    // Log notification
    await logNotification(
      payload.userId,
      payload.data?.type || 'unknown',
      payload.title,
      payload.body,
      payload.data || {},
      tickets
    );
    
    // Increment notification count (if applicable)
    const unlimitedTypes = ['tip', 'collaboration', 'wallet', 'event_reminder', 'track_approved', 'creator_post', 'creator_goal'];
    if (!unlimitedTypes.includes(payload.data?.type)) {
      await incrementNotificationCount(payload.userId);
    }
    
    return {
      success: errors.length === 0,
      tickets,
      errors: errors.length > 0 ? errors : undefined,
    };
  } catch (error: any) {
    console.error('Error in sendPushNotification:', error);
    return {
      success: false,
      tickets: [],
      errors: [error.message || 'Unknown error'],
    };
  }
}

/**
 * Send push notifications to multiple users (batch)
 */
export async function sendBatchPushNotifications(
  payloads: PushNotificationPayload[]
): Promise<PushNotificationResult[]> {
  const results: PushNotificationResult[] = [];
  
  // Process in parallel (but limited to avoid overwhelming Expo API)
  const batchSize = 10;
  for (let i = 0; i < payloads.length; i += batchSize) {
    const batch = payloads.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map((payload) => sendPushNotification(payload))
    );
    results.push(...batchResults);
  }
  
  return results;
}

/**
 * Check notification receipts (for delivery confirmation)
 */
export async function checkNotificationReceipts(
  receiptIds: string[]
): Promise<Map<string, ExpoPushReceipt>> {
  try {
    const receiptIdChunks = getExpoPushClient().chunkPushNotificationReceiptIds(receiptIds);
    const receipts = new Map<string, ExpoPushReceipt>();
    
    for (const chunk of receiptIdChunks) {
      try {
        const receiptChunk = await getExpoPushClient().getPushNotificationReceiptsAsync(chunk);
        
        // Process receipts
        for (const [id, receipt] of Object.entries(receiptChunk)) {
          receipts.set(id, receipt);
          
          // Update database if delivered
          if (receipt.status === 'ok') {
            await getSupabaseAdmin()
              .from('notification_logs')
              .update({ delivered_at: new Date().toISOString() })
              .eq('expo_receipt_id', id);
          }
          
          // Log errors
          if (receipt.status === 'error') {
            console.error('Receipt error:', receipt.message, receipt.details);
            await getSupabaseAdmin()
              .from('notification_logs')
              .update({ expo_status: 'error' })
              .eq('expo_receipt_id', id);
          }
        }
      } catch (error) {
        console.error('Error fetching receipt chunk:', error);
      }
    }
    
    return receipts;
  } catch (error) {
    console.error('Error in checkNotificationReceipts:', error);
    return new Map();
  }
}

/**
 * Mark push token as inactive (e.g., when device token expires)
 */
export async function deactivatePushToken(pushToken: string): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from('user_push_tokens')
    .update({ active: false })
    .eq('push_token', pushToken);
  
  if (error) {
    console.error('Error deactivating push token:', error);
  }
}

/**
 * Queue notification for scheduled delivery
 */
export async function queueNotification(
  userId: string,
  notificationType: string,
  title: string,
  body: string,
  data: Record<string, any>,
  scheduledFor: Date,
  priority: number = 0
): Promise<void> {
  const { error } = await getSupabaseAdmin().from('notification_queue').insert({
    user_id: userId,
    notification_type: notificationType,
    title,
    body,
    data,
    related_entity_type: data.entityType || null,
    related_entity_id: data.entityId || null,
    scheduled_for: scheduledFor.toISOString(),
    priority,
    status: 'pending',
  });
  
  if (error) {
    console.error('Error queueing notification:', error);
  }
}

/**
 * Process queued notifications (called by scheduler)
 */
export async function processQueuedNotifications(): Promise<void> {
  try {
    // Get pending notifications that are due
    const { data: notifications, error } = await getSupabaseAdmin()
      .from('notification_queue')
      .select('*')
      .eq('status', 'pending')
      .lte('scheduled_for', new Date().toISOString())
      .order('priority', { ascending: false })
      .order('scheduled_for', { ascending: true })
      .limit(100);
    
    if (error) {
      console.error('Error fetching queued notifications:', error);
      return;
    }
    
    if (!notifications || notifications.length === 0) {
      return;
    }
    
    console.log(`Processing ${notifications.length} queued notifications...`);
    
    // Send notifications
    for (const notification of notifications) {
      try {
        const result = await sendPushNotification({
          userId: notification.user_id,
          title: notification.title,
          body: notification.body,
          data: notification.data,
        });
        
        // Update queue status
        await getSupabaseAdmin()
          .from('notification_queue')
          .update({
            status: result.success ? 'sent' : 'failed',
            sent_at: new Date().toISOString(),
            error_message: result.errors?.join(', ') || null,
          })
          .eq('id', notification.id);
      } catch (error: any) {
        console.error('Error sending queued notification:', error);
        await getSupabaseAdmin()
          .from('notification_queue')
          .update({
            status: 'failed',
            error_message: error.message || 'Unknown error',
          })
          .eq('id', notification.id);
      }
    }
  } catch (error) {
    console.error('Error in processQueuedNotifications:', error);
  }
}

// =====================================================
// HELPER FUNCTIONS
// =====================================================

/**
 * Test push notification (for development/testing)
 */
export async function sendTestNotification(userId: string): Promise<PushNotificationResult> {
  return sendPushNotification({
    userId,
    title: 'Test Notification 🔔',
    body: 'This is a test notification from SoundBridge!',
    data: {
      type: 'test',
      deepLink: 'soundbridge://home',
    },
  });
}

/**
 * Get notification statistics for a user
 */
export async function getNotificationStats(userId: string): Promise<{
  total: number;
  unread: number;
  delivered: number;
  clicked: number;
}> {
  const { data, error } = await getSupabaseAdmin()
    .from('notification_logs')
    .select('*')
    .eq('user_id', userId);
  
  if (error || !data) {
    return { total: 0, unread: 0, delivered: 0, clicked: 0 };
  }
  
  return {
    total: data.length,
    unread: data.filter((n) => !n.read_at).length,
    delivered: data.filter((n) => n.delivered_at).length,
    clicked: data.filter((n) => n.clicked_at).length,
  };
}

