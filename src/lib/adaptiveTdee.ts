import type { NutritionEntry, NutritionGoal, Profile } from '@/src/domain/types';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import {
  DEFAULT_WEEKLY_WEIGHT_RATE_PCT,
  calculateFoodTotals,
  isSuspectedPartialNutritionLog,
  resolveFullMacroTargets,
} from '@/src/lib/nutrition';

/* -------------------------------------------------------------------------- */
/* 1. Constants                                                               */
/* -------------------------------------------------------------------------- */

/** Energy content of one kilogram of body mass (kcal). */
export const KCAL_PER_KG_BODYWEIGHT = 7700;

/** Default smoothing factor for the trend-weight EWMA. */
export const DEFAULT_EWMA_ALPHA = 0.15;

/** Minimum number of weight days required for a "high confidence" estimate. */
export const ADAPTIVE_TDEE_MIN_WEIGHT_DAYS_HIGH = 6;

/** Minimum nutrition-day coverage (fraction of window) required for high confidence. */
export const ADAPTIVE_TDEE_MIN_COVERAGE_HIGH = 0.70;

/** Minimum span (days between first and last trend weight) for high confidence. */
export const ADAPTIVE_TDEE_MIN_SPAN_DAYS = 10;

/** Hard cap on the weekly calorie-target step (kcal). */
export const ADAPTIVE_TDEE_MAX_WEEKLY_STEP_KCAL = 150;

/** Relative cap on the weekly calorie-target step (fraction of current target). */
export const ADAPTIVE_TDEE_MAX_WEEKLY_STEP_PCT = 0.07;

/** Changes smaller than this are treated as noise and skipped. */
export const ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL = 50;

const DEFAULT_WINDOW_DAYS = 14;
const MIN_WINDOW_DAYS = 14;
const MAX_WINDOW_DAYS = 28;
const EWMA_WARMUP_DAYS = 14;

const MIN_WEIGHT_DAYS_LOW = 4;
const MIN_COVERAGE_LOW = 0.50;
const MIN_SPAN_DAYS_LOW = 7;

const MIN_ESTIMATED_TDEE = 1200;
const MAX_ESTIMATED_TDEE = 5500;
const CALORIE_STEP_GRANULARITY = 25;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* 2. Types                                                                   */
/* -------------------------------------------------------------------------- */

export interface EwmaWeightPoint {
  date: string;
  rawKg: number;
  trendKg: number;
}

export type AdaptiveTdeeConfidence = 'high' | 'low' | 'insufficient';

export interface AdaptiveTdeeResult {
  windowDays: number;
  anchorDate: string;
  confidence: AdaptiveTdeeConfidence;
  estimatedTdee: number | null;
  currentBaseCalorieTarget: number;
  recommendedCalorieTarget: number | null;
  recommendedDeltaKcal: number; // 0 when insufficient / within tolerance
  shouldAdjust: boolean;
  avgValidDailyCalories: number | null;
  completeNutritionDays: number;
  ignoredPartialNutritionDays: number;
  nutritionCoverageRate: number; // 0..100
  weightDaysCount: number;
  trendSpanDays: number;
  startTrendWeightKg: number | null;
  endTrendWeightKg: number | null;
  weeklyWeightChangeKg: number | null;
  weeklyWeightChangePct: number | null;
  targetWeeklyWeightRatePct: number;
  rateGapPct: number | null;
  ewmaSeries: EwmaWeightPoint[];
  missingWeightDaysForHigh: number;
  missingNutritionDaysForHigh: number;
  reasonCode:
    | 'insufficient_data'
    | 'low_confidence_preview'
    | 'on_track'
    | 'increase_calories'
    | 'decrease_calories';
}

export interface AdaptiveTdeeInput {
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  nutritionEntries: NutritionEntry[];
  profile: Profile | null;
  referenceDateStr: string;
  windowDays?: number;
}

/* -------------------------------------------------------------------------- */
/* 3. Local helpers                                                           */
/* -------------------------------------------------------------------------- */

const clampNumber = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const roundTo = (value: number, decimals: number): number => {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const round2 = (value: number): number => roundTo(value, 2);

/** Format-validation wrapper around `parseLocalDate`. */
const isValidLocalDate = (value: string): boolean => {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    parseLocalDate(value);
    return true;
  } catch {
    return false;
  }
};

/** Local-calendar date arithmetic (never uses UTC). */
const shiftLocalDate = (dateStr: string, days: number): string => {
  const date = parseLocalDate(dateStr);
  date.setDate(date.getDate() + days);
  return formatLocalDate(date);
};

/** Whole-day difference between two valid local YYYY-MM-DD dates. */
const diffInDays = (fromDate: string, toDate: string): number => {
  const from = parseLocalDate(fromDate);
  const to = parseLocalDate(toDate);
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
};

