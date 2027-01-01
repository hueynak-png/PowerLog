import type {
  NutritionDayType,
  NutritionEntry,
  NutritionFoodLogItem,
  NutritionMacros,
} from '@/src/domain/types';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';

import { normalizeStatusTags } from './tags';
import { calculateFoodTotals } from './targets';

/* -------------------------------------------------------------------------- */
/* 1. History insights & frequently logged foods                              */
/* -------------------------------------------------------------------------- */

const safeNumber = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const clampNonNegative = (value: number | null | undefined): number => {
  const safe = safeNumber(value);
  return safe > 0 ? safe : 0;
};

const isPositiveFinite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** True when the entry carries any user-visible nutrition content. */
export const hasNutritionRecordContent = (
  entry: Pick<
    NutritionEntry,
    'statusTags' | 'notes' | 'foodItems' | 'totalCalories' | 'totalProtein'
  >,
): boolean => {
  const foodCount = entry.foodItems?.length ?? 0;
  const calories = entry.totalCalories ?? 0;
  const protein = entry.totalProtein ?? 0;
  const statusCount = entry.statusTags ? entry.statusTags.length : 0;
  const notes = entry.notes?.trim() ?? '';

  return foodCount > 0 || calories > 0 || protein > 0 || statusCount > 0 || notes.length > 0;
};

interface FoodAggregate {
  item: NutritionFoodLogItem;
  count: number;
  lastDate: string;
}

const compareDateDesc = (a: string, b: string): number => {
  if (b > a) return 1;
  if (b < a) return -1;
  return 0;
};

/** Most frequently (then most recently) logged foods across the history. */
export const extractRecentFoods = (
  entries: readonly NutritionEntry[],
  limit = 12,
): NutritionFoodLogItem[] => {
  const aggregates = new Map<string, FoodAggregate>();
  const seenDates = new Set<string>();

  for (const entry of entries) {
    if (seenDates.has(entry.date)) continue;
    seenDates.add(entry.date);

    const items = entry.foodItems ?? [];
    for (const item of items) {
      const key = item.foodId ?? `custom:${item.nameZh.trim().toLowerCase()}`;
      const existing = aggregates.get(key);

      if (existing) {
        existing.count += 1;
        if (entry.date > existing.lastDate) {
          existing.lastDate = entry.date;
          existing.item = item;
        }
      } else {
        aggregates.set(key, { item, count: 1, lastDate: entry.date });
      }
    }
  }

  const sorted = Array.from(aggregates.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return compareDateDesc(a.lastDate, b.lastDate);
  });

  const maxItems = Math.max(0, Math.floor(limit));
  return sorted
    .slice(0, maxItems)
    .map((aggregate) => ({ ...aggregate.item, quantity: 1 }));
};

export interface NutritionInsights {
  streakDays: number;
  loggedDaysLast7: number;
  avgProteinLast7: number | null;
  yesterdayFoods: NutritionFoodLogItem[];
  yesterdayDate: string | null;
}

/** Local-calendar date arithmetic (never uses UTC). */
const shiftLocalDate = (dateStr: string, days: number): string => {
  const date = parseLocalDate(dateStr);
  date.setDate(date.getDate() + days);
  return formatLocalDate(date);
};

