import type {
  NutritionDayType,
  NutritionEntry,
  NutritionFoodLogItem,
  NutritionGoal,
  NutritionMacros,
  NutritionMealType,
  NutritionParseConfidence,
  Profile,
} from '@/src/domain/types';
import type { FoodItem } from '@/src/data/foodDatabase';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';

export type { NutritionGoal };

/* -------------------------------------------------------------------------- */
/* 1. Status tags                                                             */
/* -------------------------------------------------------------------------- */

export type NutritionStatusTagId =
  | 'low'
  | 'normal'
  | 'high'
  | 'high_protein'
  | 'dining_out'
  | 'alcohol'
  | 'irregular';

export interface NutritionStatusTagDef {
  id: NutritionStatusTagId;
  zh: string;
  en: string;
  group: 'intake' | 'context';
}

export const NUTRITION_STATUS_TAG_DEFS: readonly NutritionStatusTagDef[] = [
  { id: 'low', zh: '偏少', en: 'Low Intake', group: 'intake' },
  { id: 'normal', zh: '正常', en: 'On Track', group: 'intake' },
  { id: 'high', zh: '偏多', en: 'Surplus', group: 'intake' },
  { id: 'high_protein', zh: '高蛋白', en: 'High Protein', group: 'context' },
  { id: 'dining_out', zh: '外食多', en: 'Dining Out', group: 'context' },
  { id: 'alcohol', zh: '饮酒', en: 'Alcohol', group: 'context' },
  { id: 'irregular', zh: '不规律', en: 'Irregular', group: 'context' },
];

const STATUS_TAG_LOOKUP: ReadonlyMap<string, NutritionStatusTagId> = (() => {
  const lookup = new Map<string, NutritionStatusTagId>();
  for (const def of NUTRITION_STATUS_TAG_DEFS) {
    lookup.set(def.id.toLowerCase(), def.id);
    lookup.set(def.zh.toLowerCase(), def.id);
    lookup.set(def.en.toLowerCase(), def.id);
  }
  return lookup;
})();

const getStatusTagDef = (tag: string): NutritionStatusTagDef | undefined =>
  NUTRITION_STATUS_TAG_DEFS.find((def) => def.id === tag);

const isIntakeTag = (tag: string): boolean => getStatusTagDef(tag)?.group === 'intake';

/** Resolve a raw tag (id / zh / en, case-insensitive) to its canonical id. */
export const normalizeStatusTag = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  const hit = STATUS_TAG_LOOKUP.get(trimmed.toLowerCase());
  return hit ?? trimmed;
};

/** Normalize + dedupe; keeps only the last tag of the `intake` group. */
export const normalizeStatusTags = (tags: string[]): string[] => {
  const deduped: string[] = [];
  const seen = new Set<string>();

  for (const raw of tags) {
    const normalized = normalizeStatusTag(raw);
    if (normalized.length === 0 || seen.has(normalized)) continue;
    seen.add(normalized);
    deduped.push(normalized);
  }

  let lastIntakeIndex = -1;
  deduped.forEach((tag, index) => {
    if (isIntakeTag(tag)) lastIntakeIndex = index;
  });

  if (lastIntakeIndex === -1) return deduped;

  return deduped.filter((tag, index) => !isIntakeTag(tag) || index === lastIntakeIndex);
};

/** Add / remove a tag while enforcing the single-intake-tag invariant. */
export const toggleStatusTag = (
  currentTags: string[],
  tagId: NutritionStatusTagId,
): string[] => {
  const normalized = normalizeStatusTags(currentTags);

  if (normalized.includes(tagId)) {
    return normalized.filter((tag) => tag !== tagId);
  }

  if (isIntakeTag(tagId)) {
    return [...normalized.filter((tag) => !isIntakeTag(tag)), tagId];
  }

  return [...normalized, tagId];
};

/** Human readable label for a tag; unknown tags are returned untouched. */
export const getStatusTagLabel = (tag: string, isZh: boolean): string => {
  const def = getStatusTagDef(normalizeStatusTag(tag));
  if (!def) return tag;
  return isZh ? def.zh : def.en;
};

/* -------------------------------------------------------------------------- */
/* 2. Foods & macro math                                                      */
/* -------------------------------------------------------------------------- */

const safeNumber = (value: number | null | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const roundNonNegative = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
};

const clampNonNegative = (value: number | null | undefined): number => {
  const safe = safeNumber(value);
  return safe > 0 ? safe : 0;
};

