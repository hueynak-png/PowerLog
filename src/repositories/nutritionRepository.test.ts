import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

jest.mock('@/src/lib/uuid', () => {
  let counter = 0;
  return {
    __esModule: true,
    default: () => `test-id-${++counter}`,
  };
});

import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';

import { CURRENT_SCHEMA_VERSION, runMigrations } from '@/src/db/migrations';
import { createTables } from '@/src/db/schema';
import type { PowerLogDatabase } from '@/src/db/types';
import type { NutritionEntry, NutritionFoodLogItem } from '@/src/domain/types';
import {
  addNutritionEntry,
  addNutritionTargetHistory,
  deleteNutritionEntry,
  deleteNutritionPreset,
  deleteNutritionTargetHistory,
  getLatestNutritionTargetHistory,
  getNutritionByDate,
  getNutritionByDateRange,
  getNutritionPresets,
  getNutritionTargetHistory,
  getRecentNutrition,
  saveNutritionPreset,
  upsertNutritionByDate,
} from '@/src/repositories/nutritionRepository';
import { getProfile, updateProfile } from '@/src/repositories/profileRepository';

function createSqlJsAdapter(rawDb: SqlJsDatabase): PowerLogDatabase {
  const adapter = {
    execAsync: async (sql: string): Promise<void> => {
      rawDb.exec(sql);
    },
    runAsync: async (sql: string, params: unknown[] = []) => {
      if (params.length > 0) {
        rawDb.run(sql, params as never);
      } else {
        rawDb.run(sql);
      }

      const result = rawDb.exec(
        'SELECT last_insert_rowid() AS lastInsertRowId, changes() AS changes',
      );
      const values = result[0]?.values[0] ?? [0, 0];

      return {
        lastInsertRowId: Number(values[0] ?? 0),
        changes: Number(values[1] ?? 0),
      };
    },
    getFirstAsync: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T | null> => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params as never);
        }
        if (!stmt.step()) {
          return null;
        }
        return stmt.getAsObject() as unknown as T;
      } finally {
        stmt.free();
      }
    },
    getAllAsync: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params as never);
        }

        const rows: T[] = [];
        while (stmt.step()) {
          rows.push(stmt.getAsObject() as unknown as T);
        }
        return rows;
      } finally {
        stmt.free();
      }
    },
    closeAsync: async (): Promise<void> => {
      rawDb.close();
    },
  };

  return adapter as unknown as PowerLogDatabase;
}

async function createFreshDatabase(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const db = createSqlJsAdapter(rawDb);

  await createTables(db);

  return db;
}

