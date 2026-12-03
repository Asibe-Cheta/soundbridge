/**
 * The exact set of profiles columns a user may edit about their own profile
 * via POST /api/profile/update. Deliberately an allow-list: never add role,
 * is_admin, subscription/tier fields, wallet/balance fields, or any
 * verification/payout-verification flag (is_verified, verification_status,
 * stripe_account_id, country_code, etc.) here -- this function's output is
 * trusted directly into a service-role .update()/.insert() call, with no
 * further column filtering downstream.
 */
export const PROFILE_UPDATE_ALLOWED_FIELDS = [
  'display_name',
  'first_name',
  'last_name',
  'username',
  'avatar_url',
  'location',
  'bio',
  'professional_headline',
  'genres',
  'website',
  'phone',
  'experience_level',
  'profile_completed',
] as const;

export type ProfileUpdateBuildResult =
  | { ok: true; updateData: Record<string, unknown> }
  | { ok: false; status: number; error: string };

/**
 * Validates and allow-lists the fields from a POST /api/profile/update body
 * into the object actually passed to Supabase. Pure (no DB/auth) so the
 * validation rules are unit testable on their own. Does NOT include
 * updated_at or any geocoding-derived location fields -- the route adds
 * those itself (geocoding needs a DB round-trip via resolveLocationUpdate,
 * so it isn't pure).
 */
export function buildProfileUpdateData(body: Record<string, unknown>): ProfileUpdateBuildResult {
  const {
    display_name,
    first_name,
    last_name,
    username,
    avatar_url,
    location,
    bio,
    professional_headline,
    genres,
    website,
    phone,
    experience_level,
    profile_completed,
  } = body;

  if (professional_headline !== undefined && professional_headline !== null) {
    if (typeof professional_headline !== 'string') {
      return { ok: false, status: 400, error: 'Professional headline must be a string' };
    }
    if (professional_headline.trim().length > 120) {
      return { ok: false, status: 400, error: 'Professional headline must be 120 characters or less' };
    }
  }

  let normalizedUsername: string | undefined;
  if (username !== undefined && username !== null) {
    if (typeof username !== 'string') {
      return { ok: false, status: 400, error: 'Username must be a string' };
    }
    normalizedUsername = username.toLowerCase().trim();
    if (normalizedUsername.length < 3) {
      return { ok: false, status: 400, error: 'Username must be at least 3 characters' };
    }
    if (normalizedUsername.length > 30) {
      return { ok: false, status: 400, error: 'Username must be no more than 30 characters' };
    }
    if (!/^[a-z0-9_]+$/.test(normalizedUsername)) {
      return { ok: false, status: 400, error: 'Username can only contain lowercase letters, numbers, and underscores' };
    }
  }

  const updateData: Record<string, unknown> = {};
  if (display_name !== undefined) updateData.display_name = display_name;
  if (first_name !== undefined) updateData.first_name = first_name;
  if (last_name !== undefined) updateData.last_name = last_name;
  if (normalizedUsername !== undefined) updateData.username = normalizedUsername;
  if (avatar_url !== undefined) updateData.avatar_url = avatar_url;
  if (location !== undefined) updateData.location = location;
  if (bio !== undefined) updateData.bio = bio;
  if (professional_headline !== undefined) {
    updateData.professional_headline = professional_headline
      ? (professional_headline as string).trim().substring(0, 120)
      : null;
  }
  if (genres !== undefined) updateData.genres = genres;
  if (website !== undefined) updateData.website = website;
  if (phone !== undefined) updateData.phone = phone;
  if (experience_level !== undefined) updateData.experience_level = experience_level;
  if (profile_completed !== undefined) updateData.profile_completed = profile_completed;

  return { ok: true, updateData };
}
