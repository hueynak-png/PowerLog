import type {
  NutritionCyclingMode,
  NutritionDayType,
  NutritionEntry,
  NutritionGoal,
  NutritionRolloverMode,
  Profile,
} from '@/src/domain/types';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import {
  calculateFoodTotals,
  isSuspectedPartialNutritionLog,
  resolveNutritionTargets,
} from '@/src/lib/nutrition';
import type {
  DailyTrainingNutritionContext,
  WeeklyTrainingNutritionContext,
} from '@/src/lib/nutritionContext';

/* -------------------------------------------------------------------------- */
/* 1. Public constants                                                        */
/* -------------------------------------------------------------------------- */

export const DEFAULT_TRAINING_BOOST_PCT = 0.10;
export const MIN_TRAINING_BOOST_PCT = 0.04;
export const MAX_TRAINING_BOOST_PCT = 0.20;
export const DEFAULT_HEAVY_BOOST_PCT = 0.14;
export const ROLLOVER_DAMPING = 0.75;
export const ROLLOVER_MAX_DAILY_PCT = 0.12;
export const ROLLOVER_MAX_DAILY_KCAL = 280;
export const REST_DAY_ROLLOVER_WEIGHT = 1.3;
export const TRAINING_DAY_ROLLOVER_WEIGHT = 0.7;
export const HEAVY_DAY_ROLLOVER_WEIGHT = 0.5;

/** Minimal daily calorie floor used when a rest-day target is solved. */
const MIN_REST_DAY_CALORIES = 1200;

/** Heavy days absorb at most 50% of the generic daily rollover cap. */
const HEAVY_DAY_ROLLOVER_PROTECTION_RATIO = 0.5;

/** Carb / fat floor conflict reporting threshold (mirrors nutrition.ts). */
const MACRO_CONFLICT_THRESHOLD_KCAL = 60;

/* -------------------------------------------------------------------------- */
/* 2. Public types                                                            */
/* -------------------------------------------------------------------------- */

export interface MacroDayPlan {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fatFloor: number;
  fatSoftCap: number;
  carbFloor: number;
}

export type RolloverGuardrailCode =
  | 'protein_locked'
  | 'daily_cap_clamped'
  | 'fat_floor_protected'
  | 'carb_floor_protected'
  | 'partial_logs_ignored'
  | 'heavy_day_protected';

export type AutoBoostFactorCode =
  | 'deload_week'
  | 'phase_hypertrophy'
  | 'phase_strength'
  | 'heavy_compound'
  | 'high_volume'
  | 'moderate_high_volume'
  | 'low_volume'
  | 'long_session'
  | 'short_session'
  | 'high_intensity'
  | 'frequency_capped'
  | 'default_plan';

export interface AutoBoostDayResult {
  boostPct: number;
  maxSafeBoostPct: number;
  factors: AutoBoostFactorCode[];
}

export interface AutoBoostWeekSummary {
  weeklyAvgBoostPct: number;
  minTrainingBoostPct: number;
  maxTrainingBoostPct: number;
  maxSafeBoostPct: number;
  trainingDaysPerWeek: number;
  restDaysPerWeek: number;
  isDeloadWeek: boolean;
  hasActiveProgramSchedule: boolean;
  frequencyCapped: boolean;
  factors: AutoBoostFactorCode[];
}

export interface DynamicNutritionBreakdown {
  baseAvgCalories: number;
  dayTypeDeltaKcal: number;
  rolloverDeltaKcal: number;
  effectiveCalories: number;
  priorCumulativeDeviationKcal: number;
  validPriorLoggedDays: number;
  ignoredPartialDates: string[];
  remainingWeekDays: number;
  guardrailsTriggered: RolloverGuardrailCode[];
  isAutoBoost: boolean;
  appliedBoostPct: number;
  weeklyAvgTrainingBoostPct: number;
  boostFactors: AutoBoostFactorCode[];
}

export interface WeeklyNutritionBudgetSummary {
  weekStartDate: string;
  weekEndDate: string;
  weeklyBudgetCalories: number;
  consumedBeforeTodayCalories: number;
  todayActualCalories: number;
  weeklyConsumedCalories: number;
  weeklyRemainingCalories: number;
  validLoggedDaysBeforeToday: number;
  ignoredPartialDates: string[];
}

export interface DynamicNutritionPlan {
  date: string;
  goal: NutritionGoal;
  cyclingMode: NutritionCyclingMode;
  rolloverMode: NutritionRolloverMode;
  dayType: NutritionDayType;
  effectiveDayTypeForMacros: NutritionDayType; // training_rest 模式下 heavy 归并到 training；flat 下均归平
  autoDayType: NutritionDayType;
  isManualDayTypeOverride: boolean;
  isDeloadWeek: boolean;
  deloadMaintenanceAdvisory: boolean;
  hasMacroCalorieConflict: boolean;
  macroConflictDeltaKcal: number;
  baseAvgTargets: MacroDayPlan;
  dayBaselineTargets: MacroDayPlan;
  effectiveTargets: MacroDayPlan;
  dayTypePreview: {
    rest: MacroDayPlan;
    training: MacroDayPlan;
    heavy: MacroDayPlan;
  };
  breakdown: DynamicNutritionBreakdown;
  weeklyBudget: WeeklyNutritionBudgetSummary;
}

export interface MacroDayPlanOptions {
  customFatGrams?: number | null;
  customCarbGrams?: number | null;
  baseAvgCaloriesForFloor?: number | null;
}

export interface BuildMacroDayPlanInput extends MacroDayPlanOptions {
  calories: number;
  protein: number;
  bodyweightKg?: number | null;
  dayType: NutritionDayType;
}

export interface DayTypeCalorieTargets {
  rest: number;
  training: number;
  heavy: number;
}

export interface ComputeDayTypeCalorieTargetsInput {
  baseAvgCalories: number;
  cyclingMode: NutritionCyclingMode;
  trainingDaysPerWeek: number;
  heavyDaysPerWeek?: number;
  boostPct?: number | null;
}

export interface ResolveDynamicNutritionPlanInput {
  date: string;
  profile: Profile | null;
  latestBodyweightKg?: number | null;
  weeklyTrainingContext: WeeklyTrainingNutritionContext;
  weekNutritionEntries: NutritionEntry[];
  todayActualCalories?: number;
}

/* -------------------------------------------------------------------------- */
/* 3. Small numeric helpers                                                   */
/* -------------------------------------------------------------------------- */

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isPositiveFinite = (value: unknown): value is number =>
  isFiniteNumber(value) && value > 0;

const toNonNegative = (value: unknown): number =>
  isFiniteNumber(value) ? Math.max(0, value) : 0;

const clampNumber = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const roundTo10 = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value / 10) * 10;
};

const roundToTwoDecimals = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
};