/** Sum all logged foods into rounded, non-negative macro totals. */
export const calculateFoodTotals = (
  items: readonly NutritionFoodLogItem[],
): NutritionMacros => {
  let calories = 0;
  let protein = 0;
  let carbs = 0;
  let fat = 0;

  for (const item of items) {
    const quantity = Math.max(0, safeNumber(item.quantity));
    calories += quantity * safeNumber(item.unitCalories);
    protein += quantity * safeNumber(item.unitProtein);
    carbs += quantity * safeNumber(item.unitCarbs);
    fat += quantity * safeNumber(item.unitFat);
  }

  return {
    calories: roundNonNegative(calories),
    protein: roundNonNegative(protein),
    carbs: roundNonNegative(carbs),
    fat: roundNonNegative(fat),
  };
};

/** Snapshot a food-database entry into an editable log item. */
export const foodItemToLogItem = (food: FoodItem, quantity = 1): NutritionFoodLogItem => ({
  id: food.id,
  foodId: food.id,
  nameEn: food.nameEn,
  nameZh: food.nameZh,
  serving: food.serving,
  unitCalories: food.calories,
  unitProtein: food.protein,
  unitCarbs: food.carbs,
  unitFat: food.fat,
  quantity,
});

export interface CustomFoodLogInput {
  name: string;
  serving?: string;
  calories?: number;
  protein: number;
  carbs: number;
  fat: number;
  quantity?: number;
}

/** Build a custom (user-entered) food log item with sane defaults. */
export const createCustomFoodLogItem = (
  input: CustomFoodLogInput,
): NutritionFoodLogItem => {
  const name = input.name.trim();
  const protein = clampNonNegative(input.protein);
  const carbs = clampNonNegative(input.carbs);
  const fat = clampNonNegative(input.fat);

  const providedCalories = safeNumber(input.calories);
  const calories =
    providedCalories > 0 ? providedCalories : Math.round(protein * 4 + carbs * 4 + fat * 9);

  const providedServing = input.serving?.trim() ?? '';
  const quantity = safeNumber(input.quantity);

  return {
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    nameEn: name,
    nameZh: name,
    serving: providedServing.length > 0 ? providedServing : '1份',
    unitCalories: calories,
    unitProtein: protein,
    unitCarbs: carbs,
    unitFat: fat,
    quantity: quantity > 0 ? quantity : 1,
    isCustom: true,
  };
};

/** Round to 1 decimal and clamp into [min, max]. */
export const clampFoodQuantity = (qty: number, min = 0.5, max = 20): number => {
  const safe = Number.isFinite(qty) ? qty : min;
  const rounded = Math.round(safe * 10) / 10;
  return Math.min(max, Math.max(min, rounded));
};

/* -------------------------------------------------------------------------- */
/* 3. Targets & protein / bodyweight conversions                              */
/* -------------------------------------------------------------------------- */

export const NUTRITION_GOAL_COEFFICIENTS: Record<
  NutritionGoal,
  { kcalPerKg: number; proteinPerKg: number }
> = {
  cut: { kcalPerKg: 25, proteinPerKg: 2.1 },
  recomp: { kcalPerKg: 29, proteinPerKg: 2.0 },
  maintain: { kcalPerKg: 30, proteinPerKg: 2.0 },
  bulk: { kcalPerKg: 35, proteinPerKg: 1.8 },
};

export const MIN_FAT_GRAMS_PER_KG = 0.7;
export const MIN_FAT_CALORIE_RATIO = 0.20;

/* --- fat three-line model constants -------------------------------------- */
export const DEFAULT_FAT_GRAMS_PER_KG_TRAINING = 0.8;
export const DEFAULT_FAT_GRAMS_PER_KG_REST = 1.0;
export const DEFAULT_FAT_GRAMS_PER_KG_HEAVY = 0.75;
export const SOFT_FAT_CALORIE_CAP_TRAINING = 0.30;
export const SOFT_FAT_CALORIE_CAP_REST = 0.38;
export const MIN_CARB_GRAMS_PER_KG_TRAINING = 2.0;
export const MIN_CARB_GRAMS_PER_KG_REST = 1.5;

export const DEFAULT_WEEKLY_WEIGHT_RATE_PCT: Record<NutritionGoal, number> = {
  cut: -0.5,
  recomp: 0,
  maintain: 0,
  bulk: 0.25,
};