/** Calories for a single nutrition entry (explicit total wins over item sum). */
const resolveEntryCalories = (entry: NutritionEntry): number => {
  const explicitTotal = entry.totalCalories;
  if (
    typeof explicitTotal === 'number' &&
    Number.isFinite(explicitTotal) &&
    explicitTotal > 0
  ) {
    return explicitTotal;
  }

  const computed = calculateFoodTotals(entry.foodItems ?? []).calories;
  return Number.isFinite(computed) && computed > 0 ? computed : 0;
};

/* -------------------------------------------------------------------------- */
/* 4. EWMA trend weight                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Build an interval-aware EWMA trend-weight series.
 *
 * - Invalid dates and non-positive / non-finite weights are ignored.
 * - Multiple entries on the same calendar day are averaged.
 * - The first point uses `trendKg = rawKg`; subsequent points smooth with
 *   `effectiveAlpha = 1 - (1 - alpha) ^ min(gapDays, 7)`.
 */
export const computeEwmaWeightSeries = (
  entries: Array<{ date: string; bodyweight: number }>,
  alpha: number = DEFAULT_EWMA_ALPHA,
): EwmaWeightPoint[] => {
  const safeAlpha =
    typeof alpha === 'number' && Number.isFinite(alpha) && alpha > 0 && alpha < 1
      ? alpha
      : DEFAULT_EWMA_ALPHA;

  const totals = new Map<string, { sum: number; count: number }>();

  for (const entry of entries ?? []) {
    if (!entry || !isValidLocalDate(entry.date)) continue;

    const weight = entry.bodyweight;
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0) continue;

    const bucket = totals.get(entry.date);
    if (bucket) {
      bucket.sum += weight;
      bucket.count += 1;
    } else {
      totals.set(entry.date, { sum: weight, count: 1 });
    }
  }

  const orderedDates = Array.from(totals.keys()).sort((a, b) => {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  });

  const series: EwmaWeightPoint[] = [];
  let prevTrendKg: number | null = null;
  let prevDate: string | null = null;

  for (const date of orderedDates) {
    const bucket = totals.get(date);
    if (!bucket) continue;

    const rawKg = round2(bucket.sum / bucket.count);
    let trendKg: number;

    if (prevTrendKg === null || prevDate === null) {
      trendKg = rawKg;
    } else {
      const rawGap = diffInDays(prevDate, date);
      const gapDays = Math.min(7, Math.max(1, rawGap));
      const effectiveAlpha = 1 - Math.pow(1 - safeAlpha, gapDays);
      trendKg = round2(effectiveAlpha * rawKg + (1 - effectiveAlpha) * prevTrendKg);
    }

    series.push({ date, rawKg, trendKg });
    prevTrendKg = trendKg;
    prevDate = date;
  }

  return series;
};

/* -------------------------------------------------------------------------- */
/* 5. Adaptive TDEE engine                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Weekly adaptive TDEE estimation from EWMA trend weight + logged intake.
 *
 * Energy conservation: `TDEE ≈ avgIntake - weeklySlopeKgPerDay * 7700`.
 * Pure function — no DB / storage access. All inputs are passed in explicitly.
 */