async function createV15Database(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const db = createSqlJsAdapter(rawDb);

  await db.execAsync(`
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profile (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'Athlete',
  preferred_unit TEXT NOT NULL DEFAULT 'kg',
  default_session_duration INTEGER NOT NULL DEFAULT 90,
  preferred_training_days_per_week INTEGER NOT NULL DEFAULT 4,
  last_settings_saved_at TEXT
);

CREATE TABLE IF NOT EXISTS nutrition_entries (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  status_tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  ai_tags TEXT
);
`);

  await db.runAsync('INSERT INTO schema_version (version) VALUES (?)', [15]);

  await db.runAsync(
    'INSERT INTO nutrition_entries (id, date, status_tags, notes, ai_tags) VALUES (?, ?, ?, ?, ?)',
    [
      'legacy-nutrition-1',
      '2026-01-05',
      JSON.stringify(['high_protein']),
      'legacy notes',
      JSON.stringify(['ai_legacy']),
    ],
  );

  await db.runAsync(
    `INSERT INTO profile (
      id,
      name,
      preferred_unit,
      default_session_duration,
      preferred_training_days_per_week,
      last_settings_saved_at
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    ['legacy-profile-1', 'Legacy Athlete', 'kg', 90, 4, null],
  );

  return db;
}

async function createV19Database(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const db = createSqlJsAdapter(rawDb);

  await db.execAsync(`
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS profile (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'Athlete',
  preferred_unit TEXT NOT NULL DEFAULT 'kg',
  default_session_duration INTEGER NOT NULL DEFAULT 90,
  preferred_training_days_per_week INTEGER NOT NULL DEFAULT 4,
  last_settings_saved_at TEXT,
  protein_target_grams REAL,
  calorie_target INTEGER
);

CREATE TABLE IF NOT EXISTS nutrition_entries (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  status_tags TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  ai_tags TEXT,
  food_items_json TEXT NOT NULL DEFAULT '[]',
  total_calories INTEGER NOT NULL DEFAULT 0,
  total_protein REAL NOT NULL DEFAULT 0,
  total_carbs REAL NOT NULL DEFAULT 0,
  total_fat REAL NOT NULL DEFAULT 0,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS nutrition_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  food_items_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);

  await db.runAsync('INSERT INTO schema_version (version) VALUES (?)', [19]);

  await db.runAsync(
    `INSERT INTO profile (
      id,
      name,
      preferred_unit,
      default_session_duration,
      preferred_training_days_per_week,
      last_settings_saved_at,
      protein_target_grams,
      calorie_target
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['legacy-v19-profile', 'Legacy V19 Athlete', 'kg', 90, 4, null, null, null],
  );

  await db.runAsync(
    `INSERT INTO nutrition_entries (
      id, date, status_tags, notes, ai_tags, food_items_json,
      total_calories, total_protein, total_carbs, total_fat, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      'legacy-v19-entry',
      '2026-06-01',
      JSON.stringify(['legacy']),
      'v19 entry without unitFat',
      null,
      JSON.stringify([
        {
          id: 'legacy-food-1',
          nameEn: 'Legacy Rice',
          nameZh: '旧米饭',
          serving: '1 bowl',
          quantity: 2,
          unitCalories: 200,
          unitProtein: 4,
          unitCarbs: 45,
          // unitFat intentionally omitted (legacy schema)
          isCustom: false,
        },
      ]),
      400,
      8,
      90,
      0,
      '2026-06-01T08:00:00.000Z',
    ],
  );

  await db.runAsync(
    `INSERT INTO nutrition_presets (
      id, name, food_items_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?)`,
    [
      'legacy-v19-preset',
      'Legacy Preset',
      JSON.stringify([
        {
          id: 'legacy-preset-food-1',
          nameEn: 'Legacy Oats',
          nameZh: '旧燕麦',
          serving: '100g',
          quantity: 1,
          unitCalories: 150,
          unitProtein: 5,
          unitCarbs: 27,
          // unitFat intentionally omitted (legacy schema)
          isCustom: false,
        },
      ]),
      '2026-06-01T08:00:00.000Z',
      '2026-06-01T08:00:00.000Z',
    ],
  );

  return db;
}

const makeCatalogFood = (quantity = 2): NutritionFoodLogItem => ({
  id: 'food-oats',
  foodId: 'catalog-oats-001',
  nameEn: 'Rolled Oats',
  nameZh: '燕麦片',
  serving: '100g',
  quantity,
  unitCalories: 150,
  unitProtein: 5,
  unitCarbs: 27,
  unitFat: 3,
  isCustom: false,
});

const customWrap: NutritionFoodLogItem = {
  id: 'food-custom-wrap',
  nameEn: 'Chicken Wrap',
  nameZh: '鸡肉卷',
  serving: '1 wrap',
  quantity: 1,
  unitCalories: 420,
  unitProtein: 28,
  unitCarbs: 38,
  unitFat: 14,
  isCustom: true,
};

describe('nutritionRepository v15 -> v16 migration', () => {
  it('adds nutrition columns, preserves legacy rows, and allows new food/profile targets', async () => {
    const db = await createV15Database();

    await runMigrations(db);

    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBe(22);

    const legacy = await getNutritionByDate(db, '2026-01-05');
    expect(legacy).not.toBeNull();
    expect(legacy?.id).toBe('legacy-nutrition-1');
    expect(legacy?.date).toBe('2026-01-05');
    expect(legacy?.statusTags).toEqual(['high_protein']);
    expect(legacy?.notes).toBe('legacy notes');
    expect(legacy?.aiTags).toEqual(['ai_legacy']);
    expect(legacy?.foodItems).toEqual([]);
    expect(legacy?.totalCalories).toBe(0);
    expect(legacy?.totalProtein).toBe(0);
    expect(legacy?.totalCarbs).toBe(0);
    expect(legacy?.totalFat).toBe(0);
    expect(legacy?.updatedAt).toBeUndefined();

    const countBeforeUpdate = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries',
    );
    expect(countBeforeUpdate?.count).toBe(1);

    const catalogFood = makeCatalogFood();
    await upsertNutritionByDate(db, {
      date: '2026-01-05',
      statusTags: ['high_protein', 'migrated'],
      notes: 'updated after migration',
      aiTags: ['ai_new'],
      foodItems: [catalogFood],
      updatedAt: '2026-01-05T12:00:00.000Z',
    });

    const updated = await getNutritionByDate(db, '2026-01-05');
    expect(updated?.id).toBe('legacy-nutrition-1');
    expect(updated?.foodItems).toEqual([catalogFood]);
    expect(updated?.totalCalories).toBe(300);
    expect(updated?.totalProtein).toBe(10);
    expect(updated?.totalCarbs).toBe(54);
    expect(updated?.totalFat).toBe(6);
    expect(updated?.updatedAt).toBe('2026-01-05T12:00:00.000Z');

    const countAfterUpdate = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries',
    );
    expect(countAfterUpdate?.count).toBe(1);

    await updateProfile(db, {
      proteinTargetGrams: 170,
      calorieTarget: 2500,
    });

    const profile = await getProfile(db);
    expect(profile?.id).toBe('legacy-profile-1');
    expect(profile?.name).toBe('Legacy Athlete');
    expect(profile?.proteinTargetGrams).toBe(170);
    expect(profile?.calorieTarget).toBe(2500);

    const preset = await saveNutritionPreset(db, {
      name: 'Migration Preset',
      foodItems: [catalogFood],
    });
    expect(preset.name).toBe('Migration Preset');

    const presets = await getNutritionPresets(db);
    expect(presets).toHaveLength(1);
    expect(presets[0].id).toBe(preset.id);
    expect(presets[0].foodItems).toEqual([catalogFood]);
  });
});

