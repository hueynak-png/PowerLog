import type {
  NutritionFoodLogItem,
  NutritionMacros,
  NutritionMealType,
  NutritionParseConfidence,
} from '@/src/domain/types';

import { applyFoodItemMacroEdit, calculateFoodTotals } from './targets';

/* -------------------------------------------------------------------------- */
/* AI assistant notes & meal item normalization                               */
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