export const computeAdaptiveTdee = (input: AdaptiveTdeeInput): AdaptiveTdeeResult => {
  const { bodyweightEntries, nutritionEntries, profile } = input;
  const goal: NutritionGoal = profile?.nutritionGoal ?? 'maintain';

  /* --- anchor & window ---------------------------------------------------- */
  const anchorDate = isValidLocalDate(input.referenceDateStr)
    ? input.referenceDateStr
    : formatLocalDate(new Date());

  const requestedWindow =
    typeof input.windowDays === 'number' && Number.isFinite(input.windowDays)
      ? Math.round(input.windowDays)
      : DEFAULT_WINDOW_DAYS;
  const windowDays = clampNumber(requestedWindow, MIN_WINDOW_DAYS, MAX_WINDOW_DAYS);

  const windowStartDate = shiftLocalDate(anchorDate, -(windowDays - 1));
  const warmupStartDate = shiftLocalDate(windowStartDate, -EWMA_WARMUP_DAYS);

  /* --- target weekly rate ------------------------------------------------- */
  const profileRate = profile?.targetWeeklyWeightRatePct;
  const targetWeeklyWeightRatePct =
    typeof profileRate === 'number' && Number.isFinite(profileRate)
      ? profileRate
      : DEFAULT_WEEKLY_WEIGHT_RATE_PCT[goal];

  /* --- EWMA trend weight (with warm-up before the window) ----------------- */
  const scopedBodyweightEntries = (bodyweightEntries ?? []).filter(
    (entry) =>
      Boolean(entry) &&
      isValidLocalDate(entry.date) &&
      entry.date >= warmupStartDate &&
      entry.date <= anchorDate,
  );

  const fullEwmaSeries = computeEwmaWeightSeries(scopedBodyweightEntries);
  const ewmaSeries = fullEwmaSeries.filter(
    (point) => point.date >= windowStartDate && point.date <= anchorDate,
  );

  const latestWeightKg =
    ewmaSeries.length > 0
      ? ewmaSeries[ewmaSeries.length - 1].trendKg
      : fullEwmaSeries.length > 0
        ? fullEwmaSeries[fullEwmaSeries.length - 1].trendKg
        : null;

  /* --- base calorie targets ----------------------------------------------- */
  const baseTargets = resolveFullMacroTargets(profile, latestWeightKg, goal);
  const currentBaseCalorieTarget = baseTargets.calorieTarget;

  /* --- weight stats ------------------------------------------------------- */
  const weightDaysCount = ewmaSeries.length;
  const startTrendWeightKg = weightDaysCount > 0 ? ewmaSeries[0].trendKg : null;
  const endTrendWeightKg =
    weightDaysCount > 0 ? ewmaSeries[weightDaysCount - 1].trendKg : null;

  const trendSpanDays =
    weightDaysCount >= 2
      ? Math.max(0, diffInDays(ewmaSeries[0].date, ewmaSeries[weightDaysCount - 1].date))
      : 0;

  /* --- nutrition stats (window, day-deduplicated) -------------------------- */
  const entriesByDate = new Map<string, NutritionEntry[]>();

  for (const entry of nutritionEntries ?? []) {
    if (!entry || !isValidLocalDate(entry.date)) continue;
    if (entry.date < windowStartDate || entry.date > anchorDate) continue;

    const bucket = entriesByDate.get(entry.date);
    if (bucket) bucket.push(entry);
    else entriesByDate.set(entry.date, [entry]);
  }

  let completeNutritionDays = 0;
  let ignoredPartialNutritionDays = 0;
  let validCaloriesSum = 0;

  for (const bucket of entriesByDate.values()) {
    let bestCalories: number | null = null;

    for (const entry of bucket) {
      if (isSuspectedPartialNutritionLog(entry, currentBaseCalorieTarget)) continue;
      const calories = resolveEntryCalories(entry);
      if (bestCalories === null || calories > bestCalories) {
        bestCalories = calories;
      }
    }

    if (bestCalories !== null) {
      completeNutritionDays += 1;
      validCaloriesSum += Math.max(0, bestCalories);
    } else {
      ignoredPartialNutritionDays += 1;
    }
  }

  const avgValidDailyCalories =
    completeNutritionDays > 0
      ? Math.round(validCaloriesSum / completeNutritionDays)
      : null;

  const nutritionCoverageRate =
    windowDays > 0
      ? Math.min(100, Math.round((completeNutritionDays / windowDays) * 100))
      : 0;

  /* --- confidence --------------------------------------------------------- */
  const minNutritionDaysHigh = Math.ceil(windowDays * ADAPTIVE_TDEE_MIN_COVERAGE_HIGH);
  const minNutritionDaysLow = Math.ceil(windowDays * MIN_COVERAGE_LOW);

  let confidence: AdaptiveTdeeConfidence;

  if (
    weightDaysCount >= ADAPTIVE_TDEE_MIN_WEIGHT_DAYS_HIGH &&
    completeNutritionDays >= minNutritionDaysHigh &&
    trendSpanDays >= ADAPTIVE_TDEE_MIN_SPAN_DAYS
  ) {
    confidence = 'high';
  } else if (
    weightDaysCount >= MIN_WEIGHT_DAYS_LOW &&
    completeNutritionDays >= minNutritionDaysLow &&
    trendSpanDays >= MIN_SPAN_DAYS_LOW
  ) {
    confidence = 'low';
  } else {
    confidence = 'insufficient';
  }

  /* --- TDEE estimate + weight-change rate --------------------------------- */
  let estimatedTdee: number | null = null;
  let weeklyWeightChangeKg: number | null = null;
  let weeklyWeightChangePct: number | null = null;
  let rateGapPct: number | null = null;

  if (
    confidence !== 'insufficient' &&
    startTrendWeightKg !== null &&
    endTrendWeightKg !== null &&
    trendSpanDays > 0 &&
    avgValidDailyCalories !== null
  ) {
    const dailySlopeKg = (endTrendWeightKg - startTrendWeightKg) / trendSpanDays;

    const weeklyKg = round2(dailySlopeKg * 7);
    weeklyWeightChangeKg = weeklyKg;

    weeklyWeightChangePct =
      startTrendWeightKg > 0 ? round2((weeklyKg / startTrendWeightKg) * 100) : null;

    const rawTdee = avgValidDailyCalories - dailySlopeKg * KCAL_PER_KG_BODYWEIGHT;
    if (Number.isFinite(rawTdee)) {
      estimatedTdee = clampNumber(
        Math.round(rawTdee / 10) * 10,
        MIN_ESTIMATED_TDEE,
        MAX_ESTIMATED_TDEE,
      );
    }

    if (weeklyWeightChangePct !== null) {
      rateGapPct = round2(weeklyWeightChangePct - targetWeeklyWeightRatePct);
    }
  }

  /* --- calorie-target recommendation (high confidence only) --------------- */
  let shouldAdjust = false;
  let recommendedDeltaKcal = 0;
  let recommendedCalorieTarget: number | null = null;

  if (
    confidence === 'high' &&
    estimatedTdee !== null &&
    endTrendWeightKg !== null &&
    Number.isFinite(endTrendWeightKg) &&
    endTrendWeightKg > 0
  ) {
    const idealDailyDeltaFromTdee =
      ((targetWeeklyWeightRatePct / 100) * endTrendWeightKg * KCAL_PER_KG_BODYWEIGHT) / 7;
    const idealTarget = estimatedTdee + idealDailyDeltaFromTdee;
    const rawStep = idealTarget - currentBaseCalorieTarget;

    const maxStep = Math.min(
      ADAPTIVE_TDEE_MAX_WEEKLY_STEP_KCAL,
      Math.round(currentBaseCalorieTarget * ADAPTIVE_TDEE_MAX_WEEKLY_STEP_PCT),
    );

    let step =
      Math.round(clampNumber(rawStep, -maxStep, maxStep) / CALORIE_STEP_GRANULARITY) *
      CALORIE_STEP_GRANULARITY;

    // Safety floor: never recommend below BMR, body-mass floor or macro floor.
    const proteinCalories = baseTargets.proteinTarget * 4;
    const fatCalories = baseTargets.fatFloorGrams * 9;
    const carbFloorCalories = 100 * 4;

    let safeFloor = Math.max(
      1200,
      Math.round(endTrendWeightKg * 20),
      Math.round(proteinCalories + fatCalories + carbFloorCalories),
    );

    // If the current target is already below the computed floor, the floor
    // must not push the target upward — clamp the floor to the current target.
    if (safeFloor > currentBaseCalorieTarget) safeFloor = currentBaseCalorieTarget;

    if (currentBaseCalorieTarget + step < safeFloor) {
      step =
        Math.ceil((safeFloor - currentBaseCalorieTarget) / CALORIE_STEP_GRANULARITY) *
        CALORIE_STEP_GRANULARITY;
      if (step > 0) step = 0;
    }

    if (step === 0) step = 0; // normalize -0

    if (Math.abs(step) >= ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL) {
      shouldAdjust = true;
      recommendedDeltaKcal = step;
      recommendedCalorieTarget = currentBaseCalorieTarget + step;
    }
  }

  /* --- reason code -------------------------------------------------------- */
  let reasonCode: AdaptiveTdeeResult['reasonCode'];

  if (confidence === 'insufficient') {
    reasonCode = 'insufficient_data';
  } else if (confidence === 'low') {
    reasonCode = 'low_confidence_preview';
  } else if (shouldAdjust && recommendedDeltaKcal > 0) {
    reasonCode = 'increase_calories';
  } else if (shouldAdjust && recommendedDeltaKcal < 0) {
    reasonCode = 'decrease_calories';
  } else {
    reasonCode = 'on_track';
  }

  /* --- transparency helpers ----------------------------------------------- */
  const missingWeightDaysForHigh = Math.max(
    0,
    ADAPTIVE_TDEE_MIN_WEIGHT_DAYS_HIGH - weightDaysCount,
  );
  const missingNutritionDaysForHigh = Math.max(
    0,
    minNutritionDaysHigh - completeNutritionDays,
  );

  return {
    windowDays,
    anchorDate,
    confidence,
    estimatedTdee,
    currentBaseCalorieTarget,
    recommendedCalorieTarget,
    recommendedDeltaKcal,
    shouldAdjust,
    avgValidDailyCalories,
    completeNutritionDays,
    ignoredPartialNutritionDays,
    nutritionCoverageRate,
    weightDaysCount,
    trendSpanDays,
    startTrendWeightKg,
    endTrendWeightKg,
    weeklyWeightChangeKg,
    weeklyWeightChangePct,
    targetWeeklyWeightRatePct,
    rateGapPct,
    ewmaSeries,
    missingWeightDaysForHigh,
    missingNutritionDaysForHigh,
    reasonCode,
  };
};