describe('nutritionRepository v19 -> v20 migration', () => {
  it('backfills unitFat: 0 on legacy entry and preset food items without dropping old records', async () => {
    const db = await createV19Database();

    await runMigrations(db);

    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBe(22);

    const entry = await getNutritionByDate(db, '2026-06-01');
    expect(entry).not.toBeNull();
    expect(entry?.foodItems).toHaveLength(1);
    expect(entry?.foodItems?.[0]).toMatchObject({
      id: 'legacy-food-1',
      nameEn: 'Legacy Rice',
      nameZh: '旧米饭',
      quantity: 2,
      unitCalories: 200,
      unitProtein: 4,
      unitCarbs: 45,
      unitFat: 0,
    });

    const rawEntry = await db.getFirstAsync<{ food_items_json: string }>(
      'SELECT food_items_json FROM nutrition_entries WHERE id = ?',
      ['legacy-v19-entry'],
    );
    expect(rawEntry).not.toBeNull();
    const rawEntryItems = JSON.parse(rawEntry?.food_items_json ?? '[]') as Array<{
      unitFat?: number;
    }>;
    expect(rawEntryItems[0]?.unitFat).toBe(0);

    const presets = await getNutritionPresets(db);
    expect(presets).toHaveLength(1);
    expect(presets[0].foodItems).toHaveLength(1);
    expect(presets[0].foodItems[0]).toMatchObject({
      id: 'legacy-preset-food-1',
      nameEn: 'Legacy Oats',
      nameZh: '旧燕麦',
      quantity: 1,
      unitCalories: 150,
      unitProtein: 5,
      unitCarbs: 27,
      unitFat: 0,
    });

    const rawPreset = await db.getFirstAsync<{ food_items_json: string }>(
      'SELECT food_items_json FROM nutrition_presets WHERE id = ?',
      ['legacy-v19-preset'],
    );
    expect(rawPreset).not.toBeNull();
    const rawPresetItems = JSON.parse(rawPreset?.food_items_json ?? '[]') as Array<{
      unitFat?: number;
    }>;
    expect(rawPresetItems[0]?.unitFat).toBe(0);
  });
});

