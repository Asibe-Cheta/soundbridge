import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOnboardingFunnel, fetchOnboardingProfileTallies } from '../onboarding-funnel';

// The real distribution reported from production on 2026-12-01 (3,116 profiles
// total) -- used as a fixture so this test fails the moment a current web or
// mobile step name stops mapping to a stage, not just on synthetic data.
// onboarding_completed wasn't cross-tabbed against onboarding_step when this
// was pulled, so it's modelled here the simple way: true only for the
// 'completed' step rows. The hidden-completions behaviour itself (flag true,
// step not 'completed') is covered by its own test below instead.
const REAL_DISTRIBUTION = [
  { onboarding_step: 'completed', onboarding_completed: true, count: 2393 },
  { onboarding_step: 'role_selection', onboarding_completed: false, count: 322 },
  { onboarding_step: 'musicCreator_profileSetup', onboarding_completed: false, count: 176 },
  { onboarding_step: 'profile_setup', onboarding_completed: false, count: 46 },
  { onboarding_step: 'musicLover_profileSetup', onboarding_completed: false, count: 43 },
  { onboarding_step: 'quickSetup', onboarding_completed: false, count: 28 },
  { onboarding_step: 'podcastCreator_profileSetup', onboarding_completed: false, count: 24 },
  { onboarding_step: 'tierSelection', onboarding_completed: false, count: 20 },
  { onboarding_step: 'profileSetup', onboarding_completed: false, count: 13 }, // legacy -- matches no current web or mobile step name
  { onboarding_step: 'userType', onboarding_completed: false, count: 12 },
  { onboarding_step: 'industryProfessional_profileSetup', onboarding_completed: false, count: 10 },
  { onboarding_step: 'firstPost', onboarding_completed: false, count: 10 },
  { onboarding_step: 'valueDemo', onboarding_completed: false, count: 9 },
  { onboarding_step: 'eventOrganiser_profileSetup', onboarding_completed: false, count: 8 },
  { onboarding_step: 'payment', onboarding_completed: false, count: 1 },
  { onboarding_step: 'welcome', onboarding_completed: false, count: 1 },
];

test('buildOnboardingFunnel on the real production distribution: totals, completed share, and stage sums', () => {
  const result = buildOnboardingFunnel(REAL_DISTRIBUTION);

  assert.equal(result.totalProfiles, 3116);
  assert.equal(result.completed, 2393);
  assert.equal(result.notCompleted, 723);
  assert.equal(result.completedSharePercent, 76.8);
  assert.equal(result.hiddenMobileCompletions, 0); // no onboarding_completed=true rows outside 'completed' in this fixture

  const byKey = Object.fromEntries(result.stages.map((s) => [s.key, s.count]));
  assert.equal(byKey.welcome, 1);
  assert.equal(byKey.role_or_type_selection, 334); // role_selection (322) + userType (12)
  assert.equal(byKey.profile_setup, 335); // the 7 profile-setup-shaped values, web + mobile combined
  assert.equal(byKey.path_details, 0);
  assert.equal(byKey.value_demo, 9);
  assert.equal(byKey.follow_suggestions, 0);
  assert.equal(byKey.notification_permission, 0);
  assert.equal(byKey.tier_selection, 20);
  assert.equal(byKey.payment, 1);
  assert.equal(byKey.first_post, 10);
  assert.equal(byKey.welcome_confirmation, 0);
  assert.equal(byKey.completed, 2393);
});

test('buildOnboardingFunnel surfaces step names matching neither current web nor mobile code as unmapped, not silently dropped', () => {
  const result = buildOnboardingFunnel(REAL_DISTRIBUTION);
  assert.deepEqual(result.unmapped, [{ value: 'profileSetup', count: 13 }]);
});

