import { NextRequest, NextResponse } from 'next/server';
import { processDeletionRequest } from '@/src/lib/account-deletion';
import { requireAdmin, isAdminAccessDenied } from '@/src/lib/admin-auth';
import { requireRecentAdminCode } from '@/src/lib/admin-mfa';

type AdminAction = 'cancel' | 'process_now';

export async function GET(request: NextRequest) {
  try {
    const adminCheck = await requireAdmin(request);
    if (isAdminAccessDenied(adminCheck)) {
      return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status });
    }

    const { searchParams } = new URL(request.url);
    const limitParam = Number(searchParams.get('limit') ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 100) : 50;

    const serviceClient = adminCheck.serviceClient;
    const { data, error } = await serviceClient
      .from('account_deletion_requests')
      .select(`
        id,
        user_id,
        reason,
        detail,
        created_at,
        processed_at,
        status,
        requested_by_ip,
        profile:profiles (
          id,
          username,
          display_name,
          avatar_url
        )
      `)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      console.error('Error fetching account deletion requests:', error);
      return NextResponse.json({ error: 'Failed to fetch requests' }, { status: 500 });
    }

    const requests = data || [];
    const enriched = await Promise.all(
      requests.map(async (request) => {
        try {
          const { data: userResult } = await serviceClient.auth.admin.getUserById(
            request.user_id
          );
          return {
            ...request,
            email: userResult?.user?.email ?? null,
          };
        } catch (err) {
          return { ...request, email: null };
        }
      })
    );

    return NextResponse.json({ data: enriched });
  } catch (error: any) {
    console.error('Admin account deletions error:', error);
    return NextResponse.json(
      { error: error.message || 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const adminCheck = await requireAdmin(request);
    if (isAdminAccessDenied(adminCheck)) {
      return NextResponse.json({ error: adminCheck.error }, { status: adminCheck.status });
    }
    const recentCode = await requireRecentAdminCode(adminCheck, 'account_deletion');
    if (recentCode.ok === false) {
      return NextResponse.json({ error: recentCode.error, action: recentCode.action }, { status: recentCode.status });
    }

    const body = await request.json();
    const action = body?.action as AdminAction;
    const requestId = body?.requestId as string;

    if (!requestId || !action) {
      return NextResponse.json({ error: 'requestId and action are required' }, { status: 400 });
    }

    const serviceClient = adminCheck.serviceClient;
    const { data: existing, error: existingError } = await serviceClient
      .from('account_deletion_requests')
      .select('id, user_id, status')
      .eq('id', requestId)
      .maybeSingle();

    if (existingError) {
      console.error('Error fetching deletion request:', existingError);
      return NextResponse.json({ error: 'Failed to fetch request' }, { status: 500 });
    }

    if (!existing) {
      return NextResponse.json({ error: 'Request not found' }, { status: 404 });
    }

    if (action === 'cancel') {
      const now = new Date().toISOString();
      const { error: updateError } = await serviceClient
        .from('account_deletion_requests')
        .update({ status: 'cancelled', processed_at: now })
        .eq('id', requestId);

      if (updateError) {
        console.error('Error cancelling request:', updateError);
        return NextResponse.json({ error: 'Failed to cancel request' }, { status: 500 });
      }

      await serviceClient
        .from('profiles')
        .update({ deleted_at: null, is_active: true, is_public: true, updated_at: now })
        .eq('id', existing.user_id);

      return NextResponse.json({ success: true });
    }

    if (action === 'process_now') {
      if (existing.status !== 'pending') {
        return NextResponse.json({ error: 'Request is not pending' }, { status: 409 });
      }
      const result = await processDeletionRequest(serviceClient, existing);
      if (result.status === 'needs_review') {
        return NextResponse.json(
          { error: `Resolve first: ${result.reasons.join(', ').replace(/_/g, ' ')}` },
          { status: 409 }
        );
      }
      if (result.status === 'failed') {
        console.error('Error processing deletion:', result.error);
        return NextResponse.json({ error: 'Failed to process request' }, { status: 500 });
      }

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error: any) {
    console.error('Admin account deletions update error:', error);
    return NextResponse.json(
      { error: error.message || 'Internal server error' },
      { status: 500 }
    );
  }
}