export interface ResolvedNutritionTargets {
  proteinTarget: number;
  calorieTarget: number;
  isAutoProtein: boolean;
  isAutoCalories: boolean;
}

export interface FullMacroTargets extends ResolvedNutritionTargets {
  goal: NutritionGoal;
  fatFloorGrams: number;
  carbTargetGrams: number;
  /** Recommended (or user-supplied) daily fat target in grams. */
  fatTargetGrams: number;
  /** Soft cap above which fat intake is flagged as excessive. */
  fatSoftCapGrams: number;
  /** Carb target that exactly fills the remaining calorie budget after the fat target. */
  balancedCarbTargetGrams: number;
  isAutoFat: boolean;
  isAutoCarbs: boolean;
  /** Total calories implied by protein + carbs + fat at the resolved targets. */
  macroCaloriesTotal: number;
  /** True when the macro split cannot reconcile with the calorie target. */
  hasMacroCalorieConflict: boolean;
  /** `macroCaloriesTotal - calorieTarget`. */
  macroConflictDeltaKcal: number;
}

const DEFAULT_PROTEIN_TARGET_GRAMS = 150;
const DEFAULT_CALORIE_TARGET = 2400;
const DEFAULT_NUTRITION_GOAL: NutritionGoal = 'maintain';

const isPositiveFinite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Loose profile shape accepted by the target resolvers. */
export type NutritionProfileInput = Pick<
  Profile,
  'proteinTargetGrams' | 'calorieTarget'
> &
  Partial<Pick<Profile, 'nutritionGoal' | 'fatTargetGrams' | 'carbTargetGrams'>>;

export const resolveNutritionTargets = (
  profile: NutritionProfileInput | null | undefined,
  latestBodyweightKg?: number | null,
  goal?: NutritionGoal,
): ResolvedNutritionTargets => {
  const bodyweight = isPositiveFinite(latestBodyweightKg) ? latestBodyweightKg : null;
  const resolvedGoal: NutritionGoal =
    goal ?? profile?.nutritionGoal ?? DEFAULT_NUTRITION_GOAL;
  const coefficients = NUTRITION_GOAL_COEFFICIENTS[resolvedGoal];

  const customProtein = profile ? profile.proteinTargetGrams : null;
  let proteinTarget: number;
  let isAutoProtein: boolean;

  if (isPositiveFinite(customProtein)) {
    proteinTarget = Math.round(customProtein);
    isAutoProtein = false;
  } else if (bodyweight !== null) {
    proteinTarget = Math.round(bodyweight * coefficients.proteinPerKg);
    isAutoProtein = true;
  } else {
    proteinTarget = DEFAULT_PROTEIN_TARGET_GRAMS;
    isAutoProtein = true;
  }

  const customCalories = profile ? profile.calorieTarget : null;
  let calorieTarget: number;
  let isAutoCalories: boolean;

  if (isPositiveFinite(customCalories)) {
    calorieTarget = Math.round(customCalories);
    isAutoCalories = false;
  } else if (bodyweight !== null) {
    calorieTarget = Math.round((bodyweight * coefficients.kcalPerKg) / 50) * 50;
    isAutoCalories = true;
  } else {
    calorieTarget = DEFAULT_CALORIE_TARGET;
    isAutoCalories = true;
  }

  return { proteinTarget, calorieTarget, isAutoProtein, isAutoCalories };
};

/**
 * Resolve the full macro plan: base protein / calorie targets plus the
 * physiological fat floor, the recommended fat target and the carb target
 * that fills the remaining budget.
 */