const normalizeDayType = (value: unknown): NutritionDayType =>
  value === 'heavy' ? 'heavy' : value === 'training' ? 'training' : 'rest';

/* -------------------------------------------------------------------------- */
/* 4. buildMacroDayPlan                                                       */
/* -------------------------------------------------------------------------- */

const FAT_PER_KG_BY_DAY_TYPE: Record<NutritionDayType, number> = {
  heavy: 0.75,
  training: 0.8,
  rest: 1.0,
};

const FAT_RATIO_BY_DAY_TYPE: Record<NutritionDayType, number> = {
  heavy: 0.22,
  training: 0.24,
  rest: 0.31,
};

const FAT_SOFT_CAP_RATIO: Record<NutritionDayType, number> = {
  heavy: 0.30,
  training: 0.30,
  rest: 0.38,
};

const CARB_FLOOR_PER_KG: Record<NutritionDayType, number> = {
  heavy: 2.0,
  training: 2.0,
  rest: 1.5,
};

const CARB_FLOOR_FALLBACK: Record<NutritionDayType, number> = {
  heavy: 140,
  training: 140,
  rest: 100,
};

export function buildMacroDayPlan(input: BuildMacroDayPlanInput): MacroDayPlan;
export function buildMacroDayPlan(
  calories: number,
  protein: number,
  bodyweightKg: number | null | undefined,
  dayType: NutritionDayType,
  options?: MacroDayPlanOptions,
): MacroDayPlan;
export function buildMacroDayPlan(
  inputOrCalories: BuildMacroDayPlanInput | number,
  proteinArg?: number,
  bodyweightArg?: number | null,
  dayTypeArg?: NutritionDayType,
  optionsArg?: MacroDayPlanOptions,
): MacroDayPlan {
  const input: BuildMacroDayPlanInput =
    typeof inputOrCalories === 'number'
      ? {
          calories: inputOrCalories,
          protein: proteinArg ?? 0,
          bodyweightKg: bodyweightArg ?? null,
          dayType: dayTypeArg ?? 'rest',
          customFatGrams: optionsArg?.customFatGrams ?? null,
          customCarbGrams: optionsArg?.customCarbGrams ?? null,
          baseAvgCaloriesForFloor: optionsArg?.baseAvgCaloriesForFloor ?? null,
        }
      : inputOrCalories;

  const caloriesInput = Math.round(toNonNegative(input?.calories));
  const protein = Math.round(toNonNegative(input?.protein));
  const bodyweightKg = isPositiveFinite(input?.bodyweightKg) ? input.bodyweightKg : null;
  const dayType = normalizeDayType(input?.dayType);
  const floorBaseCalories = isPositiveFinite(input?.baseAvgCaloriesForFloor)
    ? input.baseAvgCaloriesForFloor
    : caloriesInput;

  /* --- floors ------------------------------------------------------------- */
  const fatFloor = Math.max(
    Math.round((floorBaseCalories * 0.2) / 9),
    bodyweightKg !== null ? Math.round(bodyweightKg * 0.7) : 0,
  );

  const carbFloor =
    bodyweightKg !== null
      ? Math.round(bodyweightKg * CARB_FLOOR_PER_KG[dayType])
      : CARB_FLOOR_FALLBACK[dayType];

  const customFat = isPositiveFinite(input?.customFatGrams)
    ? Math.round(input.customFatGrams)
    : null;
  const customCarb = isPositiveFinite(input?.customCarbGrams)
    ? Math.round(input.customCarbGrams)
    : null;

  /* --- fat target ---------------------------------------------------------- */
  let fat: number;

  if (customFat !== null) {
    fat = Math.max(fatFloor, customFat);
  } else {
    const recommendedFat =
      bodyweightKg !== null
        ? Math.round(bodyweightKg * FAT_PER_KG_BY_DAY_TYPE[dayType])
        : Math.round((caloriesInput * FAT_RATIO_BY_DAY_TYPE[dayType]) / 9);

    fat = Math.max(fatFloor, recommendedFat);

    // Never squeeze the remaining carbs below the physiological carb floor.
    const remainingAfterProtein = caloriesInput - protein * 4;
    const maxFatForCarbFloor = Math.floor((remainingAfterProtein - carbFloor * 4) / 9);
    if (fat > maxFatForCarbFloor) {
      fat = Math.max(fatFloor, maxFatForCarbFloor);
    }
  }

  fat = Math.max(0, Math.round(fat));

  /* --- soft cap ------------------------------------------------------------ */
  const fatSoftCap = Math.max(
    fat + 10,
    Math.round((caloriesInput * FAT_SOFT_CAP_RATIO[dayType]) / 9),
  );

  /* --- carbs --------------------------------------------------------------- */
  let carbs: number;
  if (customCarb !== null) {
    carbs = Math.max(0, customCarb);
  } else {
    carbs = Math.max(0, Math.round((caloriesInput - protein * 4 - fat * 9) / 4));
  }

  /* --- strict 4 / 4 / 9 closure -------------------------------------------- */
  let calories = caloriesInput;
  const hasCustomMacro = customFat !== null || customCarb !== null;

  if (!hasCustomMacro && protein * 4 + fatFloor * 9 <= caloriesInput) {
    // Rounding carbs to whole grams keeps the closure error <= 2 kcal (< 4 kcal).
    calories = protein * 4 + carbs * 4 + fat * 9;
  }

  return {
    calories: Math.max(0, Math.round(calories)),
    protein,
    carbs,
    fat,
    fatFloor: Math.max(0, fatFloor),
    fatSoftCap: Math.max(0, fatSoftCap),
    carbFloor: Math.max(0, carbFloor),
  };
}

/* -------------------------------------------------------------------------- */
/* 5. computeDayTypeCalorieTargets                                            */
/* -------------------------------------------------------------------------- */