describe('nutritionRepository persistence', () => {
  it('persists and reads back full nutrition entry with catalog and custom foods', async () => {
    const db = await createFreshDatabase();
    const date = '2026-02-01';
    const updatedAt = '2026-02-01T08:30:00.000Z';
    const foodItems = [makeCatalogFood(), customWrap];

    const saved = await upsertNutritionByDate(db, {
      date,
      statusTags: ['breakfast', 'high_protein'],
      notes: 'Oats and wrap',
      aiTags: ['ai_tag_1', 'ai_tag_2'],
      foodItems,
      updatedAt,
    });

    expect(saved.totalCalories).toBe(720);
    expect(saved.totalProtein).toBe(38);
    expect(saved.totalCarbs).toBe(92);
    expect(saved.totalFat).toBe(20);

    const read = await getNutritionByDate(db, date);

    expect(read).toEqual({
      id: saved.id,
      date,
      statusTags: ['breakfast', 'high_protein'],
      notes: 'Oats and wrap',
      aiTags: ['ai_tag_1', 'ai_tag_2'],
      foodItems: [makeCatalogFood(), customWrap],
      totalCalories: 720,
      totalProtein: 38,
      totalCarbs: 92,
      totalFat: 20,
      updatedAt,
    });
  });

  it('upserts same date without duplicates, clears totals when foodItems are empty, and preserves aiTags when omitted', async () => {
    const db = await createFreshDatabase();
    const date = '2026-02-02';

    const first = await upsertNutritionByDate(db, {
      date,
      statusTags: ['draft'],
      notes: 'initial',
      aiTags: ['keep-me'],
      foodItems: [makeCatalogFood(1)],
      updatedAt: '2026-02-02T08:00:00.000Z',
    });

    const second = await upsertNutritionByDate(db, {
      date,
      statusTags: ['updated'],
      notes: 'updated serving',
      foodItems: [makeCatalogFood(2)],
      updatedAt: '2026-02-02T09:00:00.000Z',
    });

    expect(second.id).toBe(first.id);

    const afterSecond = await getNutritionByDate(db, date);
    expect(afterSecond?.statusTags).toEqual(['updated']);
    expect(afterSecond?.notes).toBe('updated serving');
    expect(afterSecond?.foodItems).toEqual([makeCatalogFood(2)]);
    expect(afterSecond?.totalCalories).toBe(300);
    expect(afterSecond?.totalProtein).toBe(10);
    expect(afterSecond?.totalCarbs).toBe(54);
    expect(afterSecond?.totalFat).toBe(6);
    expect(afterSecond?.aiTags).toEqual(['keep-me']);

    let countRow = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries WHERE date = ?',
      [date],
    );
    expect(countRow?.count).toBe(1);

    const third = await upsertNutritionByDate(db, {
      date,
      statusTags: [],
      foodItems: [],
      updatedAt: '2026-02-02T10:00:00.000Z',
    });
    expect(third.id).toBe(first.id);

    const afterClear = await getNutritionByDate(db, date);
    expect(afterClear?.foodItems).toEqual([]);
    expect(afterClear?.totalCalories).toBe(0);
    expect(afterClear?.totalProtein).toBe(0);
    expect(afterClear?.totalCarbs).toBe(0);
    expect(afterClear?.totalFat).toBe(0);
    expect(afterClear?.aiTags).toEqual(['keep-me']);
    expect(afterClear?.updatedAt).toBe('2026-02-02T10:00:00.000Z');

    countRow = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries WHERE date = ?',
      [date],
    );
    expect(countRow?.count).toBe(1);
  });

  it('returns recent entries by date descending and deletes entries', async () => {
    const db = await createFreshDatabase();
    const dates = ['2026-03-01', '2026-03-02', '2026-03-03'];
    const entries: NutritionEntry[] = [];

    for (const date of dates) {
      entries.push(
        await upsertNutritionByDate(db, {
          date,
          statusTags: [],
          foodItems: [makeCatalogFood(1)],
          updatedAt: `${date}T08:00:00.000Z`,
        }),
      );
    }

    const recent = await getRecentNutrition(db, 10);
    expect(recent.map((entry) => entry.date)).toEqual([
      '2026-03-03',
      '2026-03-02',
      '2026-03-01',
    ]);

    await deleteNutritionEntry(db, entries[1].id);

    const afterDelete = await getRecentNutrition(db, 10);
    expect(afterDelete.map((entry) => entry.date)).toEqual([
      '2026-03-03',
      '2026-03-01',
    ]);
    expect(await getNutritionByDate(db, '2026-03-02')).toBeNull();
  });
});

