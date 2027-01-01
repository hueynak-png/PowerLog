import type { PowerLogDatabase } from '@/src/db/types';
import type {
  NutritionCyclingMode,
  NutritionDayType,
  NutritionEntry,
  NutritionGoal,
  NutritionRolloverMode,
  Profile,
} from '@/src/domain/types';
import {
  resolveFullMacroTargets,
  type FullMacroTargets,
  type NutritionProfileInput,
} from '@/src/lib/nutrition';
import {
  buildWeeklyTrainingNutritionContext,
  getNutritionWeekDateRange,
  type WeeklyTrainingNutritionContext,
} from '@/src/lib/nutritionContext';
import {
  computeDayTypeCalorieTargets,
  isAutoTrainingBoostEnabled,
  resolveDynamicNutritionPlan,
  summarizeAutoBoostForWeek,
  type DayTypeCalorieTargets,
  type DynamicNutritionPlan,
} from '@/src/lib/nutritionDynamicEngine';
import { getLatestBodyweight } from '@/src/repositories/bodyweightRepository';
import { getNutritionByDateRange } from '@/src/repositories/nutritionRepository';
import { getProfile } from '@/src/repositories/profileRepository';

import { loadWeeklyTrainingNutritionContext } from './nutritionContextService';

export type NutritionTargetResolutionSource =
  | 'persisted_entry'
  | 'dynamic_plan';

export interface ResolveBaselineNutritionTargetsOptions {
  profile: (NutritionProfileInput & Partial<Profile>) | null | undefined;
  latestBodyweightKg?: number | null;
  goal?: NutritionGoal;
  trainingDaysPerWeek?: number;
  heavyDaysPerWeek?: number;
  weeklyTrainingContext?: WeeklyTrainingNutritionContext | null;
}

export interface BaselineNutritionTargetsResult {
  fullTargets: FullMacroTargets;
  cyclingMode: NutritionCyclingMode;
  rolloverMode: NutritionRolloverMode;
  trainingDaysPerWeek: number;
  effectiveBoostPct: number;
  isAutoBoost: boolean;
  dayTypeCalories: DayTypeCalorieTargets;
}

export interface ResolveNutritionTargetsForDateInput {
  date: string;
  profile: Profile | null | undefined;
  latestBodyweightKg?: number | null;
  weeklyTrainingContext?: WeeklyTrainingNutritionContext | null;
  weekNutritionEntries?: NutritionEntry[];
  entryForDate?: NutritionEntry | null;
  todayActualCalories?: number | null;
  /**
   * When true, any finite positive `resolved_*_target` snapshot persisted on `entryForDate`
   * takes precedence over live dynamic recomputation (useful for post-workout / historical views).
   * Live editing surfaces (e.g. `TodayNutritionCard`) pass `false` (default) so adjustments react immediately.
   */
  preferPersistedSnapshot?: boolean;
}

export interface NutritionTargetsForDateResult {
  date: string;
  source: NutritionTargetResolutionSource;
  goal: NutritionGoal;
  cyclingMode: NutritionCyclingMode;
  rolloverMode: NutritionRolloverMode;
  dayType: NutritionDayType;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fatFloor: number;
  fatSoftCap: number;
  carbFloor: number;
  calorieTarget: number;
  proteinTarget: number;
  carbTargetGrams: number;
  fatTargetGrams: number;
  fatFloorGrams: number;
  fatSoftCapGrams: number;
  isAutoProtein: boolean;
  isAutoCalories: boolean;
  isAutoFat: boolean;
  isAutoCarbs: boolean;
  baseTargets: FullMacroTargets;
  dayTypeCalories: DayTypeCalorieTargets;
  dynamicPlan: DynamicNutritionPlan;
}

export interface GetNutritionTargetsForDateOptions {
  profile?: Profile | null;
  latestBodyweightKg?: number | null;
  weeklyTrainingContext?: WeeklyTrainingNutritionContext | null;
  weekNutritionEntries?: NutritionEntry[];
  entryForDate?: NutritionEntry | null;
  todayActualCalories?: number | null;
  preferPersistedSnapshot?: boolean;
}

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isNonNegativeFinite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Resolve profile-level baseline macro & day-type calorie targets (period summaries,
 * analytics cards, weekly review payloads, and target-sheet previews) with consistent
 * auto-boost handling.
 */
