import { NextRequest, NextResponse } from 'next/server';
import { createServiceClient } from '@/src/lib/supabase';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const NOT_A_PARTNER = {
  success: false,
  error: 'This email is not registered as a SoundBridge partner.',
};

type PartnerRow = { user_id: string; referral_code: string; referral_link: string | null };

const LOOKUP_BATCH = 10;

/**
 * Start from the partner records (a few dozen) and compare each partner's own account email,
 * a batch at a time, stopping at the first match. Never scans or picks from the full user list.
 * Throws if any account could not be read and no match was found, so a Supabase outage is not
 * reported as "not a partner".
 */
async function findPartnerByEmail(
  service: ReturnType<typeof createServiceClient>,
  email: string,
): Promise<PartnerRow | null> {
  const { data: partners, error } = await service
    .from('partners')
    .select('user_id, referral_code, referral_link')
    .not('referral_code', 'is', null);
  if (error) throw new Error(`partners query: ${error.message}`);

  const rows: PartnerRow[] = partners ?? [];
  let failedReads = 0;
  for (let i = 0; i < rows.length; i += LOOKUP_BATCH) {
    const batch = rows.slice(i, i + LOOKUP_BATCH);
    const results = await Promise.all(batch.map((p) => service.auth.admin.getUserById(p.user_id)));
    for (let j = 0; j < batch.length; j++) {
      const { data, error: userError } = results[j];
      if (userError || !data?.user) {
        failedReads++;
        continue;
      }
      if (data.user.email?.trim().toLowerCase() === email) return batch[j];
    }
  }
  if (failedReads > 0) throw new Error(`${failedReads} partner account(s) could not be read`);
  return null;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const email = String(body.email || '')
      .trim()
      .toLowerCase();

    if (!email || !EMAIL_RE.test(email)) {
      return NextResponse.json(
        { success: false, error: 'A valid email address is required.' },
        { status: 400 },
      );
    }

    const service = createServiceClient();
    let partner: PartnerRow | null;
    try {
      partner = await findPartnerByEmail(service, email);
    } catch (lookupError: unknown) {
      console.error(
        '[partner-qr-lookup] partner lookup failed:',
        lookupError instanceof Error ? lookupError.message : 'unknown error',
      );
      return NextResponse.json(
        { success: false, error: 'Could not verify partner account.' },
        { status: 500 },
      );
    }

    // Same answer whether the email has no account or an account that is not a partner.
    if (!partner) {
      return NextResponse.json(NOT_A_PARTNER, { status: 404 });
    }

    const { data: profile } = await service
      .from('profiles')
      .select('display_name, username')
      .eq('id', partner.user_id)
      .maybeSingle();

    const siteOrigin =
      process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') ||
      process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
      'https://soundbridge.live';

    const referralCode = partner.referral_code.toLowerCase();
    const qrUrl =
      partner.referral_link ||
      `${siteOrigin}/join?ref=${encodeURIComponent(referralCode)}`;

    return NextResponse.json({
      success: true,
      data: {
        displayName:
          profile?.display_name?.trim() ||
          profile?.username?.trim() ||
          referralCode,
        referralCode,
        qrUrl,
      },
    });
  } catch (error: unknown) {
    console.error('[partner-qr-lookup] unexpected error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 },
    );
  }
}