describe('nutritionRepository v20 fields', () => {
  it('persists and reads back dayTypeOverride, isPartialLog, and resolved targets', async () => {
    const db = await createFreshDatabase();
    const date = '2026-07-01';

    const saved = await upsertNutritionByDate(db, {
      date,
      statusTags: ['training'],
      foodItems: [makeCatalogFood(1)],
      dayTypeOverride: 'training',
      isPartialLog: true,
      resolvedCalorieTarget: 2600,
      resolvedProteinTarget: 180,
      resolvedCarbTarget: 300,
      resolvedFatTarget: 70,
      updatedAt: '2026-07-01T08:00:00.000Z',
    });

    expect(saved.dayTypeOverride).toBe('training');
    expect(saved.isPartialLog).toBe(true);
    expect(saved.resolvedCalorieTarget).toBe(2600);
    expect(saved.resolvedProteinTarget).toBe(180);
    expect(saved.resolvedCarbTarget).toBe(300);
    expect(saved.resolvedFatTarget).toBe(70);

    const read = await getNutritionByDate(db, date);
    expect(read?.dayTypeOverride).toBe('training');
    expect(read?.isPartialLog).toBe(true);
    expect(read?.resolvedCalorieTarget).toBe(2600);
    expect(read?.resolvedProteinTarget).toBe(180);
    expect(read?.resolvedCarbTarget).toBe(300);
    expect(read?.resolvedFatTarget).toBe(70);
  });

  it('preserves v20 fields on normal upsert and clears them only when explicitly undefined', async () => {
    const db = await createFreshDatabase();
    const date = '2026-07-02';

    await upsertNutritionByDate(db, {
      date,
      statusTags: ['initial'],
      foodItems: [makeCatalogFood(1)],
      dayTypeOverride: 'heavy',
      isPartialLog: true,
      resolvedCalorieTarget: 2800,
      resolvedProteinTarget: 190,
      resolvedCarbTarget: 320,
      resolvedFatTarget: 80,
      updatedAt: '2026-07-02T08:00:00.000Z',
    });

    // A normal upsert that does not mention the v20 fields must not clear them.
    await upsertNutritionByDate(db, {
      date,
      statusTags: ['updated'],
      foodItems: [makeCatalogFood(2)],
      updatedAt: '2026-07-02T09:00:00.000Z',
    });

    const afterNormal = await getNutritionByDate(db, date);
    expect(afterNormal?.dayTypeOverride).toBe('heavy');
    expect(afterNormal?.isPartialLog).toBe(true);
    expect(afterNormal?.resolvedCalorieTarget).toBe(2800);
    expect(afterNormal?.resolvedProteinTarget).toBe(190);
    expect(afterNormal?.resolvedCarbTarget).toBe(320);
    expect(afterNormal?.resolvedFatTarget).toBe(80);

    // Explicit `undefined` clears the stored values.
    await upsertNutritionByDate(db, {
      date,
      statusTags: ['cleared'],
      foodItems: [makeCatalogFood(1)],
      dayTypeOverride: undefined,
      isPartialLog: undefined,
      resolvedCalorieTarget: undefined,
      resolvedProteinTarget: undefined,
      resolvedCarbTarget: undefined,
      resolvedFatTarget: undefined,
      updatedAt: '2026-07-02T10:00:00.000Z',
    });

    const afterClear = await getNutritionByDate(db, date);
    expect(afterClear?.dayTypeOverride).toBeUndefined();
    expect(afterClear?.isPartialLog).toBeUndefined();
    expect(afterClear?.resolvedCalorieTarget).toBeUndefined();
    expect(afterClear?.resolvedProteinTarget).toBeUndefined();
    expect(afterClear?.resolvedCarbTarget).toBeUndefined();
    expect(afterClear?.resolvedFatTarget).toBeUndefined();
  });
});

