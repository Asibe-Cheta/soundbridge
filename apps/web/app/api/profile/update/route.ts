import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/src/lib/supabase';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { resolveLocationUpdate } from '@/src/lib/geocoding';
import { buildProfileUpdateData } from '@/src/lib/profile-update';

export async function POST(request: NextRequest) {
  try {
    console.log('🔧 Profile update API called');

    // This route previously trusted a client-supplied body.userId and wrote
    // with a service-role client, with no auth check at all -- anyone who
    // knew or guessed a user id could edit that user's profile. The target
    // user now comes ONLY from the authenticated session (cookie for web,
    // Bearer token for mobile -- getSupabaseRouteClient supports both); any
    // userId in the body is ignored.
    const { user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) {
      console.error('❌ Authentication failed:', authError);
      return NextResponse.json(
        { success: false, error: 'Authentication required' },
        { status: 401 }
      );
    }
    const userId = user.id;

    console.log('✅ Authenticated user:', userId);
    const supabase = createServiceClient();
    const body = await request.json();
    console.log('📝 Profile update data:', body);

    // Validate that bio and professional_headline are not swapped
    // If both are provided and they're identical, that's suspicious
    if (body.bio !== undefined && body.professional_headline !== undefined) {
      if (body.bio === body.professional_headline && body.bio && String(body.bio).trim().length > 0) {
        console.warn('⚠️ Warning: bio and professional_headline are identical - possible data issue');
        // Don't block, but log the warning
      }
    }

    // Validates and allow-lists the request body into the exact set of
    // columns this endpoint may ever write -- never add role, is_admin,
    // subscription/tier fields, wallet/balance fields, or any
    // verification/payout-verification flag (is_verified, verification_status,
    // stripe_account_id, etc.) to that allow-list (see buildProfileUpdateData's
    // own comment). This endpoint is reachable by any logged-in user editing
    // their own profile; those columns must only ever be written server-side
    // by a route that doesn't take arbitrary user input. Username validation
    // here is the real enforcement, matching /api/onboarding/check-username.
    const built = buildProfileUpdateData(body);
    if (!built.ok) {
      return NextResponse.json({ success: false, error: built.error }, { status: built.status });
    }
    const updateData: any = built.updateData;
    const location = body.location;

    // Always update timestamp
    updateData.updated_at = new Date().toISOString();

    console.log('📝 Updating profile with data:', updateData);
    
    // First, check if profile exists
    const { data: existingProfile, error: checkError } = await supabase
      .from('profiles')
      .select('id, location')
      .eq('id', userId as any)
      .maybeSingle() as { data: any; error: any };

    if (checkError) {
      console.error('❌ Error checking profile:', checkError);
      return NextResponse.json(
        { success: false, error: `Failed to check profile: ${checkError.message}` },
        { status: 500 }
      );
    }

    // Geocode on change only; on no change, empty input, or any geocoding
    // failure this only carries { location }, leaving city/lat/lng/country
    // untouched. Never blocks the save.
    const locationUpdate = await resolveLocationUpdate(userId, existingProfile?.location, location);
    if (locationUpdate) {
      Object.assign(updateData, locationUpdate);
    }

    let updatedProfile;
    if (existingProfile) {
      // Profile exists, update it
      const { data, error: updateError } = await (supabase
        .from('profiles') as any)
        .update(updateData)
        .eq('id', userId)
        .select()
        .single();

      if (updateError) {
        console.error('❌ Error updating profile:', updateError);
        if (updateError.code === '23505') {
          return NextResponse.json(
            { success: false, error: 'Username is already taken' },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { success: false, error: `Failed to update profile: ${updateError.message}` },
          { status: 500 }
        );
      }
      updatedProfile = data;
    } else {
      // Profile doesn't exist, create it
      const { data, error: createError } = await (supabase
        .from('profiles') as any)
        .insert({
          id: userId,
          ...updateData
        })
        .select()
        .single();

      if (createError) {
        console.error('❌ Error creating profile:', createError);
        if (createError.code === '23505') {
          return NextResponse.json(
            { success: false, error: 'Username is already taken' },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { success: false, error: `Failed to create profile: ${createError.message}` },
          { status: 500 }
        );
      }
      updatedProfile = data;
    }

    // Null means the person cleared their number. Blank strings are ignored: older
    // mobile apps send one because they can no longer read the stored number.
    if (updateData.phone === null) {
      const { error: phoneError } = await (supabase.from('profile_private') as any)
        .update({ phone: null })
        .eq('user_id', userId);
      if (phoneError) {
        console.error('❌ Error clearing phone:', phoneError);
        return NextResponse.json(
          { success: false, error: 'Failed to clear phone number' },
          { status: 500 }
        );
      }
    }

    console.log('✅ Profile updated successfully:', updatedProfile?.id);

    return NextResponse.json({
      success: true,
      message: 'Profile updated successfully'
    });

  } catch (error) {
    console.error('Error updating profile:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