export const computeNutritionInsights = (
  entries: readonly NutritionEntry[],
  todayStr: string,
): NutritionInsights => {
  const byDate = new Map<string, NutritionEntry>();

  for (const entry of entries) {
    if (!hasNutritionRecordContent(entry)) continue;
    if (byDate.has(entry.date)) continue;
    byDate.set(entry.date, entry);
  }

  // --- streak -------------------------------------------------------------
  let streakDays = 0;
  let cursor: string | null = null;

  if (byDate.has(todayStr)) {
    cursor = todayStr;
  } else {
    const yesterdayCandidate = shiftLocalDate(todayStr, -1);
    if (byDate.has(yesterdayCandidate)) cursor = yesterdayCandidate;
  }

  while (cursor !== null && byDate.has(cursor)) {
    streakDays += 1;
    cursor = shiftLocalDate(cursor, -1);
  }

  // --- last 7 days --------------------------------------------------------
  const last7Dates: string[] = [];
  let loggedDaysLast7 = 0;

  for (let offset = 0; offset < 7; offset += 1) {
    const dateStr = shiftLocalDate(todayStr, -offset);
    last7Dates.push(dateStr);
    if (byDate.has(dateStr)) loggedDaysLast7 += 1;
  }

  // --- average protein ----------------------------------------------------
  let proteinSum = 0;
  let proteinDays = 0;

  for (const dateStr of last7Dates) {
    const entry = byDate.get(dateStr);
    if (!entry) continue;
    const protein =
      entry.totalProtein ?? calculateFoodTotals(entry.foodItems ?? []).protein;
    if (protein > 0) {
      proteinSum += protein;
      proteinDays += 1;
    }
  }

  const avgProteinLast7 =
    proteinDays > 0 ? Math.round(proteinSum / proteinDays) : null;

  // --- most recent food log before today ----------------------------------
  let yesterdayDate: string | null = null;
  let yesterdayFoods: NutritionFoodLogItem[] = [];

  for (let offset = 1; offset <= 3; offset += 1) {
    const dateStr = shiftLocalDate(todayStr, -offset);
    const entry = byDate.get(dateStr);
    if (!entry) continue;
    const items = entry.foodItems ?? [];
    if (items.length > 0) {
      yesterdayDate = dateStr;
      yesterdayFoods = items.map((item) => ({ ...item }));
      break;
    }
  }

  return {
    streakDays,
    loggedDaysLast7,
    avgProteinLast7,
    yesterdayFoods,
    yesterdayDate,
  };
};

/* -------------------------------------------------------------------------- */
/* 2. Period nutrition summary                                                */
/* -------------------------------------------------------------------------- */

export interface NutritionDailyPoint {
  date: string;
  label: string; // MM-DD
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  hitProteinGoal: boolean;
  isPartialLog?: boolean;
  dayType?: 'rest' | 'training' | 'heavy';
}

export interface NutritionPeriodSummary {
  totalDays: number;
  loggedDays: number;
  macroLoggedDays: number;
  proteinGoalDays: number;
  proteinAdherenceRate: number | null; // 0-100 integer; null when no protein data
  avgProtein: number | null;
  avgCalories: number | null;
  avgCarbs: number | null;
  avgFat: number | null;
  topStatusTags: Array<{ tag: string; count: number }>;
  dailySeries: NutritionDailyPoint[]; // ascending by date, valid macro / calorie days only
  partialLoggedDays?: number; // days explicitly flagged as incomplete logs
}

const MAX_TOP_STATUS_TAGS = 4;

const resolveEntryMacros = (entry: NutritionEntry): NutritionMacros => {
  const computed = calculateFoodTotals(entry.foodItems ?? []);

  const totalCalories = clampNonNegative(entry.totalCalories);
  const totalProtein = clampNonNegative(entry.totalProtein);
  const totalCarbs = clampNonNegative(entry.totalCarbs);
  const totalFat = clampNonNegative(entry.totalFat);

  return {
    calories: totalCalories > 0 ? totalCalories : computed.calories,
    protein: totalProtein > 0 ? totalProtein : computed.protein,
    carbs: totalCarbs > 0 ? totalCarbs : computed.carbs,
    fat: totalFat > 0 ? totalFat : computed.fat,
  };
};

const isNutritionDayType = (value: unknown): value is NutritionDayType =>
  value === 'rest' || value === 'training' || value === 'heavy';

/**
 * Heuristic detector for an under-logged day. A day is "suspected partial"
 * when it is explicitly flagged, has no usable calories, or falls far below
 * the expected calorie budget without a matching "low intake" tag.
 */
export const isSuspectedPartialNutritionLog = (
  entry: NutritionEntry | null | undefined,
  expectedCalories: number,
): boolean => {
  if (!entry) return true;
  if (entry.isPartialLog === true) return true;

  const macros = resolveEntryMacros(entry);
  const actualCalories = clampNonNegative(macros.calories);
  if (actualCalories <= 0) return true;

  const expected = safeNumber(expectedCalories);
  if (expected > 0 && actualCalories < expected * 0.45) {
    const tags = normalizeStatusTags(entry.statusTags ?? []);
    if (!tags.includes('low')) return true;
  }

  return false;
};

const compareDateAsc = (a: string, b: string): number => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

