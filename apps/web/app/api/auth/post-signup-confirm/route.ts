import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSupabaseRouteClient } from '@/src/lib/api-auth';
import { createServiceClient } from '@/src/lib/supabase';
import {
  PARTNER_REFERRAL_COOKIE,
  PARTNER_SOURCE_COOKIE,
  getReferralCodeFromMetadata,
  processPartnerAttributionForAuthUser,
} from '@/src/lib/partner-referrals';
import { COMMUNITY_ENTRY_CREATOR_ID_COOKIE } from '@/src/lib/community-entry';

/**
 * Web: runs once, right after a client-side supabase.auth.verifyOtp({ type: 'signup' })
 * succeeds on /auth/confirm — relies on the session cookies verifyOtp() just wrote,
 * called from the same browser, same origin.
 *
 * Mobile: called with an Authorization: Bearer <access_token> header right after
 * supabase.auth.signUp() returns an immediate session (email confirmation is off
 * for this project, so this is mobile's main path, not just a fallback — see
 * SoundAcademySignupScreen.tsx / AbbeyRoadSignupScreen.tsx). getSupabaseRouteClient
 * picks cookie vs bearer mode from the request; either way this creates the profile
 * row if needed, attributes any pending partner referral or institutional source,
 * and reports whether the user still needs onboarding.
 */
export async function POST(request: NextRequest) {
  try {
    const { supabase, user, error: authError } = await getSupabaseRouteClient(request, true);
    if (authError || !user) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    // Web-only: set by persistPartnerReferralClient() in the browser before signup.
    // A mobile Bearer-token request sends no cookies, so these all resolve to null
    // and processPartnerAttributionForAuthUser falls back to user_metadata instead
    // (which is where mobile's source='sound_academy'/'abbey_road_institute' lives).
    const cookieStore = await cookies();
    const referralCodeCookie =
      cookieStore.get(PARTNER_REFERRAL_COOKIE)?.value?.trim().toLowerCase() || null;
    const signupSourceCookie =
      cookieStore.get(PARTNER_SOURCE_COOKIE)?.value?.trim().toLowerCase() || null;
    const fanPageCreatorIdCookie =
      cookieStore.get(COMMUNITY_ENTRY_CREATOR_ID_COOKIE)?.value?.trim() || null;

    try {
      const { data: existingProfile } = await supabase
        .from('profiles')
        .select('id')
        .eq('id', user.id)
        .single();

      if (!existingProfile) {
        const referralCode =
          referralCodeCookie || getReferralCodeFromMetadata(user.user_metadata as Record<string, unknown>);

        // No location default: handle_new_user (the DB trigger) already
        // stamped location_source 'default' and left location/city/lat/lng/
        // country null; this fallback only runs when that trigger somehow
        // didn't fire first, so it matches the same behavior.
        const { error: profileError } = await supabase.from('profiles').insert({
          id: user.id,
          username: `user${user.id.substring(0, 8)}`,
          display_name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'New User',
          role: 'listener',
          bio: '',
          ...(referralCode ? { referred_by_code: referralCode } : {}),
          location_source: 'default',
          onboarding_completed: false,
          onboarding_step: 'role_selection',
          selected_role: 'listener',
          profile_completed: false,
          first_action_completed: false,
          onboarding_skipped: false,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });

        if (profileError) {
          console.error('post-signup-confirm: error creating profile:', profileError);
        }
      }

      await processPartnerAttributionForAuthUser(createServiceClient(), user, {
        referralCode: referralCodeCookie,
        source: signupSourceCookie,
        fanPageCreatorId: fanPageCreatorIdCookie,
      });

      // Give the insert a moment to commit, then check onboarding status with retries.
      await new Promise((resolve) => setTimeout(resolve, 1000));

      let profile = null;
      let attempts = 0;
      const maxAttempts = 3;
      while (attempts < maxAttempts && !profile) {
        const { data: profileData, error: profileFetchError } = await supabase
          .from('profiles')
          .select('onboarding_completed, onboarding_step')
          .eq('id', user.id)
          .single();

        if (profileData && !profileFetchError) {
          profile = profileData;
          break;
        }

        attempts++;
        if (attempts < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }

      return NextResponse.json({
        needsOnboarding: !profile || !profile.onboarding_completed,
      });
    } catch (profileError) {
      console.error('post-signup-confirm: profile handling error:', profileError);
      // Can't confirm onboarding status — default to sending the user through onboarding.
      return NextResponse.json({ needsOnboarding: true });
    }
  } catch (error) {
    console.error('post-signup-confirm: unexpected error:', error);
    return NextResponse.json({ error: 'Unexpected error' }, { status: 500 });
  }
}