export function computeDayTypeCalorieTargets(
  input: ComputeDayTypeCalorieTargetsInput,
): DayTypeCalorieTargets;
export function computeDayTypeCalorieTargets(
  baseAvgCalories: number,
  cyclingMode: NutritionCyclingMode,
  trainingDaysPerWeek: number,
  heavyDaysPerWeek?: number,
  boostPct?: number | null,
): DayTypeCalorieTargets;
export function computeDayTypeCalorieTargets(
  inputOrBase: ComputeDayTypeCalorieTargetsInput | number,
  cyclingModeArg?: NutritionCyclingMode,
  trainingDaysArg?: number,
  heavyDaysArg?: number,
  boostPctArg?: number | null,
): DayTypeCalorieTargets {
  const input: ComputeDayTypeCalorieTargetsInput =
    typeof inputOrBase === 'number'
      ? {
          baseAvgCalories: inputOrBase,
          cyclingMode: cyclingModeArg ?? 'flat',
          trainingDaysPerWeek: trainingDaysArg ?? 0,
          heavyDaysPerWeek: heavyDaysArg ?? 0,
          boostPct: boostPctArg ?? null,
        }
      : inputOrBase;

  const baseAvgCalories = Math.round(toNonNegative(input?.baseAvgCalories));
  const cyclingMode: NutritionCyclingMode =
    input?.cyclingMode === 'training_rest' || input?.cyclingMode === 'intensity_tiered'
      ? input.cyclingMode
      : 'flat';

  const rawBoostPct = isFiniteNumber(input?.boostPct)
    ? input.boostPct
    : DEFAULT_TRAINING_BOOST_PCT;
  const boostPct = clampNumber(
    rawBoostPct,
    MIN_TRAINING_BOOST_PCT,
    MAX_TRAINING_BOOST_PCT,
  );

  const trainingDaysPerWeek = clampNumber(
    Math.round(toNonNegative(input?.trainingDaysPerWeek)),
    0,
    7,
  );
  const heavyDaysPerWeek = clampNumber(
    Math.round(toNonNegative(input?.heavyDaysPerWeek)),
    0,
    trainingDaysPerWeek,
  );

  // Flat cycling or zero training days collapse to the weekly average.
  if (cyclingMode === 'flat' || trainingDaysPerWeek === 0) {
    return {
      rest: baseAvgCalories,
      training: baseAvgCalories,
      heavy: baseAvgCalories,
    };
  }

  // A full 7-day week in training_rest mode has no rest day to absorb the
  // surplus, so it also collapses to the weekly average.
  if (cyclingMode === 'training_rest' && trainingDaysPerWeek >= 7) {
    return {
      rest: baseAvgCalories,
      training: baseAvgCalories,
      heavy: baseAvgCalories,
    };
  }

  // 7 days of training with intensity tiers: split the week between heavy and
  // regular days while conserving the weekly calorie budget.
  if (cyclingMode === 'intensity_tiered' && trainingDaysPerWeek >= 7) {
    if (heavyDaysPerWeek >= 1 && heavyDaysPerWeek <= 6) {
      const D_H = clampNumber(heavyDaysPerWeek, 1, 6);
      const D_reg = 7 - D_H;

      const rawHeavyBoost = clampNumber(boostPct * 0.7, 0.04, 0.10);
      const maxHeavyForReg = (0.12 * D_reg) / D_H;
      const heavyBoost = Math.min(
        rawHeavyBoost,
        Math.max(0.04, Math.round(maxHeavyForReg * 100) / 100),
      );

      const heavy = roundTo10(baseAvgCalories * (1 + heavyBoost));
      const training = Math.max(
        MIN_REST_DAY_CALORIES,
        roundTo10((baseAvgCalories * 7 - heavy * D_H) / D_reg),
      );

      return { rest: training, training, heavy };
    }

    // All-heavy or no-heavy 7-day weeks degrade to the weekly average.
    return {
      rest: baseAvgCalories,
      training: baseAvgCalories,
      heavy: baseAvgCalories,
    };
  }

  const D_T = clampNumber(trainingDaysPerWeek, 1, 6);
  const D_R = 7 - D_T;

  /* --- intensity_tiered ---------------------------------------------------- */
  if (cyclingMode === 'intensity_tiered') {
    const heavyBoost = Math.min(MAX_TRAINING_BOOST_PCT, boostPct + 0.04);
    const trainBoost = Math.max(MIN_TRAINING_BOOST_PCT, boostPct - 0.02);

    const heavy = roundTo10(baseAvgCalories * (1 + heavyBoost));

    if (heavyDaysPerWeek >= 1) {
      const training = roundTo10(baseAvgCalories * (1 + trainBoost));
      const D_H = clampNumber(heavyDaysPerWeek, 0, D_T);
      const D_reg = Math.max(0, D_T - D_H);
      const rest = Math.max(
        MIN_REST_DAY_CALORIES,
        roundTo10((baseAvgCalories * 7 - heavy * D_H - training * D_reg) / D_R),
      );

      return { rest, training, heavy };
    }

    // No heavy day this week → degrade to training_rest, but keep the heavy
    // preview value so the UI can still show what a heavy day would look like.
    const training = roundTo10(baseAvgCalories * (1 + boostPct));
    const rest = Math.max(
      MIN_REST_DAY_CALORIES,
      roundTo10((baseAvgCalories * 7 - training * D_T) / D_R),
    );

    return { rest, training, heavy };
  }

  /* --- training_rest ------------------------------------------------------- */
  const training = roundTo10(baseAvgCalories * (1 + boostPct));
  const rest = Math.max(
    MIN_REST_DAY_CALORIES,
    roundTo10((baseAvgCalories * 7 - training * D_T) / D_R),
  );

  return { rest, training, heavy: training };
}

/* -------------------------------------------------------------------------- */
/* 5.1 Auto boost engine                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Auto boost is considered "enabled" whenever the profile has no explicit,
 * positive manual boost configured. A nullish / non-finite / non-positive
 * value means the engine should compute the boost automatically.
 */
export function isAutoTrainingBoostEnabled(
  profile: Pick<Profile, 'trainingDayCalorieBoostPct'> | null | undefined,
): boolean {
  const value = profile?.trainingDayCalorieBoostPct;
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return true;
  }
  return false;
}

/**
 * Computes the maximum boost percentage that can be applied on training days
 * while keeping the corresponding rest-day deficit within a safe -22% ceiling.
 */
export function computeMaxSafeTrainingBoostPct(trainingDaysPerWeek: number): number {
  const D_T = clampNumber(Math.round(trainingDaysPerWeek), 1, 6);
  const D_R = 7 - D_T;
  const raw = (0.22 * D_R) / D_T;
  const rounded = Math.round(raw * 100) / 100;
  return Math.min(0.18, Math.max(0.04, rounded));
}

/**
 * Shared day-load adjustment collector used by both the capped auto-boost and
 * the unclamped relative load score. Returns the deviation from the 0.10
 * baseline along with the matching factor codes.
 */
