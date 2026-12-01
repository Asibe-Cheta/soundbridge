import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Canonical funnel order, matching the actual step sequence in both
 * clients' onboarding code (web: src/contexts/OnboardingContext.tsx,
 * mobile: src/screens/OnboardingScreen.tsx -- getCurrentStepNumber there
 * orders welcome=0, userType=1, then path steps, then shared steps, which
 * this list follows). Each stage lists every raw onboarding_step value
 * from either platform, current and legacy, that represents reaching it --
 * web and mobile often use a different literal string for the same
 * conceptual step (e.g. web "eventTypes" vs mobile "eventOrganiser_eventTypes",
 * web "musicLoverPurpose" vs mobile "musicLover_purpose"); both are folded
 * into one stage here rather than left to look like two different steps.
 */
const STAGES: { key: string; label: string; values: string[] }[] = [
  { key: 'welcome', label: 'Welcome', values: ['welcome'] },
  {
    key: 'role_or_type_selection',
    // role_selection is also the profiles.onboarding_step column's insert-time
    // default (handle_new_user() trigger) -- every signup starts here, so a
    // profile sitting on this value may never have "reached" it as a real
    // onboarding screen; it only means the column was never advanced past
    // its default. userType (the new-flow equivalent) has no such ambiguity.
    label: 'Role / user-type selection (role_selection: never advanced past the default)',
    values: ['role_selection', 'userType'],
  },
  {
    key: 'profile_setup',
    label: 'Profile setup',
    values: [
      'profile_setup',
      'quickSetup',
      'musicCreator_profileSetup',
      'podcastCreator_profileSetup',
      'industryProfessional_profileSetup',
      'musicLover_profileSetup',
      'eventOrganiser_profileSetup',
    ],
  },
  {
    key: 'path_details',
    label: 'Path-specific details (genres / role / events / goals / categories / location / purpose)',
    values: [
      'eventTypes',
      'eventOrganiser_location',
      'musicLoverPurpose',
      'musicCreator_genres',
      'musicCreator_role',
      'musicCreator_events',
      'podcastCreator_categories',
      'podcastCreator_role',
      'podcastCreator_events',
      'industryProfessional_role',
      'industryProfessional_genres',
      'industryProfessional_goals',
      'musicLover_genres',
      'musicLover_events',
      'musicLover_purpose',
      'musicLover_engagement',
      'eventOrganiser_eventTypes',
    ],
  },
  {
    key: 'value_demo',
    label: 'Value demo',
    values: [
      'valueDemo',
      'musicCreator_valueDemo',
      'podcastCreator_valueDemo',
      'industryProfessional_valueDemo',
      'musicLover_valueDemo',
      'eventOrganiser_valueDemo',
    ],
  },
  { key: 'follow_suggestions', label: 'Follow suggestions', values: ['followSuggestions'] },
  {
    key: 'notification_permission',
    label: 'Notification permission (mobile only -- no web equivalent)',
    values: ['notificationPermission'],
  },
  { key: 'tier_selection', label: 'Tier selection', values: ['tierSelection'] },
  { key: 'payment', label: 'Payment', values: ['payment'] },
  {
    key: 'first_post',
    label: 'First post / upload prompt',
    values: ['firstPost', 'first_action', 'uploadPrompt'],
  },
  { key: 'welcome_confirmation', label: 'Welcome confirmation', values: ['welcomeConfirmation'] },
  // Mobile has no literal 'completed' value in its OnboardingStep type --
  // it never writes this step name (completion is tracked there via the
  // onboarding_completed boolean instead), so this bucket is web-only.
  { key: 'completed', label: 'Completed', values: ['completed'] },
];

export type OnboardingProfileTally = {
  onboarding_step: string | null;
  onboarding_completed: boolean;
  count: number;
};

export type FunnelStage = { key: string; label: string; count: number };

export type OnboardingFunnelResult = {
  totalProfiles: number;
  /** onboarding_completed = true OR onboarding_step = 'completed' -- a union, not either column alone. */
  completed: number;
  completedSharePercent: number;
  notCompleted: number;
  /**
   * Completed profiles (by the union above) whose onboarding_step is NOT
   * literally 'completed' -- i.e. onboarding_completed = true but the step
   * column says otherwise (or was never advanced). Mobile never writes the
   * 'completed' step value at all, so before mobile's 2026-12-01 step-write
   * fix, every mobile completion landed here instead of in the 'completed'
   * step bucket -- this is how much that hid.
   */
  hiddenMobileCompletions: number;
  stages: FunnelStage[];
  /** Raw onboarding_step values present in the data that match no known stage (current or legacy) on either platform. */
  unmapped: { value: string; count: number }[];
};

export function buildOnboardingFunnel(tallies: OnboardingProfileTally[]): OnboardingFunnelResult {
  const stageByValue = new Map<string, string>();
  for (const stage of STAGES) {
    if (stage.key === 'completed') continue; // handled directly below via the union definition
    for (const value of stage.values) stageByValue.set(value, stage.key);
  }

  const countByStageKey = new Map<string, number>();
  const unmappedCounts = new Map<string, number>();
  let totalProfiles = 0;
  let completed = 0;
  let hiddenMobileCompletions = 0;

  for (const { onboarding_step, onboarding_completed, count } of tallies) {
    totalProfiles += count;

    const isCompleted = onboarding_completed === true || onboarding_step === 'completed';
    if (isCompleted) {
      completed += count;
      countByStageKey.set('completed', (countByStageKey.get('completed') ?? 0) + count);
      if (onboarding_step !== 'completed') {
        hiddenMobileCompletions += count;
      }
      continue;
    }

    if (!onboarding_step) continue; // null is its own thing, not an unmapped string
    const stageKey = stageByValue.get(onboarding_step);
    if (stageKey) {
      countByStageKey.set(stageKey, (countByStageKey.get(stageKey) ?? 0) + count);
    } else {
      unmappedCounts.set(onboarding_step, (unmappedCounts.get(onboarding_step) ?? 0) + count);
    }
  }

  const stages: FunnelStage[] = STAGES.map((s) => ({
    key: s.key,
    label: s.label,
    count: countByStageKey.get(s.key) ?? 0,
  }));

  return {
    totalProfiles,
    completed,
    completedSharePercent: totalProfiles > 0 ? Math.round((completed / totalProfiles) * 1000) / 10 : 0,
    notCompleted: totalProfiles - completed,
    hiddenMobileCompletions,
    stages,
    unmapped: Array.from(unmappedCounts.entries())
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count),
  };
}

/** Pages through profiles.onboarding_step + onboarding_completed (nothing else) and tallies the pair, same pagination pattern as users/country-distribution. */
export async function fetchOnboardingProfileTallies(service: SupabaseClient<any>): Promise<OnboardingProfileTally[]> {
  const PAGE_SIZE = 1000;
  const counts = new Map<string, { onboarding_step: string | null; onboarding_completed: boolean; count: number }>();

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await service
      .from('profiles')
      .select('onboarding_step, onboarding_completed')
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw new Error(error.message);
    const page = (data ?? []) as { onboarding_step: string | null; onboarding_completed: boolean | null }[];
    for (const row of page) {
      const completed = row.onboarding_completed === true;
      const key = `${row.onboarding_step ?? '__null__'}__${completed}`;
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { onboarding_step: row.onboarding_step, onboarding_completed: completed, count: 1 });
      }
    }
    if (page.length < PAGE_SIZE) break;
  }

  return Array.from(counts.values());
}