export const resolveBaselineNutritionTargets = (
  options: ResolveBaselineNutritionTargetsOptions,
): BaselineNutritionTargetsResult => {
  const { profile, latestBodyweightKg, goal, weeklyTrainingContext } = options;
  const fullTargets = resolveFullMacroTargets(profile, latestBodyweightKg, goal);
  const cyclingMode: NutritionCyclingMode =
    profile?.nutritionCyclingMode ?? 'training_rest';
  const rolloverMode: NutritionRolloverMode =
    profile?.nutritionRolloverMode ?? 'gentle_weekly';

  const rawTrainingDays =
    options.trainingDaysPerWeek ??
    weeklyTrainingContext?.plannedTrainingDaysCount ??
    profile?.preferredTrainingDaysPerWeek ??
    4;
  const trainingDaysPerWeek = Math.min(
    7,
    Math.max(0, Math.round(Number.isFinite(rawTrainingDays) ? rawTrainingDays : 4)),
  );

  const isAutoBoost = isAutoTrainingBoostEnabled(profile as Profile | null);
  let effectiveBoostPct: number;
  if (isAutoBoost) {
    const summary = summarizeAutoBoostForWeek(
      weeklyTrainingContext ?? null,
      profile?.preferredTrainingDaysPerWeek ?? (trainingDaysPerWeek || 4),
    );
    effectiveBoostPct = summary.weeklyAvgBoostPct;
  } else {
    effectiveBoostPct = profile?.trainingDayCalorieBoostPct ?? 0.08;
  }

  const defaultHeavyDays =
    cyclingMode === 'intensity_tiered' && trainingDaysPerWeek > 0
      ? Math.min(trainingDaysPerWeek, Math.max(1, Math.round(trainingDaysPerWeek / 2)))
      : 0;
  const heavyDaysPerWeek = options.heavyDaysPerWeek ?? defaultHeavyDays;

  const dayTypeCalories = computeDayTypeCalorieTargets({
    baseAvgCalories: fullTargets.calorieTarget,
    cyclingMode,
    trainingDaysPerWeek,
    heavyDaysPerWeek,
    boostPct: effectiveBoostPct,
  });

  return {
    fullTargets,
    cyclingMode,
    rolloverMode,
    trainingDaysPerWeek,
    effectiveBoostPct,
    isAutoBoost,
    dayTypeCalories,
  };
};

/**
 * Pure synchronous facade resolving nutrition targets for a single calendar date,
 * unifying persisted `resolved_*_target` snapshots with live `resolveDynamicNutritionPlan`
 * (including Phase 0C unscheduled-week calorie conservation and `carb_floor_protected`).
 */