export const resolveFullMacroTargets = (
  profile: NutritionProfileInput | null | undefined,
  latestBodyweightKg?: number | null,
  goal?: NutritionGoal,
): FullMacroTargets => {
  const baseTargets = resolveNutritionTargets(profile, latestBodyweightKg, goal);
  const resolvedGoal: NutritionGoal =
    goal ?? profile?.nutritionGoal ?? DEFAULT_NUTRITION_GOAL;

  const bodyweight = isPositiveFinite(latestBodyweightKg) ? latestBodyweightKg : null;

  const ratioFloor = Math.round(
    (baseTargets.calorieTarget * MIN_FAT_CALORIE_RATIO) / 9,
  );
  const bodyweightFloor =
    bodyweight !== null ? Math.round(bodyweight * MIN_FAT_GRAMS_PER_KG) : 0;
  const fatFloorGrams = Math.max(ratioFloor, bodyweightFloor);

  /* --- fat target (custom or auto) --------------------------------------- */
  const customFat = profile ? profile.fatTargetGrams : null;
  let fatTargetGrams: number;
  let isAutoFat: boolean;

  if (isPositiveFinite(customFat)) {
    fatTargetGrams = Math.round(customFat);
    isAutoFat = false;
  } else {
    const autoFat = bodyweight !== null
      ? Math.round(bodyweight * 0.85)
      : Math.round((baseTargets.calorieTarget * 0.25) / 9);
    fatTargetGrams = Math.max(fatFloorGrams, autoFat);
    isAutoFat = true;
  }

  /* --- carb target -------------------------------------------------------- */
  // Default carb budget is derived from the physiological fat FLOOR, so the
  // historical behaviour of `resolveFullMacroTargets` is preserved. When the
  // user supplies a custom fat target we reconcile carbs against it instead.
  const fatForCarbBudget = isAutoFat ? fatFloorGrams : fatTargetGrams;
  const remainingCalories =
    baseTargets.calorieTarget -
    baseTargets.proteinTarget * 4 -
    fatForCarbBudget * 9;
  const autoCarbTargetGrams = Math.max(0, Math.round(remainingCalories / 4));

  const customCarbs = profile ? profile.carbTargetGrams : null;
  let carbTargetGrams: number;
  let isAutoCarbs: boolean;

  if (isPositiveFinite(customCarbs)) {
    carbTargetGrams = Math.round(customCarbs);
    isAutoCarbs = false;
  } else {
    carbTargetGrams = autoCarbTargetGrams;
    isAutoCarbs = true;
  }

  /* --- derived diagnostics ------------------------------------------------ */
  const balancedCarbTargetGrams = Math.max(
    0,
    Math.round(
      (baseTargets.calorieTarget -
        baseTargets.proteinTarget * 4 -
        fatTargetGrams * 9) /
        4,
    ),
  );

  const fatSoftCapGrams = Math.max(
    fatTargetGrams + 10,
    Math.round((baseTargets.calorieTarget * 0.34) / 9),
  );

  const effectiveCarbs = isAutoCarbs ? balancedCarbTargetGrams : carbTargetGrams;
  const macroCaloriesTotal =
    baseTargets.proteinTarget * 4 + effectiveCarbs * 4 + fatTargetGrams * 9;

  const macroConflictDeltaKcal = macroCaloriesTotal - baseTargets.calorieTarget;

  const hasMacroCalorieConflict =
    baseTargets.proteinTarget * 4 + fatFloorGrams * 9 > baseTargets.calorieTarget ||
    Math.abs(macroConflictDeltaKcal) > 60;

  return {
    ...baseTargets,
    goal: resolvedGoal,
    fatFloorGrams,
    carbTargetGrams,
    fatTargetGrams,
    fatSoftCapGrams,
    balancedCarbTargetGrams,
    isAutoFat,
    isAutoCarbs,
    macroCaloriesTotal,
    hasMacroCalorieConflict,
    macroConflictDeltaKcal,
  };
};

/** Protein per kilogram of bodyweight, rounded to 1 decimal. */
export const calculateProteinPerKg = (
  proteinGrams: number,
  bodyweightKg?: number | null,
): number | null => {
  if (!isPositiveFinite(proteinGrams)) return null;
  if (!isPositiveFinite(bodyweightKg)) return null;
  return Math.round((proteinGrams / bodyweightKg) * 10) / 10;
};

/* -------------------------------------------------------------------------- */
/* 4. History insights & frequently logged foods                              */
/* -------------------------------------------------------------------------- */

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
/* 5. AI assistant helpers                                                    */
/* -------------------------------------------------------------------------- */

const formatQuantityLabel = (value: number): string => {
  if (!Number.isFinite(value)) return '1';
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100);
};

/** Compact one-line food summary + the user's free-form notes. */
export const buildNutritionNotesForAI = (
  notes: string,
  foodItems: readonly NutritionFoodLogItem[],
  totals: NutritionMacros,
  isZh: boolean,
): string => {
  const parts: string[] = [];

  if (foodItems.length > 0) {
    const separator = isZh ? '、' : ', ';
    const foodList = foodItems
      .map((item) => {
        const name = isZh
          ? item.nameZh || item.nameEn
          : item.nameEn || item.nameZh;
        return `${name}×${formatQuantityLabel(item.quantity)}`;
      })
      .join(separator);

    parts.push(
      isZh
        ? `已记录食物（总计 ${totals.calories} kcal，蛋白 ${totals.protein}g，碳水 ${totals.carbs}g，脂肪 ${totals.fat}g）：${foodList}`
        : `Logged foods (total ${totals.calories} kcal, protein ${totals.protein}g, carbs ${totals.carbs}g, fat ${totals.fat}g): ${foodList}`,
    );
  }

  const trimmedNotes = notes.trim();
  if (trimmedNotes.length > 0) parts.push(trimmedNotes);

  return parts.join('\n');
};