describe('profileRepository nutrition targets', () => {
  it('persists custom protein and calorie targets and clears them back to automatic mode', async () => {
    const db = await createFreshDatabase();

    const updated = await updateProfile(db, {
      proteinTargetGrams: 180,
      calorieTarget: 2400,
    });
    expect(updated.proteinTargetGrams).toBe(180);
    expect(updated.calorieTarget).toBe(2400);

    const persisted = await getProfile(db);
    expect(persisted?.id).toBe(updated.id);
    expect(persisted?.proteinTargetGrams).toBe(180);
    expect(persisted?.calorieTarget).toBe(2400);

    const cleared = await updateProfile(db, {
      proteinTargetGrams: undefined,
      calorieTarget: undefined,
    });
    expect(cleared.proteinTargetGrams).toBeUndefined();
    expect(cleared.calorieTarget).toBeUndefined();

    const afterClear = await getProfile(db);
    expect(afterClear?.id).toBe(updated.id);
    expect(afterClear?.name).toBe(persisted?.name);
    expect(afterClear?.proteinTargetGrams).toBeUndefined();
    expect(afterClear?.calorieTarget).toBeUndefined();

    const raw = await db.getFirstAsync<{
      protein_target_grams: number | null;
      calorie_target: number | null;
    }>(
      'SELECT protein_target_grams, calorie_target FROM profile WHERE id = ? LIMIT 1',
      [updated.id],
    );
    expect(raw?.protein_target_grams).toBeNull();
    expect(raw?.calorie_target).toBeNull();
  });

  it('persists v20 nutrition goal, cycling, rollover, macro targets, and TDEE fields', async () => {
    const db = await createFreshDatabase();

    const updated = await updateProfile(db, {
      nutritionGoal: 'cut',
      nutritionCyclingMode: 'intensity_tiered',
      nutritionRolloverMode: 'off',
      fatTargetGrams: 60,
      carbTargetGrams: 250,
      trainingDayCalorieBoostPct: 0.15,
      targetWeeklyWeightRatePct: -0.5,
      estimatedTdee: 2450,
      tdeeUpdatedAt: '2026-07-03T08:00:00.000Z',
    });

    expect(updated.nutritionGoal).toBe('cut');
    expect(updated.nutritionCyclingMode).toBe('intensity_tiered');
    expect(updated.nutritionRolloverMode).toBe('off');
    expect(updated.fatTargetGrams).toBe(60);
    expect(updated.carbTargetGrams).toBe(250);
    expect(updated.trainingDayCalorieBoostPct).toBe(0.15);
    expect(updated.targetWeeklyWeightRatePct).toBe(-0.5);
    expect(updated.estimatedTdee).toBe(2450);
    expect(updated.tdeeUpdatedAt).toBe('2026-07-03T08:00:00.000Z');

    const persisted = await getProfile(db);
    expect(persisted?.nutritionGoal).toBe('cut');
    expect(persisted?.nutritionCyclingMode).toBe('intensity_tiered');
    expect(persisted?.nutritionRolloverMode).toBe('off');
    expect(persisted?.fatTargetGrams).toBe(60);
    expect(persisted?.carbTargetGrams).toBe(250);
    expect(persisted?.trainingDayCalorieBoostPct).toBe(0.15);
    expect(persisted?.targetWeeklyWeightRatePct).toBe(-0.5);
    expect(persisted?.estimatedTdee).toBe(2450);
    expect(persisted?.tdeeUpdatedAt).toBe('2026-07-03T08:00:00.000Z');
  });
});

describe('nutritionRepository target history', () => {
  it('adds, lists, returns latest, and deletes nutrition target history entries', async () => {
    const db = await createFreshDatabase();

    const first = await addNutritionTargetHistory(db, {
      source: 'manual',
      reason: 'Initial setup',
      previousTargetsJson: JSON.stringify({ calories: 2400, protein: 160 }),
      nextTargetsJson: JSON.stringify({ calories: 2500, protein: 170 }),
      createdAt: '2026-07-04T08:00:00.000Z',
    });

    const second = await addNutritionTargetHistory(db, {
      source: 'auto_tdee',
      reason: 'TDEE update',
      previousTargetsJson: JSON.stringify({ calories: 2500, protein: 170 }),
      nextTargetsJson: JSON.stringify({ calories: 2600, protein: 180 }),
      createdAt: '2026-07-04T09:00:00.000Z',
    });

    const third = await addNutritionTargetHistory(db, {
      source: 'ai_weekly_calibration',
      previousTargetsJson: JSON.stringify({ calories: 2600, protein: 180 }),
      nextTargetsJson: JSON.stringify({ calories: 2550, protein: 175 }),
      createdAt: '2026-07-04T10:00:00.000Z',
    });

    const all = await getNutritionTargetHistory(db, 10);
    expect(all.map((entry) => entry.id)).toEqual([third.id, second.id, first.id]);
    expect(all[0].source).toBe('ai_weekly_calibration');
    expect(all[0].reason).toBeUndefined();
    expect(all[0].previousTargetsJson).toBe(
      JSON.stringify({ calories: 2600, protein: 180 }),
    );
    expect(all[0].nextTargetsJson).toBe(
      JSON.stringify({ calories: 2550, protein: 175 }),
    );
    expect(all[1].source).toBe('auto_tdee');
    expect(all[1].reason).toBe('TDEE update');
    expect(all[2].source).toBe('manual');
    expect(all[2].reason).toBe('Initial setup');

    const latest = await getLatestNutritionTargetHistory(db);
    expect(latest?.id).toBe(third.id);
    expect(latest?.createdAt).toBe('2026-07-04T10:00:00.000Z');

    const limited = await getNutritionTargetHistory(db, 2);
    expect(limited.map((entry) => entry.id)).toEqual([third.id, second.id]);

    expect(await getNutritionTargetHistory(db, 0)).toEqual([]);

    await deleteNutritionTargetHistory(db, second.id);
    const afterDelete = await getNutritionTargetHistory(db, 10);
    expect(afterDelete.map((entry) => entry.id)).toEqual([third.id, first.id]);

    expect((await getLatestNutritionTargetHistory(db))?.id).toBe(third.id);

    await deleteNutritionTargetHistory(db, first.id);
    await deleteNutritionTargetHistory(db, third.id);
    expect(await getNutritionTargetHistory(db, 10)).toEqual([]);
    expect(await getLatestNutritionTargetHistory(db)).toBeNull();
  });
});