export const resolveNutritionTargetsForDate = (
  input: ResolveNutritionTargetsForDateInput,
): NutritionTargetsForDateResult => {
  const {
    date,
    profile,
    latestBodyweightKg,
    weeklyTrainingContext = null,
    weekNutritionEntries = [],
    todayActualCalories = null,
    preferPersistedSnapshot = false,
  } = input;

  const baseTargets = resolveFullMacroTargets(profile ?? null, latestBodyweightKg);

  const matchedEntry =
    input.entryForDate ??
    weekNutritionEntries.find((entry) => entry?.date === date) ??
    null;

  const entriesWithTarget =
    matchedEntry && !weekNutritionEntries.some((entry) => entry?.date === date)
      ? [...weekNutritionEntries, matchedEntry]
      : weekNutritionEntries;

  const effectiveWeeklyContext: WeeklyTrainingNutritionContext =
    weeklyTrainingContext ??
    buildWeeklyTrainingNutritionContext(
      date,
      matchedEntry?.dayTypeOverride
        ? [{ date, hasExplicitRestDay: false, manualOverride: matchedEntry.dayTypeOverride }]
        : [],
      profile?.preferredTrainingDaysPerWeek ?? 4,
    );

  const dynamicPlan = resolveDynamicNutritionPlan({
    date,
    profile: profile ?? null,
    latestBodyweightKg,
    weeklyTrainingContext: effectiveWeeklyContext,
    weekNutritionEntries: entriesWithTarget,
    todayActualCalories:
      typeof todayActualCalories === 'number' && Number.isFinite(todayActualCalories)
        ? todayActualCalories
        : undefined,
  });

  const hasPersistedSnapshot =
    preferPersistedSnapshot &&
    matchedEntry !== null &&
    (isPositiveFinite(matchedEntry.resolvedCalorieTarget) ||
      isPositiveFinite(matchedEntry.resolvedProteinTarget) ||
      isNonNegativeFinite(matchedEntry.resolvedCarbTarget) ||
      isPositiveFinite(matchedEntry.resolvedFatTarget));

  const calories = hasPersistedSnapshot && isPositiveFinite(matchedEntry?.resolvedCalorieTarget)
    ? Math.round(matchedEntry.resolvedCalorieTarget)
    : dynamicPlan.effectiveTargets.calories;

  const protein = hasPersistedSnapshot && isPositiveFinite(matchedEntry?.resolvedProteinTarget)
    ? Math.round(matchedEntry.resolvedProteinTarget)
    : dynamicPlan.effectiveTargets.protein;

  const carbs = hasPersistedSnapshot && isNonNegativeFinite(matchedEntry?.resolvedCarbTarget)
    ? Math.round(matchedEntry.resolvedCarbTarget)
    : dynamicPlan.effectiveTargets.carbs;

  const fat = hasPersistedSnapshot && isPositiveFinite(matchedEntry?.resolvedFatTarget)
    ? Math.round(matchedEntry.resolvedFatTarget)
    : dynamicPlan.effectiveTargets.fat;

  const fatFloor = dynamicPlan.effectiveTargets.fatFloor;
  const fatSoftCap = dynamicPlan.effectiveTargets.fatSoftCap;
  const carbFloor = dynamicPlan.effectiveTargets.carbFloor;

  return {
    date,
    source: hasPersistedSnapshot ? 'persisted_entry' : 'dynamic_plan',
    goal: dynamicPlan.goal,
    cyclingMode: dynamicPlan.cyclingMode,
    rolloverMode: dynamicPlan.rolloverMode,
    dayType: dynamicPlan.dayType,
    calories,
    protein,
    carbs,
    fat,
    fatFloor,
    fatSoftCap,
    carbFloor,
    calorieTarget: calories,
    proteinTarget: protein,
    carbTargetGrams: carbs,
    fatTargetGrams: fat,
    fatFloorGrams: fatFloor,
    fatSoftCapGrams: fatSoftCap,
    isAutoProtein: baseTargets.isAutoProtein,
    isAutoCalories: baseTargets.isAutoCalories,
    isAutoFat: baseTargets.isAutoFat,
    isAutoCarbs: baseTargets.isAutoCarbs,
    baseTargets,
    dayTypeCalories: {
      rest: dynamicPlan.dayTypePreview.rest.calories,
      training: dynamicPlan.dayTypePreview.training.calories,
      heavy: dynamicPlan.dayTypePreview.heavy.calories,
    },
    dynamicPlan,
  };
};

/**
 * Single DB-backed async facade for resolving a date's nutrition targets.
 * Automatically loads any omitted profile, bodyweight, week entries, or weekly training context.
 */
export const getNutritionTargetsForDate = async (
  db: PowerLogDatabase,
  date: string,
  options: GetNutritionTargetsForDateOptions = {},
): Promise<NutritionTargetsForDateResult> => {
  const { weekStartDate, weekEndDate } = getNutritionWeekDateRange(date);

  const [resolvedProfile, resolvedBodyweightKg, resolvedWeekEntries] = await Promise.all([
    options.profile !== undefined
      ? Promise.resolve(options.profile)
      : getProfile(db).catch(() => null),
    options.latestBodyweightKg !== undefined
      ? Promise.resolve(options.latestBodyweightKg)
      : getLatestBodyweight(db)
          .then((bw) => (bw && isPositiveFinite(bw.bodyweight) ? bw.bodyweight : null))
          .catch(() => null),
    options.weekNutritionEntries !== undefined
      ? Promise.resolve(options.weekNutritionEntries)
      : getNutritionByDateRange(db, weekStartDate, weekEndDate).catch(() => [] as NutritionEntry[]),
  ]);

  const resolvedWeeklyContext =
    options.weeklyTrainingContext !== undefined
      ? options.weeklyTrainingContext
      : await loadWeeklyTrainingNutritionContext(
          db,
          date,
          resolvedProfile,
          resolvedWeekEntries,
        ).catch(() => null);

  return resolveNutritionTargetsForDate({
    date,
    profile: resolvedProfile,
    latestBodyweightKg: resolvedBodyweightKg,
    weeklyTrainingContext: resolvedWeeklyContext,
    weekNutritionEntries: resolvedWeekEntries,
    entryForDate: options.entryForDate,
    todayActualCalories: options.todayActualCalories,
    preferPersistedSnapshot: options.preferPersistedSnapshot,
  });
};
