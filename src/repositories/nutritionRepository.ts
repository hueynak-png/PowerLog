import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';

import type {
  NutritionDayType,
  NutritionEntry,
  NutritionFoodLogItem,
  NutritionMealType,
  NutritionParseConfidence,
  NutritionPreset,
  NutritionTargetHistoryEntry,
  NutritionTargetHistorySource,
} from '@/src/domain/types';
import { calculateFoodTotals } from '@/src/lib/nutrition';
import generateId from '@/src/lib/uuid';

interface NutritionEntryRow {
  id: string;
  date: string;
  status_tags: string | null;
  notes: string | null;
  ai_tags: string | null;
  food_items_json?: string | null;
  total_calories?: number | null;
  total_protein?: number | null;
  total_carbs?: number | null;
  total_fat?: number | null;
  updated_at?: string | null;
  day_type_override?: string | null;
  is_partial_log?: number | null;
  resolved_calorie_target?: number | null;
  resolved_protein_target?: number | null;
  resolved_carb_target?: number | null;
  resolved_fat_target?: number | null;
}

interface BatchCapableDatabase {
  withBatchAsync?: (task: () => Promise<unknown>) => Promise<unknown>;
}

const NUTRITION_DAY_TYPES: ReadonlySet<string> = new Set<NutritionDayType>(['rest', 'training', 'heavy']);

const NUTRITION_MEAL_TYPES: ReadonlySet<string> = new Set<NutritionMealType>([
  'breakfast',
  'lunch',
  'dinner',
  'snack',
  'pre_workout',
  'post_workout',
]);

const NUTRITION_PARSE_CONFIDENCE: ReadonlySet<string> = new Set<NutritionParseConfidence>([
  'high',
  'medium',
  'low',
]);

const NUTRITION_TARGET_HISTORY_SOURCES: ReadonlySet<string> = new Set<NutritionTargetHistorySource>([
  'manual',
  'auto_tdee',
  'ai_weekly_calibration',
]);

/**
 * P1-7: per-date serialization queue so concurrent `upsertNutritionByDate`
 * calls for the same date never interleave their read-modify-write cycles.
 */
const upsertQueueByDate = new Map<string, Promise<unknown>>();

export const withDateSerialization = async <T>(date: string, task: () => Promise<T>): Promise<T> => {
  const previous = upsertQueueByDate.get(date) ?? Promise.resolve();

  // Run the task regardless of whether the previous task succeeded or failed.
  const run = previous.then(task, task);

  // The queue only needs to know *when* the previous task settled; it must
  // never reject, otherwise the chain would poison later writers.
  const settled: Promise<unknown> = run.then(
    () => undefined,
    () => undefined,
  );

  upsertQueueByDate.set(date, settled);

  try {
    return await run;
  } finally {
    if (upsertQueueByDate.get(date) === settled) {
      upsertQueueByDate.delete(date);
    }
  }
};

const runInBatch = async <T>(db: SQLiteDatabase, task: () => Promise<T>): Promise<T> => {
  const candidate = db as unknown as BatchCapableDatabase;
  const runner = candidate.withBatchAsync;

  if (typeof runner === 'function') {
    const result = await runner.call(db, task);

    return result as T;
  }

  return task();
};