const collectDayLoadAdjustments = (
  dayCtx: DailyTrainingNutritionContext,
  options: { cyclePhase?: string } | null | undefined,
): { delta: number; factors: AutoBoostFactorCode[] } => {
  let delta = 0;
  const factors: AutoBoostFactorCode[] = [];

  /* --- cycle phase --------------------------------------------------------- */
  const phaseSource = dayCtx.cyclePhase ?? options?.cyclePhase;
  const phase = typeof phaseSource === 'string' ? phaseSource.toLowerCase() : '';

  if (phase === 'hypertrophy' || phase === 'accumulation' || phase === 'volume') {
    delta += 0.015;
    factors.push('phase_hypertrophy');
  } else if (
    phase === 'strength' ||
    phase === 'peaking' ||
    phase === 'peak' ||
    phase === 'intensification' ||
    phase === 'intensity' ||
    phase === 'test'
  ) {
    factors.push('phase_strength');
  }

  /* --- heavy / big compound ------------------------------------------------ */
  if (dayCtx.isLowerOrHeavyCompoundDay) {
    delta += 0.03;
    factors.push('heavy_compound');
  }

  /* --- planned working sets ------------------------------------------------ */
  const plannedSets = dayCtx.plannedWorkingSets;
  if (isFiniteNumber(plannedSets)) {
    if (plannedSets >= 20) {
      delta += 0.025;
      factors.push('high_volume');
    } else if (plannedSets >= 15) {
      delta += 0.01;
      factors.push('moderate_high_volume');
    } else if (plannedSets > 0 && plannedSets <= 10) {
      delta -= 0.025;
      factors.push('low_volume');
    }
  }

  /* --- session duration ---------------------------------------------------- */
  const durationMinutes = isPositiveFinite(dayCtx.completedDurationSeconds)
    ? dayCtx.completedDurationSeconds / 60
    : isPositiveFinite(dayCtx.estimatedDurationMinutes)
      ? dayCtx.estimatedDurationMinutes
      : null;

  if (durationMinutes !== null) {
    if (durationMinutes >= 85) {
      delta += 0.015;
      factors.push('long_session');
    } else if (durationMinutes > 0 && durationMinutes <= 45) {
      delta -= 0.02;
      factors.push('short_session');
    }
  }

  /* --- planned intensity --------------------------------------------------- */
  const avgPlannedRpe = dayCtx.avgPlannedRpe;
  const avgTargetPercent = dayCtx.avgTargetPercent;
  if (
    (isFiniteNumber(avgPlannedRpe) && avgPlannedRpe >= 8.5) ||
    (isFiniteNumber(avgTargetPercent) && avgTargetPercent >= 85)
  ) {
    delta += 0.01;
    factors.push('high_intensity');
  }

  return { delta, factors };
};

/**
 * Returns the unclamped relative day-load score (deviation from the baseline).
 * Deload weeks are forced to 0 deviation so all days stay identical.
 */
export function computeRawDayLoadScore(
  dayCtx: DailyTrainingNutritionContext,
  options: {
    trainingDaysPerWeek?: number;
    isDeloadWeek?: boolean;
    cyclePhase?: string;
  } = {},
): number {
  if (!dayCtx || dayCtx.effectiveDayType === 'rest') return 0;
  if (options?.isDeloadWeek || dayCtx.isDeloadPhase) return 0;
  return collectDayLoadAdjustments(dayCtx, options).delta;
}

/**
 * Resolves the auto-boost for a single day from its training-nutrition context.
 */
export function computeAutoBoostForDay(
  dayCtx: DailyTrainingNutritionContext,
  options: {
    trainingDaysPerWeek: number;
    isDeloadWeek?: boolean;
    cyclePhase?: string;
  },
): AutoBoostDayResult {
  const trainingDaysPerWeek = options?.trainingDaysPerWeek ?? 4;
  const maxSafeBoostPct = computeMaxSafeTrainingBoostPct(trainingDaysPerWeek);

  if (dayCtx.effectiveDayType === 'rest') {
    return { boostPct: 0, maxSafeBoostPct, factors: [] };
  }

  if (options?.isDeloadWeek || dayCtx.isDeloadPhase) {
    return { boostPct: 0.04, maxSafeBoostPct, factors: ['deload_week'] };
  }

  const { delta, factors: rawFactors } = collectDayLoadAdjustments(dayCtx, options);
  const raw = 0.10 + delta;
  const factors: AutoBoostFactorCode[] =
    rawFactors.length === 0 ? ['default_plan'] : [...rawFactors];

  const cappedBySafe = raw > maxSafeBoostPct + 0.004;
  const boostPct = roundToTwoDecimals(clampNumber(raw, 0.04, maxSafeBoostPct));

  if (cappedBySafe) {
    factors.push('frequency_capped');
  }

  return { boostPct, maxSafeBoostPct, factors };
}

/**
 * Aggregates the auto boost across the whole training week.
 */
export function summarizeAutoBoostForWeek(
  weeklyTrainingContext: WeeklyTrainingNutritionContext | null | undefined,
  preferredTrainingDaysPerWeek = 4,
): AutoBoostWeekSummary {
  const daysRecord = weeklyTrainingContext?.days ?? {};
  const allDayContexts = Object.values(daysRecord).filter(
    (ctx): ctx is DailyTrainingNutritionContext =>
      ctx != null && typeof ctx === 'object',
  );

  const trainingContexts = allDayContexts.filter(
    (ctx) => ctx.effectiveDayType !== 'rest',
  );

  const isDeloadWeek =
    typeof weeklyTrainingContext?.isDeloadWeek === 'boolean'
      ? weeklyTrainingContext.isDeloadWeek
      : allDayContexts.some((ctx) => ctx.isDeloadPhase === true);

  const hasActiveProgramSchedule =
    weeklyTrainingContext?.hasActiveProgramSchedule === true;

  const countTrainingDays = trainingContexts.length;

  const fallbackTrainingDays = clampNumber(
    Math.round(toNonNegative(preferredTrainingDaysPerWeek)),
    0,
    7,
  );
  const effectiveFallbackTrainingDays =
    fallbackTrainingDays > 0 ? fallbackTrainingDays : 4;

  /* --- no scheduled training → fall back to preferred frequency ----------- */
  if (countTrainingDays === 0) {
    const maxSafeBoostPct = computeMaxSafeTrainingBoostPct(
      effectiveFallbackTrainingDays,
    );
    const fallbackBoost = roundToTwoDecimals(
      Math.min(0.10, maxSafeBoostPct),
    );

    return {
      weeklyAvgBoostPct: fallbackBoost,
      minTrainingBoostPct: fallbackBoost,
      maxTrainingBoostPct: fallbackBoost,
      maxSafeBoostPct,
      trainingDaysPerWeek: effectiveFallbackTrainingDays,
      restDaysPerWeek: Math.max(0, 7 - effectiveFallbackTrainingDays),
      isDeloadWeek,
      hasActiveProgramSchedule,
      frequencyCapped: false,
      factors: ['default_plan'],
    };
  }

  // Without an active program schedule, a single manual toggle or one completed
  // workout does not mean the user only trains 1 day/week — anchor weekly
  // frequency to at least their preferred training days per week.
  const effectiveTrainingDays = hasActiveProgramSchedule
    ? countTrainingDays
    : Math.max(countTrainingDays, effectiveFallbackTrainingDays);

  const maxSafeBoostPct = computeMaxSafeTrainingBoostPct(effectiveTrainingDays);

  const dayResults = trainingContexts.map((ctx) =>
    computeAutoBoostForDay(ctx, {
      trainingDaysPerWeek: effectiveTrainingDays,
      isDeloadWeek,
      cyclePhase: weeklyTrainingContext?.cyclePhase,
    }),
  );

  const boostValues = dayResults.map((result) => result.boostPct);
  const totalBoost = boostValues.reduce((sum, value) => sum + value, 0);
  const weeklyAvgBoostPct = roundToTwoDecimals(totalBoost / boostValues.length);
  const minTrainingBoostPct = Math.min(...boostValues);
  const maxTrainingBoostPct = Math.max(...boostValues);

  const frequencyCapped = dayResults.some((result) =>
    result.factors.includes('frequency_capped'),
  );

  const factors: AutoBoostFactorCode[] = [];
  for (const result of dayResults) {
    for (const factor of result.factors) {
      if (!factors.includes(factor)) factors.push(factor);
    }
  }

  return {
    weeklyAvgBoostPct,
    minTrainingBoostPct,
    maxTrainingBoostPct,
    maxSafeBoostPct,
    trainingDaysPerWeek: effectiveTrainingDays,
    restDaysPerWeek: Math.max(0, 7 - effectiveTrainingDays),
    isDeloadWeek,
    hasActiveProgramSchedule,
    frequencyCapped,
    factors,
  };
}