const MAX_AI_TAGS = 6;

const stripTagDecorations = (value: string): string =>
  value.replace(/^[\s"'`[\]]+/, '').replace(/[\s"'`[\]]+$/, '').trim();

const collectAiTags = (values: readonly unknown[]): string[] => {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const value of values) {
    if (typeof value !== 'string') continue;
    const cleaned = stripTagDecorations(value);
    if (cleaned.length === 0) continue;

    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;

    seen.add(key);
    result.push(cleaned);
    if (result.length >= MAX_AI_TAGS) break;
  }

  return result;
};

const stripCodeFences = (text: string): string => {
  const fenced = /```[a-zA-Z]*\s*([\s\S]*?)```/.exec(text);
  if (fenced && typeof fenced[1] === 'string') return fenced[1].trim();
  return text.trim();
};

const tryParseJsonArray = (text: string): unknown[] | null => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      const values: unknown[] = parsed;
      return values;
    }
    return null;
  } catch {
    return null;
  }
};

/** Best-effort parsing of AI produced tag lists. */
export const parseAiTagsSafely = (raw: unknown): string[] => {
  if (raw === null || raw === undefined) return [];

  if (Array.isArray(raw)) {
    const values: unknown[] = raw;
    return collectAiTags(values);
  }

  if (typeof raw !== 'string') return [];

  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];

  const unfenced = stripCodeFences(trimmed);
  if (unfenced.length === 0) return [];

  const parsedArray = tryParseJsonArray(unfenced);
  if (parsedArray) return collectAiTags(parsedArray);

  const tokens = unfenced.split(/[,，、\n\r]+/);
  return collectAiTags(tokens);
};

/* -------------------------------------------------------------------------- */
/* 6. Serving base unit parsing & gram <-> quantity conversion                */
/* -------------------------------------------------------------------------- */

export interface ServingBaseUnit {
  amount: number;
  unit: 'g' | 'ml';
}

const SERVING_BASE_UNIT_PATTERN = /(\d+(?:\.\d+)?)\s*(ml|g)/i;

/** Extract the gram / millilitre base amount from a serving string. */
export const parseServingBaseUnit = (serving: string): ServingBaseUnit | null => {
  if (typeof serving !== 'string') return null;

  const match = SERVING_BASE_UNIT_PATTERN.exec(serving);
  if (!match) return null;

  const amount = Number.parseFloat(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const unit: 'g' | 'ml' = match[2].toLowerCase() === 'ml' ? 'ml' : 'g';
  return { amount, unit };
};

/** Convert an absolute gram / ml amount into a serving quantity. */
export const quantityFromGramAmount = (grams: number, baseAmount: number): number => {
  if (!isPositiveFinite(grams) || !isPositiveFinite(baseAmount)) return 0.1;

  const raw = grams / baseAmount;
  if (!Number.isFinite(raw)) return 0.1;

  const rounded = Math.round(raw * 10000) / 10000;
  return Math.min(20, Math.max(0.1, rounded));
};

/** Convert a serving quantity back into an absolute gram / ml amount. */
export const gramAmountFromQuantity = (quantity: number, baseAmount: number): number => {
  if (!Number.isFinite(quantity) || !Number.isFinite(baseAmount)) return 1;
  return Math.max(1, Math.round(quantity * baseAmount));
};

/* -------------------------------------------------------------------------- */
/* 7. AI meal item normalization                                              */
/* -------------------------------------------------------------------------- */

const MAX_AI_MEAL_ITEMS = 15;

const VALID_AI_MEAL_TYPES: readonly string[] = [
  'breakfast',
  'lunch',
  'dinner',
  'snack',
  'pre_workout',
  'post_workout',
];

const VALID_AI_CONFIDENCES: readonly string[] = ['high', 'medium', 'low'];

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
};

const readStringField = (record: Record<string, unknown>, key: string): string => {
  const value = record[key];
  return typeof value === 'string' ? value.trim() : '';
};

