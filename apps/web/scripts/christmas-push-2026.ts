/**
 * Christmas 2026 push, manual runner. The automatic send is the Vercel cron
 * app/api/cron/christmas-push; this script is for the dry run and the test. Run from apps/web:
 *
 *   Dry run (sends nothing):
 *     node --env-file=<path>/.env.local --import tsx scripts/christmas-push-2026.ts
 *   Test to one account (no send record, so they still get the real one):
 *     node --env-file=... --import tsx scripts/christmas-push-2026.ts --test-user=<uuid>
 *   Real send to everyone whose 10:00 has come (safe to repeat; --loop repeats every 10 min
 *   until the last time zone is done):
 *     node --env-file=... --import tsx scripts/christmas-push-2026.ts --send --confirm=christmas-2026 [--loop]
 *
 * Needs NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, EXPO_ACCESS_TOKEN.
 * Prints ids and counts only, never tokens or personal details.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Expo } from 'expo-server-sdk';
import { CHRISTMAS_PUSH, dueNow, planSends, pushMessage, type PlannedSend } from '../src/lib/christmas-push-2026';
import { christmasExpoClient, loadCandidates, sendDue, sendTickets } from '../src/lib/christmas-push-2026-send';

const args = new Map(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'] as const;
}));

function db(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const lagos = (d: Date) => d.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', dateStyle: 'medium', timeStyle: 'short' }) + ' Lagos';

function printPlan(planned: PlannedSend[], excluded: Record<string, number>, totalProfiles: number, withToken: number, now: Date) {
  console.log(`\nChristmas push — ${now.toISOString()}`);
  console.log(`Accounts: ${totalProfiles}  ·  with a push token: ${withToken}`);
  console.log(`ELIGIBLE (still to send): ${planned.length}`);
  console.log(`Excluded:`);
  console.log(`  no push token ........ ${totalProfiles - withToken}`);
  for (const [k, v] of Object.entries(excluded)) if (k !== 'no_push_token') console.log(`  ${k.replace(/_/g, ' ').padEnd(20, '.')} ${v}`);
  const byZone = new Map<string, { n: number; at: Date; last: Date; unmapped: number }>();
  for (const p of planned) {
    const z = byZone.get(p.zone) ?? { n: 0, at: p.sendAtUtc, last: p.lastAtUtc, unmapped: 0 };
    z.n++;
    if (!p.countryMapped) z.unmapped++;
    byZone.set(p.zone, z);
  }
  console.log(`\nPlanned send times (10:00 local, 25 Dec):`);
  for (const [zone, z] of [...byZone].sort((a, b) => a[1].at.getTime() - b[1].at.getTime())) {
    const late = z.at.getTime() < now.getTime() ? '  (10:00 already passed: goes on the first run)' : '';
    const fb = z.unmapped ? `  [${z.unmapped} with no/unknown country → Lagos]` : '';
    console.log(`  ${zone.padEnd(32)} ${String(z.n).padStart(4)} users  at ${z.at.toISOString().slice(11, 16)} UTC = ${lagos(z.at)}${late}${fb}`);
  }
  console.log(`\nDue right now: ${dueNow(planned, now).length}`);
}

async function main() {
  const supabase = db();

  if (args.has('test-user')) {
    const userId = args.get('test-user')!;
    const { data, error } = await supabase.from('profile_private').select('expo_push_token').eq('user_id', userId).maybeSingle();
    if (error || !data?.expo_push_token) throw new Error(`No push token for ${userId}`);
    if (!Expo.isExpoPushToken(data.expo_push_token)) throw new Error('Token is not a valid Expo token');
    const r = await sendTickets(christmasExpoClient(), [pushMessage(data.expo_push_token)]);
    console.log(`TEST to ${userId}: ${r.ok ? 'accepted by Expo' : 'FAILED'} ${JSON.stringify(r.errors)} (no send record written)`);
    return;
  }

  if (args.has('send')) {
    if (args.get('confirm') !== CHRISTMAS_PUSH.campaignId) throw new Error(`Add --confirm=${CHRISTMAS_PUSH.campaignId} to really send`);
    const expo = christmasExpoClient();
    for (;;) {
      const r = await sendDue(supabase, expo);
      console.log(`${new Date().toISOString()}  ${JSON.stringify(r)}`);
      if (!args.has('loop') || r.remaining <= 0) break;
      await new Promise((r) => setTimeout(r, 10 * 60 * 1000));
    }
    return;
  }

  const now = new Date();
  const { candidates, totalProfiles } = await loadCandidates(supabase);
  const { planned, excluded } = planSends(candidates, (t) => Expo.isExpoPushToken(t));
  printPlan(planned, excluded, totalProfiles, candidates.length, now);
  console.log('\nDRY RUN: nothing was sent or written.');
}

main().catch((e) => {
  console.error('ERROR:', e instanceof Error ? e.message : e);
  process.exit(1);
});
