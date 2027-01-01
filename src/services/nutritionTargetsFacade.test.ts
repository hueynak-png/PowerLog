import { afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';

import { runMigrations } from '@/src/db/migrations';
import type { PowerLogDatabase } from '@/src/db/types';
import type { NutritionEntry, Profile, WorkoutSession } from '@/src/domain/types';
import { buildWeeklyTrainingNutritionContext } from '@/src/lib/nutritionContext';
import { addBodyweightEntry } from '@/src/repositories/bodyweightRepository';
import { upsertNutritionByDate } from '@/src/repositories/nutritionRepository';
import { updateProfile } from '@/src/repositories/profileRepository';
import {
  getNutritionTargetsForDate,
  resolveBaselineNutritionTargets,
  resolveNutritionTargetsForDate,
} from '@/src/services/nutritionTargetsFacade';

function createSqlJsAdapter(rawDb: SqlJsDatabase): PowerLogDatabase {
  return {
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
}

const makeProfile = (overrides: Partial<Profile> = {}): Profile => ({
  id: 'default',
  name: 'Lifter',
  preferredUnit: 'kg',
  defaultSessionDuration: 60,
  preferredTrainingDaysPerWeek: 4,
  ...overrides,
});

const makeSession = (
  date: string,
  overrides: Partial<WorkoutSession> = {},
): WorkoutSession => ({
  id: `ws-${date}`,
  date,
  startedAt: `${date}T10:00:00`,
  endedAt: `${date}T11:15:00`,
  durationSeconds: 4500,
  totalVolume: 9000,
  completionRate: 100,
  aiSummaryStatus: 'not_requested',
  ...overrides,
});

describe('nutritionTargetsFacade (Phase 2C unified target resolution)', () => {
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

  it('resolveBaselineNutritionTargets applies week auto-boost instead of clamping sentinel 0 to 4%', () => {
    const autoBoostProfile = makeProfile({
      nutritionGoal: 'maintain',
      calorieTarget: 2400,
      proteinTargetGrams: 170,
      nutritionCyclingMode: 'training_rest',
      trainingDayCalorieBoostPct: 0, // sentinel for auto-boost
      preferredTrainingDaysPerWeek: 4,
    });

    const baseline = resolveBaselineNutritionTargets({
      profile: autoBoostProfile,
      latestBodyweightKg: 85,
      trainingDaysPerWeek: 4,
    });

    expect(baseline.isAutoBoost).toBe(true);
    expect(baseline.effectiveBoostPct).toBeGreaterThan(0.04);
    expect(baseline.dayTypeCalories.training).toBeGreaterThan(2400);
    expect(baseline.dayTypeCalories.rest).toBeLessThan(2400);
  });

  it('unifies persisted resolved_*_target snapshot precedence with live dynamic plan fallback', () => {
    const date = '2026-05-04';
    const profile = makeProfile({
      nutritionGoal: 'maintain',
      calorieTarget: 2500,
      proteinTargetGrams: 180,
      nutritionCyclingMode: 'training_rest',
      nutritionRolloverMode: 'off',
      trainingDayCalorieBoostPct: 0.1,
    });

    const entryWithSnapshot: NutritionEntry = {
      id: 'nut-1',
      date,
      statusTags: [],
      totalCalories: 2600,
      resolvedCalorieTarget: 2750,
      resolvedProteinTarget: 190,
      resolvedCarbTarget: 340,
      resolvedFatTarget: 70,
    };

    // Historical / post-workout mode honors persisted snapshot targets
    const persisted = resolveNutritionTargetsForDate({
      date,
      profile,
      latestBodyweightKg: 85,
      entryForDate: entryWithSnapshot,
      preferPersistedSnapshot: true,
    });
    expect(persisted.source).toBe('persisted_entry');
    expect(persisted.calorieTarget).toBe(2750);
    expect(persisted.proteinTarget).toBe(190);
    expect(persisted.carbTargetGrams).toBe(340);
    expect(persisted.fatTargetGrams).toBe(70);

    // Live editor mode ignores stale snapshot so user edits / overrides recompute live
    const live = resolveNutritionTargetsForDate({
      date,
      profile,
      latestBodyweightKg: 85,
      entryForDate: entryWithSnapshot,
      preferPersistedSnapshot: false,
    });
    expect(live.source).toBe('dynamic_plan');
    expect(live.calorieTarget).toBe(live.dynamicPlan.effectiveTargets.calories);
  });

  it('preserves Phase 0C unscheduled-week 7-day calorie conservation and carb_floor_protected semantics', () => {
    const weekDates = [
      '2026-05-04',
      '2026-05-05',
      '2026-05-06',
      '2026-05-07',
      '2026-05-08',
      '2026-05-09',
      '2026-05-10',
    ];
    const unscheduledCtx = buildWeeklyTrainingNutritionContext(
      weekDates[2],
      [
        {
          date: weekDates[0],
          hasExplicitRestDay: false,
          sessionsOnDate: [makeSession(weekDates[0])],
        },
      ],
      4,
    );

    const profile = makeProfile({
      nutritionGoal: 'maintain',
      calorieTarget: 2250,
      proteinTargetGrams: 175,
      nutritionCyclingMode: 'intensity_tiered',
      nutritionRolloverMode: 'off',
      trainingDayCalorieBoostPct: 0,
      preferredTrainingDaysPerWeek: 4,
    });

    const weekResults = weekDates.map((d) =>
      resolveNutritionTargetsForDate({
        date: d,
        profile,
        latestBodyweightKg: 82,
        weeklyTrainingContext: unscheduledCtx,
      }),
    );

    const sumBaselineKcal = weekResults.reduce(
      (sum, r) => sum + r.dynamicPlan.dayBaselineTargets.calories,
      0,
    );
    expect(Math.abs(sumBaselineKcal - 2250 * 7)).toBeLessThanOrEqual(45);

    // Carb floor protection check (90kg lifter, 2000 kcal flat cut -> fat compressed to protect carb floor >= 135g)
    const carbProtected = resolveNutritionTargetsForDate({
      date: weekDates[0],
      profile: makeProfile({
        nutritionGoal: 'cut',
        calorieTarget: 2000,
        proteinTargetGrams: 189,
        nutritionCyclingMode: 'flat',
        nutritionRolloverMode: 'off',
      }),
      latestBodyweightKg: 90,
      weeklyTrainingContext: unscheduledCtx,
    });
    expect(carbProtected.carbs).toBeGreaterThanOrEqual(carbProtected.carbFloor);
    expect(carbProtected.dynamicPlan.breakdown.guardrailsTriggered).toContain(
      'carb_floor_protected',
    );
  });

  it('getNutritionTargetsForDate loads profile, bodyweight, entries, and training context from SQLite', async () => {
    const db = await createMigratedDb();
    await updateProfile(db, {
      nutritionGoal: 'cut',
      calorieTarget: undefined,
      proteinTargetGrams: undefined,
      nutritionCyclingMode: 'training_rest',
      nutritionRolloverMode: 'off',
    });
    await addBodyweightEntry(db, {
      date: '2026-05-04',
      bodyweight: 80,
    });

    // Without persisted entry snapshot -> auto-derives dynamic cut targets for 80kg
    const dynamicFromDb = await getNutritionTargetsForDate(db, '2026-05-05', {
      preferPersistedSnapshot: true,
    });
    expect(dynamicFromDb.source).toBe('dynamic_plan');
    expect(dynamicFromDb.isAutoCalories).toBe(true);
    expect(dynamicFromDb.isAutoProtein).toBe(true);
    expect(dynamicFromDb.proteinTarget).toBe(168); // 80 * 2.1

    // Persist an entry with resolved targets -> preferPersistedSnapshot returns persisted snapshot
    await upsertNutritionByDate(db, {
      date: '2026-05-05',
      statusTags: ['normal'],
      totalCalories: 2050,
      resolvedCalorieTarget: 2120,
      resolvedProteinTarget: 172,
      resolvedCarbTarget: 205,
      resolvedFatTarget: 68,
    });

    const snapshotFromDb = await getNutritionTargetsForDate(db, '2026-05-05', {
      preferPersistedSnapshot: true,
    });
    expect(snapshotFromDb.source).toBe('persisted_entry');
    expect(snapshotFromDb.calorieTarget).toBe(2120);
    expect(snapshotFromDb.proteinTarget).toBe(172);
    expect(snapshotFromDb.carbTargetGrams).toBe(205);
    expect(snapshotFromDb.fatTargetGrams).toBe(68);
  });
});