test("completed is a union: onboarding_completed = true counts even when onboarding_step never says 'completed' (the mobile case)", () => {
  const result = buildOnboardingFunnel([
    { onboarding_step: 'completed', onboarding_completed: true, count: 100 }, // web: both agree
    { onboarding_step: 'musicCreator_profileSetup', onboarding_completed: true, count: 40 }, // mobile: flag true, step stale
    { onboarding_step: 'role_selection', onboarding_completed: false, count: 10 }, // neither
  ]);

  assert.equal(result.totalProfiles, 150);
  assert.equal(result.completed, 140); // 100 + 40, not just the 100 whose step literally says 'completed'
  assert.equal(result.notCompleted, 10);
  assert.equal(result.hiddenMobileCompletions, 40);

  const byKey = Object.fromEntries(result.stages.map((s) => [s.key, s.count]));
  assert.equal(byKey.completed, 140);
  // the 40 moved entirely into 'completed' -- none of it double-counted under profile_setup
  assert.equal(byKey.profile_setup, 0);
  assert.equal(byKey.role_or_type_selection, 10);
});

test('a profile with onboarding_completed = true and no recognisable step still counts as completed and is not reported as unmapped', () => {
  const result = buildOnboardingFunnel([
    { onboarding_step: 'someFutureStepNameNotYetKnown', onboarding_completed: true, count: 5 },
  ]);
  assert.equal(result.completed, 5);
  assert.equal(result.hiddenMobileCompletions, 5);
  assert.deepEqual(result.unmapped, []); // completed takes priority over unmapped, not reported as a mystery step
});

test('buildOnboardingFunnel folds web and mobile spellings of the same concept into one stage', () => {
  // web "eventTypes" vs mobile "eventOrganiser_eventTypes"; web "musicLoverPurpose" vs mobile "musicLover_purpose"
  const result = buildOnboardingFunnel([
    { onboarding_step: 'eventTypes', onboarding_completed: false, count: 3 },
    { onboarding_step: 'eventOrganiser_eventTypes', onboarding_completed: false, count: 5 },
    { onboarding_step: 'musicLoverPurpose', onboarding_completed: false, count: 2 },
    { onboarding_step: 'musicLover_purpose', onboarding_completed: false, count: 4 },
  ]);
  const byKey = Object.fromEntries(result.stages.map((s) => [s.key, s.count]));
  assert.equal(byKey.path_details, 14);
  assert.deepEqual(result.unmapped, []);
});

test('buildOnboardingFunnel ignores null onboarding_step for unmapped purposes but still counts it toward the total', () => {
  const result = buildOnboardingFunnel([
    { onboarding_step: null, onboarding_completed: false, count: 2 },
    { onboarding_step: 'completed', onboarding_completed: true, count: 1 },
  ]);
  assert.equal(result.totalProfiles, 3);
  assert.equal(result.completed, 1);
  assert.deepEqual(result.unmapped, []);
});

test('buildOnboardingFunnel on an empty input', () => {
  const result = buildOnboardingFunnel([]);
  assert.equal(result.totalProfiles, 0);
  assert.equal(result.completedSharePercent, 0);
  assert.equal(result.hiddenMobileCompletions, 0);
  assert.deepEqual(result.unmapped, []);
  assert.equal(result.stages.every((s) => s.count === 0), true);
});

function makeFakePaginatedProfiles(rows: { onboarding_step: string | null; onboarding_completed?: boolean | null }[]) {
  return {
    from(table: string) {
      if (table !== 'profiles') throw new Error(`unexpected table in test: ${table}`);
      return {
        select() {
          return this;
        },
        range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }),
      };
    },
  } as any;
}

test('fetchOnboardingProfileTallies pages through every profile and tallies the (step, completed) pair, selecting nothing else', async () => {
  const rows = [
    ...Array.from({ length: 1500 }, () => ({ onboarding_step: 'completed', onboarding_completed: true })),
    { onboarding_step: 'welcome', onboarding_completed: false },
    { onboarding_step: null, onboarding_completed: false },
    { onboarding_step: 'musicCreator_profileSetup', onboarding_completed: true }, // hidden mobile completion
  ];
  const service = makeFakePaginatedProfiles(rows);

  const tallies = await fetchOnboardingProfileTallies(service);
  const result = buildOnboardingFunnel(tallies);

  assert.equal(result.totalProfiles, 1503);
  assert.equal(result.completed, 1501); // 1500 'completed' rows + the 1 hidden mobile completion
  assert.equal(result.hiddenMobileCompletions, 1);
});
