import type { FoodItem } from '@/src/data/foodDatabase';
import type {
  NutritionFoodLogItem,
  NutritionGoal,
  NutritionMacros,
  Profile,
} from '@/src/domain/types';

export type { NutritionGoal };

/* -------------------------------------------------------------------------- */
/* 1. Foods & macro math                                                      */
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

const isPositiveFinite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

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

/* -------------------------------------------------------------------------- */
/* 2. Targets & protein / bodyweight conversions                              */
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
/* 3. Starter meal presets                                                    */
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