const parseStringArray = (value: string | null | undefined): string[] => {
  if (!value) {
    return [];
  }

  try {
    const parsed: unknown = JSON.parse(value);

    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const isNonNegativeNumber = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

const toOptional = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

const isDayType = (value: unknown): value is NutritionDayType =>
  typeof value === 'string' && NUTRITION_DAY_TYPES.has(value);

const isMealType = (value: unknown): value is NutritionMealType =>
  typeof value === 'string' && NUTRITION_MEAL_TYPES.has(value);

const isParseConfidence = (value: unknown): value is NutritionParseConfidence =>
  typeof value === 'string' && NUTRITION_PARSE_CONFIDENCE.has(value);

const isTargetHistorySource = (value: unknown): value is NutritionTargetHistorySource =>
  typeof value === 'string' && NUTRITION_TARGET_HISTORY_SOURCES.has(value);

const parseFoodLogItem = (raw: unknown): NutritionFoodLogItem | null => {
  if (!isRecord(raw)) {
    return null;
  }

  const {
    id,
    nameEn,
    nameZh,
    serving,
    quantity,
    unitCalories,
    unitProtein,
    unitCarbs,
    unitFat,
    foodId,
    isCustom,
    mealType,
    grams,
    confidence,
  } = raw;

  if (
    typeof id !== 'string' ||
    typeof nameEn !== 'string' ||
    typeof nameZh !== 'string' ||
    typeof serving !== 'string' ||
    !isFiniteNumber(quantity) ||
    !isFiniteNumber(unitCalories) ||
    !isFiniteNumber(unitProtein) ||
    !isFiniteNumber(unitCarbs)
  ) {
    return null;
  }

  // Schema v20 backward compatibility: legacy records may be missing `unitFat`
  // (or carry a non-finite value). Fall back to 0 instead of dropping the food.
  const safeUnitFat = isFiniteNumber(unitFat) ? unitFat : 0;

  const item: NutritionFoodLogItem = {
    id,
    nameEn,
    nameZh,
    serving,
    quantity,
    unitCalories,
    unitProtein,
    unitCarbs,
    unitFat: safeUnitFat,
  };

  if (typeof foodId === 'string') {
    item.foodId = foodId;
  }

  if (typeof isCustom === 'boolean') {
    item.isCustom = isCustom;
  }

  if (isMealType(mealType)) {
    item.mealType = mealType;
  }

  if (isFiniteNumber(grams) && grams > 0) {
    item.grams = grams;
  }

  if (isParseConfidence(confidence)) {
    item.confidence = confidence;
  }

  return item;
};

export const parseFoodItems = (value: string | null | undefined): NutritionFoodLogItem[] => {
  if (typeof value !== 'string') {
    return [];
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const list: unknown[] = parsed;
  const items: NutritionFoodLogItem[] = [];

  for (const raw of list) {
    const item = parseFoodLogItem(raw);
    if (item) {
      items.push(item);
    }
  }

  return items;
};

const toNutritionEntry = (row: NutritionEntryRow): NutritionEntry => {
  const foodItems = parseFoodItems(row.food_items_json);
  const fallback = calculateFoodTotals(foodItems);

  const entry: NutritionEntry = {
    id: row.id,
    date: row.date,
    statusTags: parseStringArray(row.status_tags),
    notes: toOptional(row.notes),
    aiTags: row.ai_tags == null ? undefined : parseStringArray(row.ai_tags),
    foodItems,
    totalCalories: row.total_calories ?? fallback.calories,
    totalProtein: row.total_protein ?? fallback.protein,
    totalCarbs: row.total_carbs ?? fallback.carbs,
    totalFat: row.total_fat ?? fallback.fat,
    updatedAt: toOptional(row.updated_at),
  };

  if (isDayType(row.day_type_override)) {
    entry.dayTypeOverride = row.day_type_override;
  }

  if (Boolean(row.is_partial_log)) {
    entry.isPartialLog = true;
  }

  if (isFiniteNumber(row.resolved_calorie_target)) {
    entry.resolvedCalorieTarget = row.resolved_calorie_target;
  }

  if (isFiniteNumber(row.resolved_protein_target)) {
    entry.resolvedProteinTarget = row.resolved_protein_target;
  }

  if (isFiniteNumber(row.resolved_carb_target)) {
    entry.resolvedCarbTarget = row.resolved_carb_target;
  }

  if (isFiniteNumber(row.resolved_fat_target)) {
    entry.resolvedFatTarget = row.resolved_fat_target;
  }

  return entry;
};

export const normalizeForPersistence = (entry: Omit<NutritionEntry, 'id'>): Omit<NutritionEntry, 'id'> => {
  const foodItems = entry.foodItems;
  const hasFoodItems = foodItems !== undefined && foodItems.length > 0;
  const computed = calculateFoodTotals(foodItems ?? []);

  const resolveTotal = (explicit: number | undefined, computedValue: number): number =>
    !hasFoodItems && isNonNegativeNumber(explicit) ? explicit : computedValue;

  const normalized: Omit<NutritionEntry, 'id'> = {
    ...entry,
    totalCalories: resolveTotal(entry.totalCalories, computed.calories),
    totalProtein: resolveTotal(entry.totalProtein, computed.protein),
    totalCarbs: resolveTotal(entry.totalCarbs, computed.carbs),
    totalFat: resolveTotal(entry.totalFat, computed.fat),
    updatedAt: entry.updatedAt ?? new Date().toISOString(),
  };

  // Schema v20 fields: drop values that cannot be persisted meaningfully.
  if (normalized.dayTypeOverride !== undefined && !isDayType(normalized.dayTypeOverride)) {
    delete normalized.dayTypeOverride;
  }

  if (normalized.isPartialLog !== undefined && typeof normalized.isPartialLog !== 'boolean') {
    delete normalized.isPartialLog;
  }

  if (
    normalized.resolvedCalorieTarget !== undefined &&
    !isFiniteNumber(normalized.resolvedCalorieTarget)
  ) {
    delete normalized.resolvedCalorieTarget;
  }

  if (
    normalized.resolvedProteinTarget !== undefined &&
    !isFiniteNumber(normalized.resolvedProteinTarget)
  ) {
    delete normalized.resolvedProteinTarget;
  }

  if (normalized.resolvedCarbTarget !== undefined && !isFiniteNumber(normalized.resolvedCarbTarget)) {
    delete normalized.resolvedCarbTarget;
  }

  if (normalized.resolvedFatTarget !== undefined && !isFiniteNumber(normalized.resolvedFatTarget)) {
    delete normalized.resolvedFatTarget;
  }

  return normalized;
};

export const addNutritionEntry = async (
  db: SQLiteDatabase,
  entry: Omit<NutritionEntry, 'id'>,
): Promise<NutritionEntry> => {
  const normalized = normalizeForPersistence(entry);
  const savedEntry: NutritionEntry = {
    ...normalized,
    id: generateId(),
  };

  await db.runAsync(
    'INSERT INTO nutrition_entries (id, date, status_tags, notes, ai_tags, food_items_json, total_calories, total_protein, total_carbs, total_fat, updated_at, day_type_override, is_partial_log, resolved_calorie_target, resolved_protein_target, resolved_carb_target, resolved_fat_target) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      savedEntry.id,
      savedEntry.date,
      JSON.stringify(savedEntry.statusTags ?? []),
      savedEntry.notes ?? null,
      savedEntry.aiTags == null ? null : JSON.stringify(savedEntry.aiTags),
      JSON.stringify(savedEntry.foodItems ?? []),
      savedEntry.totalCalories ?? 0,
      savedEntry.totalProtein ?? 0,
      savedEntry.totalCarbs ?? 0,
      savedEntry.totalFat ?? 0,
      savedEntry.updatedAt ?? null,
      savedEntry.dayTypeOverride ?? null,
      savedEntry.isPartialLog ? 1 : 0,
      savedEntry.resolvedCalorieTarget ?? null,
      savedEntry.resolvedProteinTarget ?? null,
      savedEntry.resolvedCarbTarget ?? null,
      savedEntry.resolvedFatTarget ?? null,
    ],
  );

  return savedEntry;
};

export const getNutritionByDate = async (db: SQLiteDatabase, date: string): Promise<NutritionEntry | null> => {
  const row = await db.getFirstAsync<NutritionEntryRow>(
    "SELECT * FROM nutrition_entries WHERE date = ? ORDER BY COALESCE(updated_at, '') DESC, rowid DESC LIMIT 1",
    [date],
  );

  return row ? toNutritionEntry(row) : null;
};

export const getRecentNutrition = async (db: SQLiteDatabase, limit = 30): Promise<NutritionEntry[]> => {
  const target = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;

  if (target <= 0) {
    return [];
  }

  const pageSize = Math.max(target * 2, 50);
  const seenDates = new Set<string>();
  const entries: NutritionEntry[] = [];
  let offset = 0;

  while (entries.length < target) {
    const rows = await db.getAllAsync<NutritionEntryRow>(
      "SELECT * FROM nutrition_entries ORDER BY date DESC, COALESCE(updated_at, '') DESC, rowid DESC LIMIT ? OFFSET ?",
      [pageSize, offset],
    );

    if (rows.length === 0) {
      break;
    }

    for (const row of rows) {
      if (seenDates.has(row.date)) {
        continue;
      }

      seenDates.add(row.date);
      entries.push(toNutritionEntry(row));

      if (entries.length >= target) {
        break;
      }
    }

    offset += rows.length;

    if (rows.length < pageSize) {
      break;
    }
  }

  return entries;
};

const hasUpdate = (updates: Partial<NutritionEntry>, key: keyof NutritionEntry): boolean =>
  Object.prototype.hasOwnProperty.call(updates, key);

const applyNutritionUpdates = async (
  db: SQLiteDatabase,
  id: string,
  updates: Partial<NutritionEntry>,
  existingEntry?: NutritionEntry,
): Promise<NutritionEntry | null> => {
  let existing = existingEntry;

  if (!existing) {
    const existingRow = await db.getFirstAsync<NutritionEntryRow>(
      'SELECT * FROM nutrition_entries WHERE id = ? LIMIT 1',
      [id],
    );

    if (!existingRow) {
      return null;
    }

    existing = toNutritionEntry(existingRow);
  }

  const next: NutritionEntry = { ...existing, id };

  if (hasUpdate(updates, 'date') && updates.date !== undefined) {
    next.date = updates.date;
  }

  if (hasUpdate(updates, 'statusTags') && updates.statusTags !== undefined) {
    next.statusTags = updates.statusTags;
  }

  if (hasUpdate(updates, 'notes')) {
    if (updates.notes === undefined) {
      delete next.notes;
    } else {
      next.notes = updates.notes;
    }
  }

  if (hasUpdate(updates, 'aiTags')) {
    if (updates.aiTags === undefined) {
      delete next.aiTags;
    } else {
      next.aiTags = updates.aiTags;
    }
  }

  if (hasUpdate(updates, 'foodItems')) {
    if (updates.foodItems === undefined) {
      delete next.foodItems;
    } else {
      next.foodItems = updates.foodItems;
    }
    if (!hasUpdate(updates, 'totalCalories')) delete next.totalCalories;
    if (!hasUpdate(updates, 'totalProtein')) delete next.totalProtein;
    if (!hasUpdate(updates, 'totalCarbs')) delete next.totalCarbs;
    if (!hasUpdate(updates, 'totalFat')) delete next.totalFat;
  }

  if (hasUpdate(updates, 'totalCalories')) {
    if (updates.totalCalories === undefined) {
      delete next.totalCalories;
    } else {
      next.totalCalories = updates.totalCalories;
    }
  }

  if (hasUpdate(updates, 'totalProtein')) {
    if (updates.totalProtein === undefined) {
      delete next.totalProtein;
    } else {
      next.totalProtein = updates.totalProtein;
    }
  }

  if (hasUpdate(updates, 'totalCarbs')) {
    if (updates.totalCarbs === undefined) {
      delete next.totalCarbs;
    } else {
      next.totalCarbs = updates.totalCarbs;
    }
  }

  if (hasUpdate(updates, 'totalFat')) {
    if (updates.totalFat === undefined) {
      delete next.totalFat;
    } else {
      next.totalFat = updates.totalFat;
    }
  }

  if (hasUpdate(updates, 'dayTypeOverride')) {
    if (updates.dayTypeOverride === undefined) {
      delete next.dayTypeOverride;
    } else {
      next.dayTypeOverride = updates.dayTypeOverride;
    }
  }

  if (hasUpdate(updates, 'isPartialLog')) {
    if (updates.isPartialLog === undefined) {
      delete next.isPartialLog;
    } else {
      next.isPartialLog = updates.isPartialLog;
    }
  }

  if (hasUpdate(updates, 'resolvedCalorieTarget')) {
    if (updates.resolvedCalorieTarget === undefined) {
      delete next.resolvedCalorieTarget;
    } else {
      next.resolvedCalorieTarget = updates.resolvedCalorieTarget;
    }
  }

  if (hasUpdate(updates, 'resolvedProteinTarget')) {
    if (updates.resolvedProteinTarget === undefined) {
      delete next.resolvedProteinTarget;
    } else {
      next.resolvedProteinTarget = updates.resolvedProteinTarget;
    }
  }

  if (hasUpdate(updates, 'resolvedCarbTarget')) {
    if (updates.resolvedCarbTarget === undefined) {
      delete next.resolvedCarbTarget;
    } else {
      next.resolvedCarbTarget = updates.resolvedCarbTarget;
    }
  }

  if (hasUpdate(updates, 'resolvedFatTarget')) {
    if (updates.resolvedFatTarget === undefined) {
      delete next.resolvedFatTarget;
    } else {
      next.resolvedFatTarget = updates.resolvedFatTarget;
    }
  }

  const normalized = normalizeForPersistence(next);
  const merged: NutritionEntry = {
    ...normalized,
    id,
    updatedAt:
      hasUpdate(updates, 'updatedAt') && updates.updatedAt !== undefined
        ? updates.updatedAt
        : new Date().toISOString(),
  };

  await db.runAsync(
    'UPDATE nutrition_entries SET date = ?, status_tags = ?, notes = ?, ai_tags = ?, food_items_json = ?, total_calories = ?, total_protein = ?, total_carbs = ?, total_fat = ?, updated_at = ?, day_type_override = ?, is_partial_log = ?, resolved_calorie_target = ?, resolved_protein_target = ?, resolved_carb_target = ?, resolved_fat_target = ? WHERE id = ?',
    [
      merged.date,
      JSON.stringify(merged.statusTags ?? []),
      merged.notes ?? null,
      merged.aiTags == null ? null : JSON.stringify(merged.aiTags),
      JSON.stringify(merged.foodItems ?? []),
      merged.totalCalories ?? 0,
      merged.totalProtein ?? 0,
      merged.totalCarbs ?? 0,
      merged.totalFat ?? 0,
      merged.updatedAt ?? null,
      merged.dayTypeOverride ?? null,
      merged.isPartialLog ? 1 : 0,
      merged.resolvedCalorieTarget ?? null,
      merged.resolvedProteinTarget ?? null,
      merged.resolvedCarbTarget ?? null,
      merged.resolvedFatTarget ?? null,
      id,
    ],
  );

  return merged;
};

export const updateNutritionEntry = async (
  db: SQLiteDatabase,
  id: string,
  updates: Partial<NutritionEntry>,
): Promise<void> => {
  await applyNutritionUpdates(db, id, updates);
};

export const upsertNutritionByDate = async (
  db: SQLiteDatabase,
  entry: Omit<NutritionEntry, 'id'>,
): Promise<NutritionEntry> => {
  return withDateSerialization(entry.date, () =>
    runInBatch(db, async () => {
      const rows = await db.getAllAsync<NutritionEntryRow>(
        "SELECT * FROM nutrition_entries WHERE date = ? ORDER BY COALESCE(updated_at, '') DESC, rowid DESC",
        [entry.date],
      );

      if (rows.length === 0) {
        return addNutritionEntry(db, entry);
      }

      const primary = toNutritionEntry(rows[0]);

      const updates: Partial<NutritionEntry> = {
        date: entry.date,
        statusTags: entry.statusTags,
        notes: entry.notes,
        foodItems: entry.foodItems,
        totalCalories: entry.totalCalories,
        totalProtein: entry.totalProtein,
        totalCarbs: entry.totalCarbs,
        totalFat: entry.totalFat,
      };

      if (entry.aiTags !== undefined) {
        updates.aiTags = entry.aiTags;
      }

      if (entry.updatedAt !== undefined) {
        updates.updatedAt = entry.updatedAt;
      }

      // Schema v20 fields: only touch them when the caller actually supplied
      // the property. This keeps a user's `dayTypeOverride` / `isPartialLog`
      // intact when a quick note or food edit does not mention them, while an
      // explicit `undefined` still clears the stored value to null.
      if (Object.prototype.hasOwnProperty.call(entry, 'dayTypeOverride')) {
        updates.dayTypeOverride = entry.dayTypeOverride;
      }

      if (Object.prototype.hasOwnProperty.call(entry, 'isPartialLog')) {
        updates.isPartialLog = entry.isPartialLog;
      }

      if (Object.prototype.hasOwnProperty.call(entry, 'resolvedCalorieTarget')) {
        updates.resolvedCalorieTarget = entry.resolvedCalorieTarget;
      }

      if (Object.prototype.hasOwnProperty.call(entry, 'resolvedProteinTarget')) {
        updates.resolvedProteinTarget = entry.resolvedProteinTarget;
      }

      if (Object.prototype.hasOwnProperty.call(entry, 'resolvedCarbTarget')) {
        updates.resolvedCarbTarget = entry.resolvedCarbTarget;
      }

      if (Object.prototype.hasOwnProperty.call(entry, 'resolvedFatTarget')) {
        updates.resolvedFatTarget = entry.resolvedFatTarget;
      }

      const updated = await applyNutritionUpdates(db, primary.id, updates, primary);

      if (rows.length > 1) {
        await db.runAsync('DELETE FROM nutrition_entries WHERE date = ? AND id <> ?', [
          entry.date,
          primary.id,
        ]);
      }

      return updated ?? primary;
    }),
  );
};

export const deleteNutritionEntry = async (db: SQLiteDatabase, id: string): Promise<void> => {
  await db.runAsync('DELETE FROM nutrition_entries WHERE id = ?', [id]);
};

export const getNutritionByDateRange = async (
  db: SQLiteDatabase,
  startDate: string,
  endDate: string,
): Promise<NutritionEntry[]> => {
  const rows = await db.getAllAsync<NutritionEntryRow>(
    "SELECT * FROM nutrition_entries WHERE date >= ? AND date <= ? ORDER BY date ASC, COALESCE(updated_at, '') DESC, rowid DESC",
    [startDate, endDate],
  );

  const byDate = new Map<string, NutritionEntry>();

  for (const row of rows) {
    if (byDate.has(row.date)) {
      continue;
    }
    byDate.set(row.date, toNutritionEntry(row));
  }

  return Array.from(byDate.values()).sort((a, b) => {
    if (a.date < b.date) return -1;
    if (a.date > b.date) return 1;
    return 0;
  });
};

interface NutritionTargetHistoryRow {
  id: string;
  source: string;
  reason: string | null;
  previous_targets_json: string;
  next_targets_json: string;
  created_at: string;
}

const toNutritionTargetHistoryEntry = (row: NutritionTargetHistoryRow): NutritionTargetHistoryEntry => {
  const entry: NutritionTargetHistoryEntry = {
    id: row.id,
    source: isTargetHistorySource(row.source) ? row.source : 'manual',
    previousTargetsJson: row.previous_targets_json,
    nextTargetsJson: row.next_targets_json,
    createdAt: row.created_at,
  };

  if (row.reason != null) {
    entry.reason = row.reason;
  }

  return entry;
};

export const addNutritionTargetHistory = async (
  db: SQLiteDatabase,
  entry: Omit<NutritionTargetHistoryEntry, 'id' | 'createdAt'> & { id?: string; createdAt?: string },
): Promise<NutritionTargetHistoryEntry> => {
  const stored: NutritionTargetHistoryEntry = {
    id: entry.id ?? generateId(),
    source: entry.source,
    previousTargetsJson: entry.previousTargetsJson,
    nextTargetsJson: entry.nextTargetsJson,
    createdAt: entry.createdAt ?? new Date().toISOString(),
  };

  if (entry.reason !== undefined) {
    stored.reason = entry.reason;
  }

  await db.runAsync(
    'INSERT INTO nutrition_target_history (id, source, reason, previous_targets_json, next_targets_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [
      stored.id,
      stored.source,
      stored.reason ?? null,
      stored.previousTargetsJson,
      stored.nextTargetsJson,
      stored.createdAt,
    ],
  );

  return stored;
};

export const getNutritionTargetHistory = async (
  db: SQLiteDatabase,
  limit = 20,
): Promise<NutritionTargetHistoryEntry[]> => {
  const target = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;

  if (target <= 0) {
    return [];
  }

  const rows = await db.getAllAsync<NutritionTargetHistoryRow>(
    'SELECT * FROM nutrition_target_history ORDER BY created_at DESC, rowid DESC LIMIT ?',
    [target],
  );

  return rows.map(toNutritionTargetHistoryEntry);
};

export const getLatestNutritionTargetHistory = async (
  db: SQLiteDatabase,
): Promise<NutritionTargetHistoryEntry | null> => {
  const row = await db.getFirstAsync<NutritionTargetHistoryRow>(
    'SELECT * FROM nutrition_target_history ORDER BY created_at DESC, rowid DESC LIMIT 1',
  );

  return row ? toNutritionTargetHistoryEntry(row) : null;
};

export const deleteNutritionTargetHistory = async (db: SQLiteDatabase, id: string): Promise<void> => {
  await db.runAsync('DELETE FROM nutrition_target_history WHERE id = ?', [id]);
};

export interface NutritionPresetRow {
  id: string;
  name: string;
  food_items_json: string | null;
  created_at: string;
  updated_at: string;
}

const toNutritionPreset = (row: NutritionPresetRow): NutritionPreset => ({
  id: row.id,
  name: row.name,
  foodItems: parseFoodItems(row.food_items_json),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const getNutritionPresets = async (db: SQLiteDatabase): Promise<NutritionPreset[]> => {
  const rows = await db.getAllAsync<NutritionPresetRow>(
    'SELECT * FROM nutrition_presets ORDER BY updated_at DESC, created_at DESC',
  );

  return rows.map(toNutritionPreset);
};

export const saveNutritionPreset = async (
  db: SQLiteDatabase,
  input: { name: string; foodItems: NutritionFoodLogItem[] },
): Promise<NutritionPreset> => {
  const name = input.name.trim();
  if (name.length === 0) {
    throw new Error('Preset name is required');
  }

  const timestamp = new Date().toISOString();
  const preset: NutritionPreset = {
    id: generateId(),
    name,
    foodItems: input.foodItems,
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  await db.runAsync(
    'INSERT INTO nutrition_presets (id, name, food_items_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    [preset.id, preset.name, JSON.stringify(preset.foodItems), preset.createdAt, preset.updatedAt],
  );

  return preset;
};

export const deleteNutritionPreset = async (db: SQLiteDatabase, id: string): Promise<void> => {
  await db.runAsync('DELETE FROM nutrition_presets WHERE id = ?', [id]);
};
