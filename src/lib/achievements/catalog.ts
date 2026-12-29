/**
 * Declarative Phase 1 milestone catalog.
 *
 * This module is a pure data declaration: 29 milestones spread across two
 * categories (`strength` and `discipline`), plus the metadata required to
 * order and title the UI groups. No runtime logic or side effects live here.
 */

import type { AchievementDefinition, AchievementGroup } from './types';

/**
 * Ordered list of all Phase 1 milestones.
 *
 * Ordering within the catalog is stable and follows the group order declared
 * in {@link ACHIEVEMENT_GROUP_ORDER}, then ascending tier within each group.
 */
export const ACHIEVEMENT_CATALOG: readonly AchievementDefinition[] = [
  // ---------------------------------------------------------------------------
  // plate_club (strength) — 9 milestones
  // ---------------------------------------------------------------------------
  {
    id: 'bench_60',
    category: 'strength',
    group: 'plate_club',
    tier: 1,
    target: 60,
    unit: 'kg',
    liftKey: 'bench',
    tagKey: 'achievements.tags.plate1',
    titleKey: 'achievements.items.bench_60.title',
    descriptionKey: 'achievements.items.bench_60.desc',
  },
  {
    id: 'bench_100',
    category: 'strength',
    group: 'plate_club',
    tier: 2,
    target: 100,
    unit: 'kg',
    liftKey: 'bench',
    tagKey: 'achievements.tags.plate2',
    titleKey: 'achievements.items.bench_100.title',
    descriptionKey: 'achievements.items.bench_100.desc',
  },
  {
    id: 'bench_140',
    category: 'strength',
    group: 'plate_club',
    tier: 3,
    target: 140,
    unit: 'kg',
    liftKey: 'bench',
    tagKey: 'achievements.tags.plate3',
    titleKey: 'achievements.items.bench_140.title',
    descriptionKey: 'achievements.items.bench_140.desc',
  },
  {
    id: 'squat_100',
    category: 'strength',
    group: 'plate_club',
    tier: 1,
    target: 100,
    unit: 'kg',
    liftKey: 'squat',
    tagKey: 'achievements.tags.plate2',
    titleKey: 'achievements.items.squat_100.title',
    descriptionKey: 'achievements.items.squat_100.desc',
  },
  {
    id: 'squat_140',
    category: 'strength',
    group: 'plate_club',
    tier: 2,
    target: 140,
    unit: 'kg',
    liftKey: 'squat',
    tagKey: 'achievements.tags.plate3',
    titleKey: 'achievements.items.squat_140.title',
    descriptionKey: 'achievements.items.squat_140.desc',
  },
  {
    id: 'squat_180',
    category: 'strength',
    group: 'plate_club',
    tier: 3,
    target: 180,
    unit: 'kg',
    liftKey: 'squat',
    tagKey: 'achievements.tags.plate4',
    titleKey: 'achievements.items.squat_180.title',
    descriptionKey: 'achievements.items.squat_180.desc',
  },
  {
    id: 'deadlift_140',
    category: 'strength',
    group: 'plate_club',
    tier: 1,
    target: 140,
    unit: 'kg',
    liftKey: 'deadlift',
    tagKey: 'achievements.tags.plate3',
    titleKey: 'achievements.items.deadlift_140.title',
    descriptionKey: 'achievements.items.deadlift_140.desc',
  },
  {
    id: 'deadlift_180',
    category: 'strength',
    group: 'plate_club',
    tier: 2,
    target: 180,
    unit: 'kg',
    liftKey: 'deadlift',
    tagKey: 'achievements.tags.plate4',
    titleKey: 'achievements.items.deadlift_180.title',
    descriptionKey: 'achievements.items.deadlift_180.desc',
  },
  {
    id: 'deadlift_220',
    category: 'strength',
    group: 'plate_club',
    tier: 3,
    target: 220,
    unit: 'kg',
    liftKey: 'deadlift',
    tagKey: 'achievements.tags.plate5',
    titleKey: 'achievements.items.deadlift_220.title',
    descriptionKey: 'achievements.items.deadlift_220.desc',
  },

  // ---------------------------------------------------------------------------
  // sbd_total (strength) — 3 milestones
  // ---------------------------------------------------------------------------
  {
    id: 'sbd_300',
    category: 'strength',
    group: 'sbd_total',
    tier: 1,
    target: 300,
    unit: 'kg',
    tagKey: 'achievements.tags.sbd300',
    titleKey: 'achievements.items.sbd_300.title',
    descriptionKey: 'achievements.items.sbd_300.desc',
  },
  {
    id: 'sbd_454',
    category: 'strength',
    group: 'sbd_total',
    tier: 2,
    target: 454,
    unit: 'kg',
    tagKey: 'achievements.tags.club1000lb',
    titleKey: 'achievements.items.sbd_454.title',
    descriptionKey: 'achievements.items.sbd_454.desc',
  },
  {
    id: 'sbd_600',
    category: 'strength',
    group: 'sbd_total',
    tier: 3,
    target: 600,
    unit: 'kg',
    tagKey: 'achievements.tags.sbd600',
    titleKey: 'achievements.items.sbd_600.title',
    descriptionKey: 'achievements.items.sbd_600.desc',
  },

  // ---------------------------------------------------------------------------
  // relative_strength (strength) — 3 milestones
  // ---------------------------------------------------------------------------
  {
    id: 'rel_bench_1_0',
    category: 'strength',
    group: 'relative_strength',
    tier: 1,
    target: 1.0,
    unit: 'bw_ratio',
    liftKey: 'bench',
    tagKey: 'achievements.tags.bw10',
    titleKey: 'achievements.items.rel_bench_1_0.title',
    descriptionKey: 'achievements.items.rel_bench_1_0.desc',
  },
  {
    id: 'rel_squat_1_5',
    category: 'strength',
    group: 'relative_strength',
    tier: 2,
    target: 1.5,
    unit: 'bw_ratio',
    liftKey: 'squat',
    tagKey: 'achievements.tags.bw15',
    titleKey: 'achievements.items.rel_squat_1_5.title',
    descriptionKey: 'achievements.items.rel_squat_1_5.desc',
  },
  {
    id: 'rel_deadlift_2_0',
    category: 'strength',
    group: 'relative_strength',
    tier: 3,
    target: 2.0,
    unit: 'bw_ratio',
    liftKey: 'deadlift',
    tagKey: 'achievements.tags.bw20',
    titleKey: 'achievements.items.rel_deadlift_2_0.title',
    descriptionKey: 'achievements.items.rel_deadlift_2_0.desc',
  },

  // ---------------------------------------------------------------------------
  // dots_tier (strength) — 4 milestones
  // ---------------------------------------------------------------------------
  {
    id: 'dots_250',
    category: 'strength',
    group: 'dots_tier',
    tier: 1,
    target: 250,
    unit: 'dots',
    tagKey: 'achievements.tags.dotsNovice',
    titleKey: 'achievements.items.dots_250.title',
    descriptionKey: 'achievements.items.dots_250.desc',
  },
  {
    id: 'dots_325',
    category: 'strength',
    group: 'dots_tier',
    tier: 2,
    target: 325,
    unit: 'dots',
    tagKey: 'achievements.tags.dotsIntermediate',
    titleKey: 'achievements.items.dots_325.title',
    descriptionKey: 'achievements.items.dots_325.desc',
  },
  {
    id: 'dots_400',
    category: 'strength',
    group: 'dots_tier',
    tier: 3,
    target: 400,
    unit: 'dots',
    tagKey: 'achievements.tags.dotsAdvanced',
    titleKey: 'achievements.items.dots_400.title',
    descriptionKey: 'achievements.items.dots_400.desc',
  },
  {
    id: 'dots_475',
    category: 'strength',
    group: 'dots_tier',
    tier: 4,
    target: 475,
    unit: 'dots',
    tagKey: 'achievements.tags.dotsElite',
    titleKey: 'achievements.items.dots_475.title',
    descriptionKey: 'achievements.items.dots_475.desc',
  },

  // ---------------------------------------------------------------------------
  // sessions (discipline) — 4 milestones
  // ---------------------------------------------------------------------------
  {
    id: 'sessions_1',
    category: 'discipline',
    group: 'sessions',
    tier: 1,
    target: 1,
    unit: 'sessions',
    titleKey: 'achievements.items.sessions_1.title',
    descriptionKey: 'achievements.items.sessions_1.desc',
  },
  {
    id: 'sessions_10',
    category: 'discipline',
    group: 'sessions',
    tier: 2,
    target: 10,
    unit: 'sessions',
    titleKey: 'achievements.items.sessions_10.title',
    descriptionKey: 'achievements.items.sessions_10.desc',
  },
  {
    id: 'sessions_50',
    category: 'discipline',
    group: 'sessions',
    tier: 3,
    target: 50,
    unit: 'sessions',
    titleKey: 'achievements.items.sessions_50.title',
    descriptionKey: 'achievements.items.sessions_50.desc',
  },
  {
    id: 'sessions_100',
    category: 'discipline',
    group: 'sessions',
    tier: 4,
    target: 100,
    unit: 'sessions',
    titleKey: 'achievements.items.sessions_100.title',
    descriptionKey: 'achievements.items.sessions_100.desc',
  },

  // ---------------------------------------------------------------------------
  // tonnage (discipline) — 3 milestones
  // ---------------------------------------------------------------------------
  {
    id: 'tonnage_10t',
    category: 'discipline',
    group: 'tonnage',
    tier: 1,
    target: 10,
    unit: 'tonnes',
    titleKey: 'achievements.items.tonnage_10t.title',
    descriptionKey: 'achievements.items.tonnage_10t.desc',
  },
  {
    id: 'tonnage_100t',
    category: 'discipline',
    group: 'tonnage',
    tier: 2,
    target: 100,
    unit: 'tonnes',
    titleKey: 'achievements.items.tonnage_100t.title',
    descriptionKey: 'achievements.items.tonnage_100t.desc',
  },
  {
    id: 'tonnage_500t',
    category: 'discipline',
    group: 'tonnage',
    tier: 3,
    target: 500,
    unit: 'tonnes',
    titleKey: 'achievements.items.tonnage_500t.title',
    descriptionKey: 'achievements.items.tonnage_500t.desc',
  },

  // ---------------------------------------------------------------------------
  // consistency (discipline) — 3 milestones
  // ---------------------------------------------------------------------------
  {
    id: 'streak_weeks_4',
    category: 'discipline',
    group: 'consistency',
    tier: 1,
    target: 4,
    unit: 'weeks',
    titleKey: 'achievements.items.streak_weeks_4.title',
    descriptionKey: 'achievements.items.streak_weeks_4.desc',
  },
  {
    id: 'streak_weeks_12',
    category: 'discipline',
    group: 'consistency',
    tier: 2,
    target: 12,
    unit: 'weeks',
    titleKey: 'achievements.items.streak_weeks_12.title',
    descriptionKey: 'achievements.items.streak_weeks_12.desc',
  },
  {
    id: 'streak_weeks_26',
    category: 'discipline',
    group: 'consistency',
    tier: 3,
    target: 26,
    unit: 'weeks',
    titleKey: 'achievements.items.streak_weeks_26.title',
    descriptionKey: 'achievements.items.streak_weeks_26.desc',
  },
];

/** Canonical display order of achievement groups. */
export const ACHIEVEMENT_GROUP_ORDER: readonly AchievementGroup[] = [
  'plate_club',
  'sbd_total',
  'relative_strength',
  'dots_tier',
  'sessions',
  'tonnage',
  'consistency',
];

/** Translation key for each achievement group's heading. */
export const ACHIEVEMENT_GROUP_TITLE_KEYS: Record<AchievementGroup, string> = {
  plate_club: 'achievements.groups.plate_club',
  sbd_total: 'achievements.groups.sbd_total',
  relative_strength: 'achievements.groups.relative_strength',
  dots_tier: 'achievements.groups.dots_tier',
  sessions: 'achievements.groups.sessions',
  tonnage: 'achievements.groups.tonnage',
  consistency: 'achievements.groups.consistency',
};

/** O(1) lookup of a definition by its id. */
export const ACHIEVEMENT_BY_ID: ReadonlyMap<string, AchievementDefinition> = new Map(
  ACHIEVEMENT_CATALOG.map((item) => [item.id, item]),
);