describe('nutritionRepository date range queries', () => {
  it('returns entries in date ascending order and keeps only the latest entry per date', async () => {
    const db = await createFreshDatabase();

    await addNutritionEntry(db, {
      date: '2026-04-02',
      statusTags: ['older'],
      foodItems: [makeCatalogFood(1)],
      updatedAt: '2026-04-02T08:00:00.000Z',
    });

    await addNutritionEntry(db, {
      date: '2026-04-02',
      statusTags: ['newer'],
      foodItems: [makeCatalogFood(2)],
      updatedAt: '2026-04-02T09:00:00.000Z',
    });

    await upsertNutritionByDate(db, {
      date: '2026-04-01',
      statusTags: ['first'],
      foodItems: [makeCatalogFood(1)],
      updatedAt: '2026-04-01T08:00:00.000Z',
    });

    await upsertNutritionByDate(db, {
      date: '2026-04-03',
      statusTags: ['third'],
      foodItems: [makeCatalogFood(1)],
      updatedAt: '2026-04-03T08:00:00.000Z',
    });

    await upsertNutritionByDate(db, {
      date: '2026-04-05',
      statusTags: [],
      foodItems: [makeCatalogFood(1)],
      updatedAt: '2026-04-05T08:00:00.000Z',
    });

    const entries = await getNutritionByDateRange(db, '2026-04-01', '2026-04-03');

    expect(entries.map((entry) => entry.date)).toEqual([
      '2026-04-01',
      '2026-04-02',
      '2026-04-03',
    ]);
    expect(entries[1].statusTags).toEqual(['newer']);
    expect(entries[1].foodItems).toEqual([makeCatalogFood(2)]);
    expect(entries[1].totalCalories).toBe(300);

    const countRow = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries WHERE date = ?',
      ['2026-04-02'],
    );
    expect(countRow?.count).toBe(2);
  });
});

