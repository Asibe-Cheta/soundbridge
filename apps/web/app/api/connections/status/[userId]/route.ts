/**
 * GET /api/connections/status/:userId
 * Where the signed-in user stands with :userId, for the Connect button on profiles.
 * Response: { success: true, data: { state: 'none' | 'pending_sent' | 'pending_received' | 'connected' | 'self', request_id? } }
 */

import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { getConnectionState } from '@/src/lib/connection-status';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-authorization, x-auth-token, x-supabase-token',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest, { params }: { params: Promise<{ userId: string }> }) {
  try {
    const { userId } = await params;
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) {
      return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401, headers: CORS });
    }
    if (!UUID.test(userId)) {
      return NextResponse.json({ success: false, error: 'Invalid user id' }, { status: 400, headers: CORS });
    }
    const data = await getConnectionState(supabase, user.id, userId);
    return NextResponse.json({ success: true, data }, { headers: CORS });
  } catch (e) {
    console.error('GET /api/connections/status:', e);
    return NextResponse.json({ success: false, error: 'Internal server error' }, { status: 500, headers: CORS });
  }
}