/* -------------------------------------------------------------------------- */
/* 6. Week / entry helpers                                                    */
/* -------------------------------------------------------------------------- */

const shiftDateString = (dateStr: string, offsetDays: number): string => {
  const date = parseLocalDate(dateStr);
  date.setDate(date.getDate() + offsetDays);
  return formatLocalDate(date);
};

const buildWeekDates = (
  weekStartDate: string | undefined,
  fallbackDate: string,
): string[] => {
  const candidates: Array<string | undefined> = [weekStartDate, fallbackDate];
  let startDate: string | null = null;

  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.length === 0) continue;
    try {
      parseLocalDate(candidate);
      startDate = candidate;
      break;
    } catch {
      // Try the next candidate.
    }
  }

  if (startDate === null) return [];

  const dates: string[] = [];
  for (let offset = 0; offset < 7; offset += 1) {
    dates.push(shiftDateString(startDate, offset));
  }
  return dates;
};

const resolveEntryCalories = (entry: NutritionEntry | null | undefined): number => {
  if (!entry) return 0;

  const total = entry.totalCalories;
  if (isFiniteNumber(total) && total > 0) return Math.max(0, Math.round(total));

  const fromItems = calculateFoodTotals(entry.foodItems ?? []).calories;
  return Math.max(0, Math.round(fromItems));
};

const buildEntryMap = (entries: readonly NutritionEntry[]): Map<string, NutritionEntry> => {
  const map = new Map<string, NutritionEntry>();

  for (const entry of entries ?? []) {
    if (!entry || typeof entry.date !== 'string' || entry.date.length === 0) continue;

    const existing = map.get(entry.date);
    if (!existing) {
      map.set(entry.date, entry);
      continue;
    }

    if (resolveEntryCalories(entry) > resolveEntryCalories(existing)) {
      map.set(entry.date, {
        ...entry,
        dayTypeOverride: entry.dayTypeOverride ?? existing.dayTypeOverride,
      });
    } else if (!existing.dayTypeOverride && entry.dayTypeOverride) {
      map.set(entry.date, { ...existing, dayTypeOverride: entry.dayTypeOverride });
    }
  }

  return map;
};

const countHeavyDays = (
  context: WeeklyTrainingNutritionContext | null | undefined,
): number => {
  const days = context?.days;
  if (!days) return 0;

  let count = 0;
  for (const key of Object.keys(days)) {
    if (days[key]?.effectiveDayType === 'heavy') count += 1;
  }
  return count;
};

const dedupeGuardrails = (
  codes: readonly RolloverGuardrailCode[],
): RolloverGuardrailCode[] => {
  const result: RolloverGuardrailCode[] = [];
  for (const code of codes) {
    if (!result.includes(code)) result.push(code);
  }
  return result;
};

/* -------------------------------------------------------------------------- */
/* 7. resolveDynamicNutritionPlan                                             */
/* -------------------------------------------------------------------------- */