const readNumberField = (record: Record<string, unknown>, key: string): number => {
  const value = record[key];

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return 0;
    const parsed = Number.parseFloat(trimmed);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  return 0;
};

/** Defensive normalization of the AI `/nutrition-parse` items payload. */
export const parseAiMealItems = (rawItems: unknown): NutritionFoodLogItem[] => {
  if (!Array.isArray(rawItems)) return [];

  const values: unknown[] = rawItems;
  const items: NutritionFoodLogItem[] = [];

  values.forEach((raw, index) => {
    if (items.length >= MAX_AI_MEAL_ITEMS) return;

    const record = asRecord(raw);
    if (!record) return;

    const nameZh = readStringField(record, 'nameZh');
    const nameEn = readStringField(record, 'nameEn');
    if (nameZh.length === 0 && nameEn.length === 0) return;

    const servingRaw = readStringField(record, 'serving');
    const quantityRaw = readNumberField(record, 'quantity');

    const item: NutritionFoodLogItem = {
      id: `ai-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
      nameZh: nameZh.length > 0 ? nameZh : nameEn,
      nameEn: nameEn.length > 0 ? nameEn : nameZh,
      serving: servingRaw.length > 0 ? servingRaw : '1份',
      quantity: quantityRaw > 0 ? quantityRaw : 1,
      unitCalories: Math.max(0, readNumberField(record, 'unitCalories')),
      unitProtein: Math.max(0, readNumberField(record, 'unitProtein')),
      unitCarbs: Math.max(0, readNumberField(record, 'unitCarbs')),
      unitFat: Math.max(0, readNumberField(record, 'unitFat')),
      isCustom: true,
    };

    // Preserve structured AI metadata when the payload provides valid values.
    const mealTypeRaw = readStringField(record, 'mealType').toLowerCase();
    if (VALID_AI_MEAL_TYPES.includes(mealTypeRaw)) {
      item.mealType = mealTypeRaw as NutritionMealType;
    }

    const gramsRaw = readNumberField(record, 'grams');
    if (Number.isFinite(gramsRaw) && gramsRaw > 0) {
      item.grams = gramsRaw;
    }

    const confidenceRaw = readStringField(record, 'confidence').toLowerCase();
    if (VALID_AI_CONFIDENCES.includes(confidenceRaw)) {
      item.confidence = confidenceRaw as NutritionParseConfidence;
    }

    items.push(item);
  });

  return items;
};

export interface FoodItemMacroEditInput {
  totalProtein: number;
  totalCarbs: number;
  totalFat: number;
  /** Optional explicit total calories; auto-derived via 4P + 4C + 9F when omitted. */
  totalCalories?: number;
}

/** Update an existing food item's unit macros/calories to match edited total values. */
export const applyFoodItemMacroEdit = (
  item: NutritionFoodLogItem,
  input: FoodItemMacroEditInput,
): NutritionFoodLogItem => {
  const safeQty =
    Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1;
  const round3 = (n: number) => Math.round(n * 1000) / 1000;

  const totalProtein = Math.max(
    0,
    Number.isFinite(input.totalProtein) ? input.totalProtein : 0,
  );
  const totalCarbs = Math.max(
    0,
    Number.isFinite(input.totalCarbs) ? input.totalCarbs : 0,
  );
  const totalFat = Math.max(
    0,
    Number.isFinite(input.totalFat) ? input.totalFat : 0,
  );
  const totalCalories =
    input.totalCalories !== undefined &&
    Number.isFinite(input.totalCalories) &&
    input.totalCalories >= 0
      ? Math.round(input.totalCalories)
      : Math.round(totalProtein * 4 + totalCarbs * 4 + totalFat * 9);

  return {
    ...item,
    unitCalories: round3(totalCalories / safeQty),
    unitProtein: round3(totalProtein / safeQty),
    unitCarbs: round3(totalCarbs / safeQty),
    unitFat: round3(totalFat / safeQty),
    isCustom: true,
  };
};

export interface AiMealAdjustmentUpdate {
  targetId: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  serving?: string;
  quantity?: number;
  reason?: string;
}

export interface AiMealParseApplyResult {
  nextItems: NutritionFoodLogItem[];
  addedIds: string[];
  addedCount: number;
  updatedCount: number;
  removedCount: number;
  deltaCalories: number;
  deltaProtein: number;
  deltaCarbs: number;
  deltaFat: number;
  reasons: string[];
}

const readOptionalNonNegativeNumber = (
  record: Record<string, unknown>,
  key: string,
): number | undefined => {
  if (!(key in record) || record[key] == null || record[key] === '') {
    return undefined;
  }
  const value = record[key];
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseFloat(value.trim())
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed;
};

/** Defensive normalization of the AI `/nutrition-parse` updates payload. */
export const parseAiMealUpdates = (
  rawUpdates: unknown,
): AiMealAdjustmentUpdate[] => {
  if (!Array.isArray(rawUpdates)) return [];

  const updates: AiMealAdjustmentUpdate[] = [];
  for (const raw of rawUpdates) {
    if (updates.length >= MAX_AI_MEAL_ITEMS) break;
    const record = asRecord(raw);
    if (!record) continue;

    const targetId = readStringField(record, 'targetId');
    if (targetId.length === 0) continue;

    const totalCalories = readOptionalNonNegativeNumber(record, 'totalCalories');
    const totalProtein = readOptionalNonNegativeNumber(record, 'totalProtein');
    const totalCarbs = readOptionalNonNegativeNumber(record, 'totalCarbs');
    const totalFat = readOptionalNonNegativeNumber(record, 'totalFat');
    const quantityRaw = readOptionalNonNegativeNumber(record, 'quantity');
    const quantity =
      quantityRaw !== undefined && quantityRaw > 0
        ? Math.min(20, Math.max(0.1, Math.round(quantityRaw * 10000) / 10000))
        : undefined;
    const servingRaw = readStringField(record, 'serving');
    const serving = servingRaw.length > 0 ? servingRaw : undefined;
    const reasonRaw = readStringField(record, 'reason');
    const reason = reasonRaw.length > 0 ? reasonRaw : undefined;

    if (
      totalCalories === undefined &&
      totalProtein === undefined &&
      totalCarbs === undefined &&
      totalFat === undefined &&
      quantity === undefined &&
      serving === undefined
    ) {
      continue;
    }

    updates.push({
      targetId,
      ...(totalCalories !== undefined ? { totalCalories } : {}),
      ...(totalProtein !== undefined ? { totalProtein } : {}),
      ...(totalCarbs !== undefined ? { totalCarbs } : {}),
      ...(totalFat !== undefined ? { totalFat } : {}),
      ...(serving !== undefined ? { serving } : {}),
      ...(quantity !== undefined ? { quantity } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
  }

  return updates;
};

/** Apply AI additions, in-place updates, and removals to existing logged items. */
export const applyAiMealParseResult = (
  currentItems: readonly NutritionFoodLogItem[],
  payload: {
    items?: unknown;
    updates?: unknown;
    removeIds?: unknown;
  },
): AiMealParseApplyResult => {
  const beforeTotals = calculateFoodTotals(currentItems);
  const existingIds = new Set(currentItems.map((item) => item.id));

  const parsedUpdates = parseAiMealUpdates(payload.updates);
  const updateMap = new Map<string, AiMealAdjustmentUpdate>();
  for (const upd of parsedUpdates) {
    if (existingIds.has(upd.targetId) && !updateMap.has(upd.targetId)) {
      updateMap.set(upd.targetId, upd);
    }
  }

  const removeSet = new Set<string>();
  if (Array.isArray(payload.removeIds)) {
    for (const rawId of payload.removeIds) {
      if (typeof rawId !== 'string') continue;
      const trimmed = rawId.trim();
      if (trimmed.length > 0 && existingIds.has(trimmed) && !updateMap.has(trimmed)) {
        removeSet.add(trimmed);
      }
    }
  }

  const reasons: string[] = [];
  let updatedCount = 0;
  let removedCount = 0;
  const transformedExisting: NutritionFoodLogItem[] = [];

  for (const item of currentItems) {
    if (removeSet.has(item.id)) {
      removedCount += 1;
      continue;
    }

    const upd = updateMap.get(item.id);
    if (!upd) {
      transformedExisting.push(item);
      continue;
    }

    updatedCount += 1;
    if (upd.reason) reasons.push(upd.reason);

    const nextServing = upd.serving ?? item.serving;
    const nextQty = upd.quantity ?? item.quantity;
    const hasMacroOverride =
      upd.totalCalories !== undefined ||
      upd.totalProtein !== undefined ||
      upd.totalCarbs !== undefined ||
      upd.totalFat !== undefined;

    if (!hasMacroOverride) {
      transformedExisting.push({
        ...item,
        serving: nextServing,
        quantity: nextQty,
      });
      continue;
    }

    const oldCalories = item.unitCalories * item.quantity;
    const oldProtein = item.unitProtein * item.quantity;
    const oldCarbs = item.unitCarbs * item.quantity;
    const oldFat = item.unitFat * item.quantity;

    const nextProtein = upd.totalProtein ?? oldProtein;
    const nextCarbs = upd.totalCarbs ?? oldCarbs;
    const nextFat = upd.totalFat ?? oldFat;
    const nextCalories =
      upd.totalCalories !== undefined
        ? Math.round(upd.totalCalories)
        : Math.max(
            0,
            Math.round(
              oldCalories +
                (nextProtein - oldProtein) * 4 +
                (nextCarbs - oldCarbs) * 4 +
                (nextFat - oldFat) * 9,
            ),
          );

    transformedExisting.push(
      applyFoodItemMacroEdit(
        {
          ...item,
          serving: nextServing,
          quantity: nextQty,
        },
        {
          totalProtein: nextProtein,
          totalCarbs: nextCarbs,
          totalFat: nextFat,
          totalCalories: nextCalories,
        },
      ),
    );
  }

  const addedItems = parseAiMealItems(payload.items);
  const nextItems = [...transformedExisting, ...addedItems];
  const afterTotals = calculateFoodTotals(nextItems);

  return {
    nextItems,
    addedIds: addedItems.map((item) => item.id),
    addedCount: addedItems.length,
    updatedCount,
    removedCount,
    deltaCalories: afterTotals.calories - beforeTotals.calories,
    deltaProtein: Math.round((afterTotals.protein - beforeTotals.protein) * 10) / 10,
    deltaCarbs: Math.round((afterTotals.carbs - beforeTotals.carbs) * 10) / 10,
    deltaFat: Math.round((afterTotals.fat - beforeTotals.fat) * 10) / 10,
    reasons,
  };
};

/* -------------------------------------------------------------------------- */
/* 8. Starter meal presets                                                    */
/* -------------------------------------------------------------------------- */

export interface StarterMealPreset {
  id: string;
  nameZh: string;
  nameEn: string;
  foodItems: NutritionFoodLogItem[];
}

export const STARTER_MEAL_PRESETS: readonly StarterMealPreset[] = [
  {
    id: 'starter-post-workout',
    nameZh: '练后高蛋白加餐',
    nameEn: 'Post-Workout Shake',
    foodItems: [
      { id: 'whey', foodId: 'whey', nameEn: 'Whey protein (1 scoop)', nameZh: '乳清蛋白粉', serving: '1勺/30g', quantity: 1, unitCalories: 120, unitProtein: 25, unitCarbs: 3, unitFat: 1.5 },
      { id: 'banana', foodId: 'banana', nameEn: 'Banana', nameZh: '香蕉', serving: '1根', quantity: 1, unitCalories: 105, unitProtein: 1.3, unitCarbs: 27, unitFat: 0.4 },
      { id: 'creatine', foodId: 'creatine', nameEn: 'Creatine (5g)', nameZh: '肌酸', serving: '5g', quantity: 1, unitCalories: 0, unitProtein: 0, unitCarbs: 0, unitFat: 0 },
    ],
  },
  {
    id: 'starter-lean-lunch',
    nameZh: '经典高蛋白正餐',
    nameEn: 'High-Protein Classic Meal',
    foodItems: [
      { id: 'chicken-breast', foodId: 'chicken-breast', nameEn: 'Chicken breast', nameZh: '鸡胸肉', serving: '100g', quantity: 2, unitCalories: 165, unitProtein: 31, unitCarbs: 0, unitFat: 3.6 },
      { id: 'rice-white', foodId: 'rice-white', nameEn: 'White rice (cooked)', nameZh: '白米饭', serving: '150g/1碗', quantity: 1, unitCalories: 195, unitProtein: 4, unitCarbs: 43, unitFat: 0.4 },
      { id: 'broccoli', foodId: 'broccoli', nameEn: 'Broccoli', nameZh: '西兰花', serving: '100g', quantity: 1.5, unitCalories: 34, unitProtein: 2.8, unitCarbs: 7, unitFat: 0.4 },
    ],
  },
];

/* -------------------------------------------------------------------------- */
/* 9. Period nutrition summary                                                */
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
/* 10. Period adherence details & bodyweight trend                            */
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
