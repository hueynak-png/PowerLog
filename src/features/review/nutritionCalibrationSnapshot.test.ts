import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';

import { runMigrations } from '@/src/db/migrations';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  applyPatchToTargetSnapshot,
  buildTargetSnapshot,
  CALIBRATION_TARGET_KEYS,
  parseTargetSnapshotPatch,
} from '@/src/features/review/nutritionCalibrationSnapshot';
import { getProfile, updateProfile } from '@/src/repositories/profileRepository';

function createSqlJsAdapter(rawDb: SqlJsDatabase): PowerLogDatabase {
  const adapter: PowerLogDatabase = {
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
    getFirstAsync: async <T>(sql: string, params: unknown[] = []): Promise<T | null> => {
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
    getAllAsync: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
      const stmt = rawDb.prepare(sql);
      const rows: T[] = [];
      try {
        if (params.length > 0) {
          stmt.bind(params as never);
        }
        while (stmt.step()) {
          rows.push(stmt.getAsObject() as unknown as T);
        }
        return rows;
      } finally {
        stmt.free();
      }
    },
    withBatchAsync: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  };

  return adapter;
}

describe('nutritionCalibrationSnapshot (Phase 0C nullable snapshot & rollback)', () => {
  let SQL: SqlJsStatic;
  const openDbs: SqlJsDatabase[] = [];

  beforeAll(async () => {
    SQL = await initSqlJs();
  });

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  async function createMigratedDb(): Promise<PowerLogDatabase> {
    const rawDb = new SQL.Database();
    openDbs.push(rawDb);
    rawDb.exec('PRAGMA foreign_keys = ON;');
    const db = createSqlJsAdapter(rawDb);
    await runMigrations(db);
    return db;
  }

  it('serializes unset profile target fields as explicit null so JSON.stringify preserves them', () => {
    const snapshot = buildTargetSnapshot({
      proteinTargetGrams: 170,
      calorieTarget: undefined,
      fatTargetGrams: undefined,
      carbTargetGrams: undefined,
      trainingDayCalorieBoostPct: 0,
    });

    expect(snapshot).toEqual({
      proteinTargetGrams: 170,
      calorieTarget: null,
      fatTargetGrams: null,
      carbTargetGrams: null,
      trainingDayCalorieBoostPct: 0,
    });

    const json = JSON.stringify(snapshot);
    expect(JSON.parse(json)).toEqual({
      proteinTargetGrams: 170,
      calorieTarget: null,
      fatTargetGrams: null,
      carbTargetGrams: null,
      trainingDayCalorieBoostPct: 0,
    });

    const nextSnapshot = applyPatchToTargetSnapshot(snapshot, {
      calorieTarget: 2450,
      fatTargetGrams: 72,
    });
    expect(nextSnapshot).toEqual({
      proteinTargetGrams: 170,
      calorieTarget: 2450,
      fatTargetGrams: 72,
      carbTargetGrams: null,
      trainingDayCalorieBoostPct: 0,
    });
  });

  it('parses explicit null and legacy omitted keys into own-property undefined values while handling corrupt JSON safely', () => {
    const patch = parseTargetSnapshotPatch(
      JSON.stringify({
        proteinTargetGrams: 165,
        calorieTarget: null,
        fatTargetGrams: null,
        carbTargetGrams: null,
        trainingDayCalorieBoostPct: 0.1,
      }),
    );

    for (const key of CALIBRATION_TARGET_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(patch, key)).toBe(true);
    }
    expect(patch.proteinTargetGrams).toBe(165);
    expect(patch.calorieTarget).toBeUndefined();
    expect(patch.fatTargetGrams).toBeUndefined();
    expect(patch.carbTargetGrams).toBeUndefined();
    expect(patch.trainingDayCalorieBoostPct).toBe(0.1);

    // Legacy empty object "{}" from before nullable snapshot fix also clears all 5 keys back to undefined
    const legacyPatch = parseTargetSnapshotPatch('{}');
    for (const key of CALIBRATION_TARGET_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(legacyPatch, key)).toBe(true);
      expect(legacyPatch[key]).toBeUndefined();
    }

    // Corrupt / non-object JSON is a safe no-op
    expect(parseTargetSnapshotPatch('not-valid-json')).toEqual({});
    expect(parseTargetSnapshotPatch('[]')).toEqual({});
    expect(parseTargetSnapshotPatch('null')).toEqual({});
  });

  it('clears AI-applied nutrition overrides back to automatic/unset (SQLite NULL) on real updateProfile rollback', async () => {
    const db = await createMigratedDb();

    // Initial profile: protein is custom (165g), while calorie/fat/carb/boost are unset (automatic)
    const initial = await updateProfile(db, {
      proteinTargetGrams: 165,
      calorieTarget: undefined,
      fatTargetGrams: undefined,
      carbTargetGrams: undefined,
      trainingDayCalorieBoostPct: undefined,
    });
    expect(initial.proteinTargetGrams).toBe(165);
    expect(initial.calorieTarget).toBeUndefined();
    expect(initial.fatTargetGrams).toBeUndefined();
    expect(initial.carbTargetGrams).toBeUndefined();
    expect(initial.trainingDayCalorieBoostPct).toBeUndefined();

    // 1. Capture previousTargetsJson before AI calibration
    const previousTargetsJson = JSON.stringify(buildTargetSnapshot(initial));

    // 2. Apply AI calibration setting explicit overrides across all fields
    const afterApply = await updateProfile(db, {
      proteinTargetGrams: 185,
      calorieTarget: 2350,
      fatTargetGrams: 70,
      carbTargetGrams: 255,
      trainingDayCalorieBoostPct: 0.12,
    });
    expect(afterApply.proteinTargetGrams).toBe(185);
    expect(afterApply.calorieTarget).toBe(2350);
    expect(afterApply.fatTargetGrams).toBe(70);
    expect(afterApply.carbTargetGrams).toBe(255);
    expect(afterApply.trainingDayCalorieBoostPct).toBe(0.12);

    // 3. Roll back using parseTargetSnapshotPatch(previousTargetsJson)
    const rollbackPatch = parseTargetSnapshotPatch(previousTargetsJson);
    await updateProfile(db, rollbackPatch);

    const restored = await getProfile(db);
    expect(restored?.proteinTargetGrams).toBe(165);
    expect(restored?.calorieTarget).toBeUndefined();
    expect(restored?.fatTargetGrams).toBeUndefined();
    expect(restored?.carbTargetGrams).toBeUndefined();
    expect(restored?.trainingDayCalorieBoostPct).toBeUndefined();
  });
});