export const resolveDynamicNutritionPlan = (
  input: ResolveDynamicNutritionPlanInput,
): DynamicNutritionPlan => {
  const date = typeof input?.date === 'string' ? input.date : formatLocalDate(new Date());
  const profile = input?.profile ?? null;
  const entries = input?.weekNutritionEntries ?? [];
  const weeklyTrainingContext = input?.weeklyTrainingContext ?? null;

  const latestBodyweightKg = isPositiveFinite(input?.latestBodyweightKg)
    ? input.latestBodyweightKg
    : null;

  /* --- goal / modes -------------------------------------------------------- */
  const goal: NutritionGoal = profile?.nutritionGoal ?? 'maintain';
  const cyclingMode: NutritionCyclingMode = profile?.nutritionCyclingMode ?? 'training_rest';
  const rolloverMode: NutritionRolloverMode =
    profile?.nutritionRolloverMode ?? 'gentle_weekly';

  /* --- base targets -------------------------------------------------------- */
  const baseTargets = resolveNutritionTargets(profile, latestBodyweightKg);
  const baseAvgCalories = Math.max(0, Math.round(toNonNegative(baseTargets.calorieTarget)));
  const proteinTarget = Math.max(0, Math.round(toNonNegative(baseTargets.proteinTarget)));

  const customFatGrams = profile?.fatTargetGrams ?? null;
  const customCarbGrams = profile?.carbTargetGrams ?? null;

  /* --- day type resolution ------------------------------------------------- */
  const entryByDate = buildEntryMap(entries);
  const todayEntry = entryByDate.get(date) ?? null;

  const dayContext = weeklyTrainingContext?.days?.[date] ?? null;
  const autoDayType: NutritionDayType = normalizeDayType(dayContext?.autoDayType);

  const manualDayTypeOverride: NutritionDayType | null =
    todayEntry?.dayTypeOverride ?? null;

  const dayType: NutritionDayType = manualDayTypeOverride ?? dayContext?.effectiveDayType ?? autoDayType;
  const isManualDayTypeOverride = dayType !== autoDayType;

  /** Collapse the day type according to the current cycling mode. */
  const toMacroDayType = (value: NutritionDayType): NutritionDayType => {
    if (cyclingMode === 'flat') return 'rest';
    if (cyclingMode === 'training_rest' && value === 'heavy') return 'training';
    return value;
  };

  const effectiveDayTypeForMacros = toMacroDayType(dayType);

  /* --- week scaffold ------------------------------------------------------- */
  const weekDates = buildWeekDates(weeklyTrainingContext?.weekStartDate, date);
  const weekStartDate = weekDates.length > 0
    ? weekDates[0]
    : (weeklyTrainingContext?.weekStartDate ?? date);
  const weekEndDate = weekDates.length > 0
    ? weekDates[6]
    : (weeklyTrainingContext?.weekEndDate ?? date);

  const remainingDates = weekDates.filter((d) => d >= date);
  const remainingWeekDays = remainingDates.length > 0 ? remainingDates.length : 1;

  const isDeloadWeek =
    typeof weeklyTrainingContext?.isDeloadWeek === 'boolean'
      ? weeklyTrainingContext.isDeloadWeek
      : Object.values(weeklyTrainingContext?.days ?? {}).some(
          (ctx) => ctx?.isDeloadPhase === true,
        );

  const deloadMaintenanceAdvisory = isDeloadWeek && goal === 'cut';

  /* --- auto boost ---------------------------------------------------------- */
  const isAutoBoost = isAutoTrainingBoostEnabled(profile);
  const weekAutoSummary = summarizeAutoBoostForWeek(
    weeklyTrainingContext,
    profile?.preferredTrainingDaysPerWeek ?? 4,
  );
  const autoBoostActive = isAutoBoost && cyclingMode !== 'flat';

  /* --- day type calorie targets ------------------------------------------- */
  const trainingDaysPerWeek = isFiniteNumber(weeklyTrainingContext?.plannedTrainingDaysCount)
    ? weeklyTrainingContext.plannedTrainingDaysCount
    : profile?.preferredTrainingDaysPerWeek ?? 4;
  const heavyDaysPerWeek = countHeavyDays(weeklyTrainingContext);

  const contextDays = weeklyTrainingContext?.days ?? {};
  const nonRestDates = Object.keys(contextDays).filter(
    (key) => contextDays[key] && contextDays[key].effectiveDayType !== 'rest',
  );

  const trainingDaysInWeek = nonRestDates.length;
  const restDaysInWeek = Math.max(0, 7 - trainingDaysInWeek);

  let calorieTargets: DayTypeCalorieTargets;
  let intensityTieredDayKcalByDate: Map<string, number> | null = null;
  let intensityTieredBoostByDate: Map<string, number> | null = null;
  let intensityTieredRestKcal: number | null = null;

  if (
    autoBoostActive &&
    cyclingMode === 'intensity_tiered' &&
    nonRestDates.length > 0
  ) {
    if (restDaysInWeek === 0 && trainingDaysInWeek === 7) {
      /* --- 7-day training week: centered weekly conservation ---------------- */
      const dayKcalMap = new Map<string, number>();
      const dayBoostMap = new Map<string, number>();

      const scoreByDate = new Map<string, number>();
      let scoreSum = 0;
      let minScore = Number.POSITIVE_INFINITY;
      let maxScore = Number.NEGATIVE_INFINITY;

      for (const targetDate of nonRestDates) {
        const ctx = contextDays[targetDate];
        const score = computeRawDayLoadScore(ctx, {
          trainingDaysPerWeek: weekAutoSummary.trainingDaysPerWeek,
          isDeloadWeek: weekAutoSummary.isDeloadWeek,
          cyclePhase: weeklyTrainingContext?.cyclePhase,
        });
        scoreByDate.set(targetDate, score);
        scoreSum += score;
        if (score < minScore) minScore = score;
        if (score > maxScore) maxScore = score;
      }

      const meanScore = scoreSum / nonRestDates.length;

      if (maxScore - minScore < 0.005) {
        for (const targetDate of nonRestDates) {
          dayKcalMap.set(targetDate, baseAvgCalories);
          dayBoostMap.set(targetDate, 0);
        }

        calorieTargets = {
          rest: baseAvgCalories,
          training: baseAvgCalories,
          heavy: baseAvgCalories,
        };

        intensityTieredDayKcalByDate = dayKcalMap;
        intensityTieredBoostByDate = dayBoostMap;
        intensityTieredRestKcal = baseAvgCalories;
      } else {
        const rawDeltaByDate = new Map<string, number>();
        let rawDeltaSum = 0;

        for (const targetDate of nonRestDates) {
          const score = scoreByDate.get(targetDate) ?? meanScore;
          const rawDelta = clampNumber(score - meanScore, -0.10, 0.10);
          rawDeltaByDate.set(targetDate, rawDelta);
          rawDeltaSum += rawDelta;
        }

        const avgRawDelta = rawDeltaSum / nonRestDates.length;

        let totalAssigned = 0;
        let highestLoadDate = nonRestDates[0];
        let highestScore = Number.NEGATIVE_INFINITY;

        for (const targetDate of nonRestDates) {
          const rawDelta = rawDeltaByDate.get(targetDate) ?? 0;
          const centered = rawDelta - avgRawDelta;
          const dayKcal = Math.max(
            MIN_REST_DAY_CALORIES,
            roundTo10(baseAvgCalories * (1 + centered)),
          );

          dayKcalMap.set(targetDate, dayKcal);
          totalAssigned += dayKcal;

          const score = scoreByDate.get(targetDate) ?? 0;
          if (score > highestScore) {
            highestScore = score;
            highestLoadDate = targetDate;
          }
        }

        // Correct the tiny rounding remainder onto the highest-load day so the
        // weekly total stays within <= 10 kcal of baseAvgCalories * 7.
        const remainder = baseAvgCalories * 7 - totalAssigned;
        const correction = roundTo10(remainder);
        if (correction !== 0) {
          const currentKcal = dayKcalMap.get(highestLoadDate) ?? baseAvgCalories;
          dayKcalMap.set(
            highestLoadDate,
            Math.max(MIN_REST_DAY_CALORIES, currentKcal + correction),
          );
        }

        const finalKcals: number[] = [];
        for (const targetDate of nonRestDates) {
          const dayKcal = dayKcalMap.get(targetDate) ?? baseAvgCalories;
          finalKcals.push(dayKcal);

          const positiveBoost =
            baseAvgCalories > 0 && dayKcal > baseAvgCalories
              ? (dayKcal - baseAvgCalories) / baseAvgCalories
              : 0;
          dayBoostMap.set(targetDate, positiveBoost);
        }

        const sortedKcals = [...finalKcals].sort((a, b) => a - b);
        const restKcal = sortedKcals[0];
        const heavyKcal = sortedKcals[sortedKcals.length - 1];
        const trainingKcal = sortedKcals[Math.floor(sortedKcals.length / 2)];

        calorieTargets = {
          rest: restKcal,
          training: trainingKcal,
          heavy: heavyKcal,
        };

        intensityTieredDayKcalByDate = dayKcalMap;
        intensityTieredBoostByDate = dayBoostMap;
        intensityTieredRestKcal = restKcal;
      }
    } else {
      const dayKcalMap = new Map<string, number>();
      const dayBoostMap = new Map<string, number>();
      let sumTrainingKcal = 0;
      let sumHeavyKcal = 0;
      let heavyCount = 0;
      let sumRegularKcal = 0;
      let regularCount = 0;

      for (const targetDate of nonRestDates) {
        const ctx = contextDays[targetDate];
        const dayResult = computeAutoBoostForDay(ctx, {
          trainingDaysPerWeek: weekAutoSummary.trainingDaysPerWeek,
          isDeloadWeek: weekAutoSummary.isDeloadWeek,
          cyclePhase: weeklyTrainingContext?.cyclePhase,
        });
        const dayKcal = roundTo10(baseAvgCalories * (1 + dayResult.boostPct));
        dayKcalMap.set(targetDate, dayKcal);
        dayBoostMap.set(targetDate, dayResult.boostPct);
        sumTrainingKcal += dayKcal;

        if (ctx.effectiveDayType === 'heavy') {
          sumHeavyKcal += dayKcal;
          heavyCount += 1;
        } else {
          sumRegularKcal += dayKcal;
          regularCount += 1;
        }
      }

      // Conserve the 7-day weekly calorie budget against the ACTUAL count of non-rest days in
      // contextDays (rather than anchored preferredTrainingDaysPerWeek on unscheduled weeks).
      const totalWeekDays = Math.max(7, Object.keys(contextDays).length);
      const restDays = Math.max(0, totalWeekDays - nonRestDates.length);
      const restKcal =
        restDays <= 0
          ? baseAvgCalories
          : Math.max(
              MIN_REST_DAY_CALORIES,
              roundTo10((baseAvgCalories * totalWeekDays - sumTrainingKcal) / restDays),
            );

      const nonRestCount = nonRestDates.length;
      const avgAllTrainingKcal = roundTo10(sumTrainingKcal / nonRestCount);
      const trainingPreviewKcal =
        regularCount > 0 ? roundTo10(sumRegularKcal / regularCount) : avgAllTrainingKcal;
      const heavyPreviewKcal =
        heavyCount > 0 ? roundTo10(sumHeavyKcal / heavyCount) : avgAllTrainingKcal;

      calorieTargets = {
        rest: restKcal,
        training: trainingPreviewKcal,
        heavy: heavyPreviewKcal,
      };

      intensityTieredDayKcalByDate = dayKcalMap;
      intensityTieredBoostByDate = dayBoostMap;
      intensityTieredRestKcal = restKcal;
    }
  } else {
    const boostPct = autoBoostActive
      ? weekAutoSummary.weeklyAvgBoostPct
      : profile?.trainingDayCalorieBoostPct ?? null;

    calorieTargets = computeDayTypeCalorieTargets({
      baseAvgCalories,
      cyclingMode,
      trainingDaysPerWeek,
      heavyDaysPerWeek,
      boostPct,
    });
  }

  /* --- applied boost for the current day ---------------------------------- */
  let appliedBoostPct: number;
  if (autoBoostActive && cyclingMode === 'intensity_tiered') {
    appliedBoostPct = intensityTieredBoostByDate?.get(date) ?? 0;
  } else if (autoBoostActive && cyclingMode === 'training_rest') {
    appliedBoostPct = weekAutoSummary.weeklyAvgBoostPct;
  } else if (cyclingMode !== 'flat') {
    appliedBoostPct = clampNumber(
      profile?.trainingDayCalorieBoostPct ?? DEFAULT_TRAINING_BOOST_PCT,
      MIN_TRAINING_BOOST_PCT,
      MAX_TRAINING_BOOST_PCT,
    );
  } else {
    appliedBoostPct = 0;
  }

  const buildPlan = (calories: number, dt: NutritionDayType): MacroDayPlan =>
    buildMacroDayPlan({
      calories,
      protein: proteinTarget,
      bodyweightKg: latestBodyweightKg,
      dayType: dt,
      customFatGrams,
      customCarbGrams,
      baseAvgCaloriesForFloor: baseAvgCalories,
    });

  const dayTypePreview = {
    rest: buildPlan(calorieTargets.rest, toMacroDayType('rest')),
    training: buildPlan(calorieTargets.training, toMacroDayType('training')),
    heavy: buildPlan(calorieTargets.heavy, toMacroDayType('heavy')),
  };

  const baseAvgTargets = buildPlan(baseAvgCalories, 'rest');

  let dayBaselineTargets: MacroDayPlan;
  if (intensityTieredDayKcalByDate) {
    const todayCtx = contextDays[date];
    const isTodayRest = !todayCtx || todayCtx.effectiveDayType === 'rest';
    const baselineKcal = isTodayRest
      ? intensityTieredRestKcal ?? calorieTargets.rest
      : intensityTieredDayKcalByDate.get(date) ?? calorieTargets.training;
    dayBaselineTargets = buildPlan(baselineKcal, effectiveDayTypeForMacros);
  } else {
    dayBaselineTargets = dayTypePreview[effectiveDayTypeForMacros];
  }

  /* --- expected calories for any date of the week ------------------------- */
  const expectedCaloriesForDate = (targetDate: string): number => {
    if (intensityTieredDayKcalByDate) {
      const dayKcal = intensityTieredDayKcalByDate.get(targetDate);
      if (dayKcal != null) return dayKcal;
      return intensityTieredRestKcal ?? calorieTargets.rest;
    }

    const ctx = weeklyTrainingContext?.days?.[targetDate];
    const rawType = normalizeDayType(ctx?.effectiveDayType ?? ctx?.autoDayType);
    const mapped = toMacroDayType(rawType);
    return dayTypePreview[mapped].calories;
  };

  const rolloverWeightForDate = (targetDate: string): number => {
    const ctx = weeklyTrainingContext?.days?.[targetDate];
    const rawType = normalizeDayType(ctx?.effectiveDayType ?? ctx?.autoDayType);
    const mapped = toMacroDayType(rawType);

    if (mapped === 'heavy') return HEAVY_DAY_ROLLOVER_WEIGHT;
    if (mapped === 'training') return TRAINING_DAY_ROLLOVER_WEIGHT;
    return REST_DAY_ROLLOVER_WEIGHT;
  };

  /* --- prior days: deviation + budget accounting -------------------------- */
  const ignoredPartialDates: string[] = [];
  let validPriorLoggedDays = 0;
  let consumedBeforeTodayCalories = 0;
  let priorCumulativeDeviationKcal = 0;

  for (const priorDate of weekDates) {
    if (priorDate >= date) break;

    const entry = entryByDate.get(priorDate);
    if (!entry) continue; // No log at all → simply no data.

    const expectedCalories = expectedCaloriesForDate(priorDate);

    if (isSuspectedPartialNutritionLog(entry, expectedCalories)) {
      ignoredPartialDates.push(priorDate);
      continue;
    }

    const actualCalories = resolveEntryCalories(entry);
    validPriorLoggedDays += 1;
    consumedBeforeTodayCalories += actualCalories;
    priorCumulativeDeviationKcal += actualCalories - expectedCalories;
  }

  const todayActualCalories = isFiniteNumber(input?.todayActualCalories)
    ? Math.max(0, input.todayActualCalories)
    : resolveEntryCalories(todayEntry);

  const weeklyBudgetCalories = Math.max(0, Math.round(baseAvgCalories * 7));
  const weeklyConsumedCalories = Math.max(
    0,
    Math.round(consumedBeforeTodayCalories + todayActualCalories),
  );
  const weeklyRemainingCalories = Math.max(
    0,
    Math.round(weeklyBudgetCalories - weeklyConsumedCalories),
  );

  /* --- rollover ------------------------------------------------------------ */
  const guardrails: RolloverGuardrailCode[] = [];

  if (ignoredPartialDates.length > 0) {
    guardrails.push('partial_logs_ignored');
  }

  let rolloverDeltaKcal = 0;

  if (rolloverMode === 'gentle_weekly') {
    // Protein is never scaled with the calorie rollover.
    guardrails.push('protein_locked');

    if (priorCumulativeDeviationKcal !== 0) {
      const totalWeight = remainingDates.reduce(
        (sum, d) => sum + rolloverWeightForDate(d),
        0,
      );
      const todayWeight = rolloverWeightForDate(date);
      const share =
        totalWeight > 0 ? todayWeight / totalWeight : 1 / remainingWeekDays;

      let delta = -priorCumulativeDeviationKcal * ROLLOVER_DAMPING * share;

      const dailyCap = Math.min(
        baseAvgCalories * ROLLOVER_MAX_DAILY_PCT,
        ROLLOVER_MAX_DAILY_KCAL,
      );

      if (!Number.isFinite(delta)) delta = 0;

      if (dailyCap > 0 && Math.abs(delta) > dailyCap) {
        delta = Math.sign(delta) * dailyCap;
        guardrails.push('daily_cap_clamped');
      }

      if (dayType === 'heavy' && delta < 0) {
        const heavyCap = dailyCap * HEAVY_DAY_ROLLOVER_PROTECTION_RATIO;
        if (Math.abs(delta) > heavyCap) delta = -heavyCap;
        guardrails.push('heavy_day_protected');
      }

      rolloverDeltaKcal = Math.round(delta);
    }
  }

  /* --- effective targets --------------------------------------------------- */
  const baselineCalories = dayBaselineTargets.calories;
  const effectiveCaloriesFloor = Math.min(baselineCalories, MIN_REST_DAY_CALORIES);
  const effectiveCalories = Math.max(
    effectiveCaloriesFloor,
    Math.round(baselineCalories + rolloverDeltaKcal),
  );

  const effectiveTargets =
    rolloverDeltaKcal === 0
      ? dayBaselineTargets
      : buildPlan(effectiveCalories, effectiveDayTypeForMacros);

  /* --- macro / floor guardrails ------------------------------------------- */
  if (effectiveTargets.fatFloor > 0 && effectiveTargets.fat <= effectiveTargets.fatFloor) {
    guardrails.push('fat_floor_protected');
  }
  if (
    effectiveTargets.carbFloor > 0 &&
    effectiveTargets.carbs >= effectiveTargets.carbFloor
  ) {
    const hasCustomFatOrCarb =
      isPositiveFinite(customFatGrams) || isPositiveFinite(customCarbGrams);
    let fatCompressedForCarbFloor = false;
    if (!hasCustomFatOrCarb) {
      const planCaloriesInput = rolloverDeltaKcal === 0 ? baselineCalories : effectiveCalories;
      const recommendedFat =
        latestBodyweightKg !== null
          ? Math.round(latestBodyweightKg * FAT_PER_KG_BY_DAY_TYPE[effectiveDayTypeForMacros])
          : Math.round((planCaloriesInput * FAT_RATIO_BY_DAY_TYPE[effectiveDayTypeForMacros]) / 9);
      const unconstrainedFat = Math.max(effectiveTargets.fatFloor, recommendedFat);
      fatCompressedForCarbFloor = effectiveTargets.fat < unconstrainedFat;
    }
    if (fatCompressedForCarbFloor || effectiveTargets.carbs === effectiveTargets.carbFloor) {
      guardrails.push('carb_floor_protected');
    }
  }

  /* --- macro / calorie conflict ------------------------------------------- */
  const macroCaloriesTotal =
    effectiveTargets.protein * 4 + effectiveTargets.carbs * 4 + effectiveTargets.fat * 9;
  const macroConflictDeltaKcal = macroCaloriesTotal - effectiveTargets.calories;
  const hasMacroCalorieConflict =
    effectiveTargets.protein * 4 + effectiveTargets.fatFloor * 9 >
      effectiveTargets.calories ||
    Math.abs(macroConflictDeltaKcal) > MACRO_CONFLICT_THRESHOLD_KCAL;

  /* --- breakdown / weekly budget ------------------------------------------ */
  const breakdown: DynamicNutritionBreakdown = {
    baseAvgCalories,
    dayTypeDeltaKcal: baselineCalories - baseAvgCalories,
    rolloverDeltaKcal,
    effectiveCalories: effectiveTargets.calories,
    priorCumulativeDeviationKcal: Math.round(priorCumulativeDeviationKcal),
    validPriorLoggedDays,
    ignoredPartialDates: [...ignoredPartialDates],
    remainingWeekDays,
    guardrailsTriggered: dedupeGuardrails(guardrails),
    isAutoBoost,
    appliedBoostPct: roundToTwoDecimals(appliedBoostPct),
    weeklyAvgTrainingBoostPct: weekAutoSummary.weeklyAvgBoostPct,
    boostFactors: autoBoostActive ? [...weekAutoSummary.factors] : [],
  };

  const weeklyBudget: WeeklyNutritionBudgetSummary = {
    weekStartDate,
    weekEndDate,
    weeklyBudgetCalories,
    consumedBeforeTodayCalories: Math.round(consumedBeforeTodayCalories),
    todayActualCalories: Math.round(todayActualCalories),
    weeklyConsumedCalories,
    weeklyRemainingCalories,
    validLoggedDaysBeforeToday: validPriorLoggedDays,
    ignoredPartialDates: [...ignoredPartialDates],
  };

  return {
    date,
    goal,
    cyclingMode,
    rolloverMode,
    dayType,
    effectiveDayTypeForMacros,
    autoDayType,
    isManualDayTypeOverride,
    isDeloadWeek,
    deloadMaintenanceAdvisory,
    hasMacroCalorieConflict,
    macroConflictDeltaKcal: Math.round(macroConflictDeltaKcal),
    baseAvgTargets,
    dayBaselineTargets,
    effectiveTargets,
    dayTypePreview,
    breakdown,
    weeklyBudget,
  };
};