/** Aggregate nutrition entries over a period (weekly review + analytics). */
export const summarizeNutritionPeriod = (
  entries: readonly NutritionEntry[],
  targets: { proteinTarget: number; calorieTarget: number },
  totalDays: number,
): NutritionPeriodSummary => {
  const byDate = new Map<string, NutritionEntry>();

  for (const entry of entries) {
    if (!entry || typeof entry.date !== 'string' || entry.date.length === 0) continue;
    if (byDate.has(entry.date)) continue;
    byDate.set(entry.date, entry);
  }

  const proteinTarget = clampNonNegative(targets.proteinTarget);
  const days = Array.from(byDate.values()).filter((entry) =>
    hasNutritionRecordContent(entry),
  );

  const statusCounts = new Map<string, number>();
  const dailySeries: NutritionDailyPoint[] = [];

  let loggedDays = 0;
  let macroLoggedDays = 0;
  let proteinGoalDays = 0;
  let partialLoggedDays = 0;
  let proteinSum = 0;
  let calorieSum = 0;
  let carbSum = 0;
  let fatSum = 0;

  for (const entry of days) {
    loggedDays += 1;

    if (entry.isPartialLog === true) partialLoggedDays += 1;

    for (const tag of normalizeStatusTags(entry.statusTags ?? [])) {
      statusCounts.set(tag, (statusCounts.get(tag) ?? 0) + 1);
    }

    const macros = resolveEntryMacros(entry);
    const calories = clampNonNegative(macros.calories);
    const protein = clampNonNegative(macros.protein);
    const carbs = clampNonNegative(macros.carbs);
    const fat = clampNonNegative(macros.fat);

    if (calories <= 0 && protein <= 0) continue;

    macroLoggedDays += 1;

    const hitProteinGoal = proteinTarget > 0 && protein >= proteinTarget;
    if (hitProteinGoal) proteinGoalDays += 1;

    proteinSum += protein;
    calorieSum += calories;
    carbSum += carbs;
    fatSum += fat;

    const point: NutritionDailyPoint = {
      date: entry.date,
      label: entry.date.slice(5),
      calories: Math.round(calories),
      protein: Math.round(protein),
      carbs: Math.round(carbs),
      fat: Math.round(fat),
      hitProteinGoal,
    };

    if (entry.isPartialLog === true) point.isPartialLog = true;
    if (isNutritionDayType(entry.dayTypeOverride)) {
      point.dayType = entry.dayTypeOverride;
    }

    dailySeries.push(point);
  }

  dailySeries.sort((a, b) => compareDateAsc(a.date, b.date));

  const averageOver = (sum: number): number | null =>
    macroLoggedDays > 0 ? Math.round(sum / macroLoggedDays) : null;

  const proteinAdherenceRate: number | null =
    macroLoggedDays > 0
      ? Math.max(
          0,
          Math.min(100, Math.round((proteinGoalDays / macroLoggedDays) * 100)),
        )
      : null;

  const topStatusTags = Array.from(statusCounts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, MAX_TOP_STATUS_TAGS);

  const resolvedTotalDays = Number.isFinite(totalDays)
    ? Math.max(0, Math.round(totalDays))
    : 0;

  return {
    totalDays: resolvedTotalDays,
    loggedDays,
    macroLoggedDays,
    proteinGoalDays,
    proteinAdherenceRate,
    avgProtein: averageOver(proteinSum),
    avgCalories: averageOver(calorieSum),
    avgCarbs: averageOver(carbSum),
    avgFat: averageOver(fatSum),
    topStatusTags,
    dailySeries,
    partialLoggedDays,
  };
};

/* -------------------------------------------------------------------------- */
/* 3. Period adherence details & bodyweight trend                             */
/* -------------------------------------------------------------------------- */

export interface NutritionAdherenceDetails {
  loggingCoverageRate: number | null; // 0-100; null when no period days
  overallProteinAdherenceRate: number | null; // 0-100; null when no period days
  fatFloorViolationDays: number;
  isLowCoverageWarning: boolean;
}

/**
 * Coverage / adherence metrics layered on top of a period summary.
 * NOTE: returns a fresh companion object; `summarizeNutritionPeriod` itself is
 * untouched so existing `.toEqual` expectations stay valid.
 */
