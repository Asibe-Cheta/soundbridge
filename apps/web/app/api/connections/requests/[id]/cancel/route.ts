/**
 * POST /api/connections/requests/:id/cancel
 * The person who sent a connection request withdraws it (status → 'cancelled').
 * The follow made when the request was sent is kept, as on LinkedIn.
 * The recipient's "wants to connect" notification is removed, so they don't open a request that's gone.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-authorization, x-auth-token, x-supabase-token',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: requestId } = await params;
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) {
      return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401, headers: CORS });
    }

    const { data: connectionRequest, error: readError } = await supabase
      .from('connection_requests')
      .select('id, requester_id, recipient_id, status')
      .eq('id', requestId)
      .maybeSingle();
    if (readError || !connectionRequest) {
      return NextResponse.json({ success: false, error: 'Connection request not found' }, { status: 404, headers: CORS });
    }
    if (connectionRequest.requester_id !== user.id) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 403, headers: CORS });
    }
    if (connectionRequest.status !== 'pending') {
      return NextResponse.json({ success: false, error: 'Request already processed' }, { status: 400, headers: CORS });
    }

    // Service client: the table's "requester can cancel" rule checks the OLD row's status
    // (which is 'pending'), so a user-client update never matches. Sender and pending are checked above.
    const service = createServiceClient();
    const { error: updateError } = await service
      .from('connection_requests')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', requestId)
      .eq('requester_id', user.id)
      .eq('status', 'pending');
    if (updateError) {
      console.error('cancel connection request:', updateError);
      return NextResponse.json({ success: false, error: 'Failed to withdraw request' }, { status: 500, headers: CORS });
    }

    // Only this request's notification, only in the recipient's inbox. A failure here doesn't
    // undo the withdrawal: the notification would just open an empty request list.
    const { error: notifError } = await service
      .from('notifications')
      .delete()
      .eq('user_id', connectionRequest.recipient_id)
      .eq('type', 'connection_request')
      .eq('related_id', requestId);
    if (notifError) console.error('cancel connection request: notification cleanup failed', notifError.message);

    return NextResponse.json({ success: true }, { headers: CORS });
  } catch (e) {
    console.error('POST /api/connections/requests/[id]/cancel:', e);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
