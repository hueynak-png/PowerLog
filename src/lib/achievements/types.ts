/**
 * Achievement / Strength Milestones engine — public type definitions.
 *
 * This module is intentionally type-only: it declares the data contracts used
 * by the pure-derived achievement evaluator. It contains no runtime code, no
 * side effects, and no external dependencies.
 */

/** Broad classification of an achievement. */
export type AchievementCategory = 'strength' | 'discipline';

/** Logical grouping used to organise achievements in the UI. */
export type AchievementGroup =
  | 'plate_club'
  | 'sbd_total'
  | 'relative_strength'
  | 'dots_tier'
  | 'sessions'
  | 'tonnage'
  | 'consistency';

/** Unit used to interpret a definition's target and an evaluation's value. */
export type AchievementUnit =
  | 'kg'
  | 'tonnes'
  | 'bw_ratio'
  | 'dots'
  | 'sessions'
  | 'weeks';

/** Lifts tracked by the achievement engine. */
export type AchievementLiftKey = 'squat' | 'bench' | 'deadlift';

/** A single dated numeric observation (date is an ISO calendar day, YYYY-MM-DD). */
export interface DatedMetricEvent {
  /** Calendar day in `YYYY-MM-DD` format. */
  date: string;
  /** Observed value for the metric. */
  value: number;
}

/** Aggregated training activity for one calendar week. */
export interface WeeklySessionBucket {
  /** Start of the week in `YYYY-MM-DD` format. */
  weekStart: string;
  /** Number of sessions completed during the week. */
  completedSessions: number;
  /** Number of rest days recorded during the week. */
  restDays: number;
  /** Most recent session date within the week, if any. */
  lastSessionDate?: string;
}

/** A dated bodyweight measurement. */
export interface BodyweightSnapshot {
  /** Calendar day in `YYYY-MM-DD` format. */
  date: string;
  /** Recorded bodyweight in kilograms. */
  bodyweight: number;
}

/**
 * Precomputed, pure-derived facts consumed by the achievement evaluator.
 *
 * Collections are expected to be ordered chronologically, but evaluators should
 * not rely on it and may sort defensively.
 */
export interface AchievementFacts {
  athleteSex: 'male' | 'female';
  /** Heaviest actual (not estimated) weight lifted per lift, over time. */
  liftActualWeights: Record<AchievementLiftKey, DatedMetricEvent[]>;
  /** Reliable estimated-one-rep-max observations per lift, over time. */
  liftReliableE1rms: Record<AchievementLiftKey, DatedMetricEvent[]>;
  /** Bodyweight measurements, oldest first. */
  bodyweightHistory: BodyweightSnapshot[];
  /** ISO days on which a session was completed. */
  completedSessionDates: string[];
  /** Dated session tonnage totals, in kilograms. */
  sessionTonnageEvents: DatedMetricEvent[];
  /** Per-week session activity buckets. */
  weeklyBuckets: WeeklySessionBucket[];
}

/** Static, locale-agnostic definition of a single achievement. */
export interface AchievementDefinition {
  id: string;
  category: AchievementCategory;
  group: AchievementGroup;
  tier: number;
  target: number;
  unit: AchievementUnit;
  /** Translation key for the achievement title. */
  titleKey: string;
  /** Translation key for the achievement description. */
  descriptionKey: string;
  /** Present when the achievement targets a specific lift. */
  liftKey?: AchievementLiftKey;
  /** Optional translation key for a display tag. */
  tagKey?: string;
}

/** Outcome of evaluating a definition against the athlete's facts. */
export interface EvaluatedAchievement {
  definition: AchievementDefinition;
  unlocked: boolean;
  currentValue: number;
  targetValue: number;
  /** Normalised progress in the range `0..1`. */
  progress: number;
  /** ISO day the achievement was first achieved, or `null` when locked. */
  achievedDate: string | null;
  /** Set when evaluation depends on data that is currently unavailable. */
  missingRequirement?: 'bodyweight';
}

/** Rolled-up overview of an athlete's achievement state. */
export interface AchievementSummary {
  totalCount: number;
  unlockedCount: number;
  /** Unlocked divided by total, clamped to `0..1`. */
  completionRatio: number;
  byCategory: Record<AchievementCategory, { unlocked: number; total: number }>;
  currentWeeklyStreak: number;
  bestWeeklyStreak: number;
  totalTonnageKg: number;
  totalCompletedSessions: number;
  peakSbdTotalKg: number;
  peakDots: number;
  /** Nearest locked achievements, ordered for display. */
  nextMilestones: EvaluatedAchievement[];
  /** Most recently unlocked achievements, ordered for display. */
  recentUnlocked: EvaluatedAchievement[];
}

/** Full output of a single evaluation pass. */
export interface AchievementEvaluationResult {
  achievements: EvaluatedAchievement[];
  summary: AchievementSummary;
}

/** Device-local UI state persisted alongside the derived achievements. */
export interface AchievementLocalState {
  initialized: boolean;
  seenUnlockedIds: string[];
  pinnedIds: string[];
}