describe('nutritionRepository presets', () => {
  it('saves presets, lists them by updated_at descending with full foodItems, rejects empty names, and deletes them', async () => {
    const db = await createFreshDatabase();
    jest.useFakeTimers();

    try {
      jest.setSystemTime(new Date('2026-04-01T08:00:00.000Z'));
      const first = await saveNutritionPreset(db, {
        name: '  Breakfast  ',
        foodItems: [makeCatalogFood(1)],
      });

      expect(first.id).toBeTruthy();
      expect(first.name).toBe('Breakfast');
      expect(first.foodItems).toEqual([makeCatalogFood(1)]);
      expect(first.createdAt).toBe('2026-04-01T08:00:00.000Z');
      expect(first.updatedAt).toBe('2026-04-01T08:00:00.000Z');

      jest.setSystemTime(new Date('2026-04-01T09:00:00.000Z'));
      const second = await saveNutritionPreset(db, {
        name: 'Lunch',
        foodItems: [makeCatalogFood(2), customWrap],
      });

      expect(second.foodItems).toEqual([makeCatalogFood(2), customWrap]);

      const presets = await getNutritionPresets(db);
      expect(presets.map((preset) => preset.name)).toEqual(['Lunch', 'Breakfast']);
      expect(presets[0].id).toBe(second.id);
      expect(presets[0].foodItems).toEqual([makeCatalogFood(2), customWrap]);
      expect(presets[1].id).toBe(first.id);
      expect(presets[1].foodItems).toEqual([makeCatalogFood(1)]);

      await expect(
        saveNutritionPreset(db, { name: '   ', foodItems: [] }),
      ).rejects.toThrow('Preset name is required');

      await deleteNutritionPreset(db, second.id);
      const afterFirstDelete = await getNutritionPresets(db);
      expect(afterFirstDelete.map((preset) => preset.name)).toEqual(['Breakfast']);

      await deleteNutritionPreset(db, first.id);
      expect(await getNutritionPresets(db)).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('nutritionRepository P1-7 regressions', () => {
  it('keeps exactly one row per date when upsertNutritionByDate is called 3 times concurrently and persists the last write', async () => {
    const db = await createFreshDatabase();
    const date = '2026-05-01';

    const results = await Promise.all([
      upsertNutritionByDate(db, {
        date,
        statusTags: ['first'],
        notes: 'first concurrent write',
        foodItems: [makeCatalogFood(1)],
        updatedAt: '2026-05-01T08:00:00.000Z',
      }),
      upsertNutritionByDate(db, {
        date,
        statusTags: ['second'],
        notes: 'second concurrent write',
        foodItems: [makeCatalogFood(2)],
        updatedAt: '2026-05-01T09:00:00.000Z',
      }),
      upsertNutritionByDate(db, {
        date,
        statusTags: ['third'],
        notes: 'third concurrent write',
        foodItems: [customWrap],
        updatedAt: '2026-05-01T10:00:00.000Z',
      }),
    ]);

    expect(results).toHaveLength(3);

    const rows = await db.getAllAsync<{ id: string }>(
      'SELECT id FROM nutrition_entries WHERE date = ?',
      [date],
    );
    expect(rows).toHaveLength(1);

    const countRow = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries WHERE date = ?',
      [date],
    );
    expect(countRow?.count).toBe(1);

    // Every serialized writer converged on the same single row.
    expect(results.every((entry) => entry.id === rows[0].id)).toBe(true);

    const finalEntry = await getNutritionByDate(db, date);
    expect(finalEntry?.id).toBe(results[2].id);
    expect(finalEntry?.id).toBe(rows[0].id);
    expect(finalEntry?.date).toBe(date);
    expect(finalEntry?.statusTags).toEqual(['third']);
    expect(finalEntry?.notes).toBe('third concurrent write');
    expect(finalEntry?.foodItems).toEqual([customWrap]);
    expect(finalEntry?.totalCalories).toBe(420);
    expect(finalEntry?.totalProtein).toBe(28);
    expect(finalEntry?.totalCarbs).toBe(38);
    expect(finalEntry?.totalFat).toBe(14);
    expect(finalEntry?.updatedAt).toBe('2026-05-01T10:00:00.000Z');
  });

  it('returns a single latest entry per date from getRecentNutrition when legacy duplicate rows exist, and cleans them up on the next upsert', async () => {
    const db = await createFreshDatabase();
    const date = '2026-05-02';

    const older = await addNutritionEntry(db, {
      date,
      statusTags: ['older'],
      notes: 'legacy older duplicate',
      foodItems: [makeCatalogFood(1)],
      updatedAt: '2026-05-02T08:00:00.000Z',
    });

    const newer = await addNutritionEntry(db, {
      date,
      statusTags: ['newer'],
      notes: 'legacy newer duplicate',
      foodItems: [makeCatalogFood(2)],
      updatedAt: '2026-05-02T09:00:00.000Z',
    });

    const duplicateCountBefore = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries WHERE date = ?',
      [date],
    );
    expect(duplicateCountBefore?.count).toBe(2);

    const recent = await getRecentNutrition(db, 10);
    expect(recent).toHaveLength(1);
    expect(recent[0].id).toBe(newer.id);
    expect(recent[0].id).not.toBe(older.id);
    expect(recent[0].date).toBe(date);
    expect(recent[0].statusTags).toEqual(['newer']);
    expect(recent[0].notes).toBe('legacy newer duplicate');
    expect(recent[0].totalCalories).toBe(300);

    const cleaned = await upsertNutritionByDate(db, {
      date,
      statusTags: ['cleaned'],
      notes: 'cleanup write',
      foodItems: [makeCatalogFood(1)],
      updatedAt: '2026-05-02T10:00:00.000Z',
    });

    expect(cleaned.id).toBe(newer.id);

    const duplicateCountAfter = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM nutrition_entries WHERE date = ?',
      [date],
    );
    expect(duplicateCountAfter?.count).toBe(1);

    const rows = await db.getAllAsync<{ id: string }>(
      'SELECT id FROM nutrition_entries WHERE date = ?',
      [date],
    );
    expect(rows).toEqual([{ id: newer.id }]);
    expect(rows.some((row) => row.id === older.id)).toBe(false);

    const finalEntry = await getNutritionByDate(db, date);
    expect(finalEntry?.id).toBe(newer.id);
    expect(finalEntry?.statusTags).toEqual(['cleaned']);
    expect(finalEntry?.notes).toBe('cleanup write');
    expect(finalEntry?.foodItems).toEqual([makeCatalogFood(1)]);
    expect(finalEntry?.totalCalories).toBe(150);
    expect(finalEntry?.totalProtein).toBe(5);
    expect(finalEntry?.totalCarbs).toBe(27);
    expect(finalEntry?.totalFat).toBe(3);
    expect(finalEntry?.updatedAt).toBe('2026-05-02T10:00:00.000Z');
  });
});