export const computeNutritionAdherenceDetails = (
  summary: NutritionPeriodSummary,
  fatFloorGrams?: number,
  _entries?: readonly NutritionEntry[],
): NutritionAdherenceDetails => {
  const totalDays = summary.totalDays;

  const loggingCoverageRate: number | null =
    totalDays > 0
      ? Math.min(100, Math.round((summary.macroLoggedDays / totalDays) * 100))
      : null;

  const overallProteinAdherenceRate: number | null =
    totalDays > 0
      ? Math.min(100, Math.round((summary.proteinGoalDays / totalDays) * 100))
      : null;

  const floor =
    typeof fatFloorGrams === 'number' && Number.isFinite(fatFloorGrams) && fatFloorGrams > 0
      ? fatFloorGrams
      : 0;

  let fatFloorViolationDays = 0;
  if (floor > 0) {
    for (const day of summary.dailySeries ?? []) {
      if (day.fat < floor) fatFloorViolationDays += 1;
    }
  }

  const isLowCoverageWarning =
    totalDays >= 4 &&
    summary.macroLoggedDays > 0 &&
    summary.macroLoggedDays / totalDays < 0.5;

  return {
    loggingCoverageRate,
    overallProteinAdherenceRate,
    fatFloorViolationDays,
    isLowCoverageWarning,
  };
};

export type BodyweightTrend = 'losing' | 'gaining' | 'stable' | 'insufficient';

export interface BodyweightTrendResult {
  recent7dAvg: number | null;
  prior7dAvg: number | null;
  recentCount: number;
  priorCount: number;
  weeklyDeltaKg: number | null;
  weeklyDeltaPercent: number | null;
  trend: BodyweightTrend;
}

const roundTo = (value: number, decimals: number): number => {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/**
 * 7-day rolling bodyweight trend: compares the recent 7-day window
 * (anchor - 6d .. anchor) against the prior 7-day window
 * (anchor - 13d .. anchor - 7d).
 */
export const computeBodyweightTrend = (
  entries: readonly { date: string; bodyweight: number }[],
  referenceDateStr?: string,
): BodyweightTrendResult => {
  const byDate = new Map<string, number>();

  for (const entry of entries ?? []) {
    if (!entry || typeof entry.date !== 'string' || entry.date.length === 0) continue;
    if (!isPositiveFinite(entry.bodyweight)) continue;
    if (byDate.has(entry.date)) continue;
    byDate.set(entry.date, entry.bodyweight);
  }

  let anchor: string | null = null;
  if (typeof referenceDateStr === 'string' && referenceDateStr.length > 0) {
    anchor = referenceDateStr;
  } else {
    let latest: string | null = null;
    for (const date of byDate.keys()) {
      if (latest === null || date > latest) latest = date;
    }
    anchor = latest;
  }

  if (anchor === null) {
    return {
      recent7dAvg: null,
      prior7dAvg: null,
      recentCount: 0,
      priorCount: 0,
      weeklyDeltaKg: null,
      weeklyDeltaPercent: null,
      trend: 'insufficient',
    };
  }

  const recentStart = shiftLocalDate(anchor, -6);
  const priorStart = shiftLocalDate(anchor, -13);
  const priorEnd = shiftLocalDate(anchor, -7);

  let recentSum = 0;
  let recentCount = 0;
  let priorSum = 0;
  let priorCount = 0;

  for (const [date, weight] of byDate.entries()) {
    if (date >= recentStart && date <= anchor) {
      recentSum += weight;
      recentCount += 1;
    } else if (date >= priorStart && date <= priorEnd) {
      priorSum += weight;
      priorCount += 1;
    }
  }

  const recent7dAvg = recentCount > 0 ? roundTo(recentSum / recentCount, 1) : null;
  const prior7dAvg = priorCount > 0 ? roundTo(priorSum / priorCount, 1) : null;

  let weeklyDeltaKg: number | null = null;
  let weeklyDeltaPercent: number | null = null;

  if (recent7dAvg !== null && prior7dAvg !== null) {
    weeklyDeltaKg = roundTo(recent7dAvg - prior7dAvg, 1);
    if (prior7dAvg > 0) {
      weeklyDeltaPercent = roundTo(
        ((recent7dAvg - prior7dAvg) / prior7dAvg) * 100,
        2,
      );
    }
  }

  let trend: BodyweightTrend = 'insufficient';
  if (recentCount >= 2 && priorCount >= 2 && weeklyDeltaPercent !== null) {
    trend =
      weeklyDeltaPercent <= -0.25
        ? 'losing'
        : weeklyDeltaPercent >= 0.25
          ? 'gaining'
          : 'stable';
  }

  return {
    recent7dAvg,
    prior7dAvg,
    recentCount,
    priorCount,
    weeklyDeltaKg,
    weeklyDeltaPercent,
    trend,
  };
};
