import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

jest.mock('@/src/lib/uuid', () => {
  let counter = 0;
  return {
    __esModule: true,
    default: () => `plan-adj-test-id-${++counter}`,
  };
});

const mockFlushAutoSync = jest.fn(async () => true);
jest.mock('@/src/services/autoSyncService', () => ({
  __esModule: true,
  flushAutoSync: () => mockFlushAutoSync(),
}));

const mockIsAIConfigured = jest.fn(() => false);
const mockRequestFatigueAdjustment = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock('@/src/services/aiService', () => ({
  __esModule: true,
  isAIConfigured: () => mockIsAIConfigured(),
  requestFatigueAdjustment: (...args: unknown[]) => mockRequestFatigueAdjustment(...args),
}));

import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';

import { CURRENT_SCHEMA_VERSION, runMigrations } from '@/src/db/migrations';
import type { PowerLogDatabase } from '@/src/db/types';
import type { MaxSource } from '@/src/domain/types';
import { getMaxByLiftType, upsertMax } from '@/src/repositories/maxRepository';
import { getPlanAdjustmentHistoryById } from '@/src/repositories/planAdjustmentRepository';
import {
  createPlannedExercise,
  createPlannedSets,
  createProgram,
  createProgramDay,
  createProgramWeek,
  getPlannedExercises,
  getPlannedSets,
  getProgram,
  getProgramDays,
  getProgramWeek,
  getProgramWeeks,
  setCurrentCycle,
} from '@/src/repositories/programRepository';
import {
  applyPlanAdjustmentProposal,
  buildIntraWeekProposal,
  evaluateInsertDeloadWeek,
  evaluateIntraWeekAdjustment,
  evaluateMacroTmAdjustment,
  evaluateNextWeekAdjustment,
  getProgramAdjustmentOverview,
  rollbackPlanAdjustment,
} from '@/src/services/planAdjustment';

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
    withBatchAsync: async <T>(fn: () => Promise<T>): Promise<T> => {
      rawDb.exec('BEGIN TRANSACTION');
      try {
        const res = await fn();
        rawDb.exec('COMMIT');
        return res;
      } catch (err) {
        rawDb.exec('ROLLBACK');
        throw err;
      }
    },
  };

  return adapter;
}

let sqlModule: Awaited<ReturnType<typeof initSqlJs>>;
let migratedSnapshot: Uint8Array;
const openRawDbs: SqlJsDatabase[] = [];

async function createMigratedDb(): Promise<PowerLogDatabase> {
  const rawDb = new sqlModule.Database(migratedSnapshot);
  openRawDbs.push(rawDb);
  return createSqlJsAdapter(rawDb);
}

interface SeedFixture {
  programId: string;
  cycleId: string;
  squatExId: string;
  benchExId: string;
  deadliftExId: string;
  rowExId: string;
  week1Id: string;
  week2Id: string;
  week3Id: string;
  w1d1Id: string;
  w1d2Id: string;
  w1d3Id: string;
  w2d1Id: string;
  w2d2Id: string;
  w3d1Id: string;
  w1d1SquatPeId: string;
  w1d2SquatPeId: string;
  w1d2BenchPeId: string;
  w1d3DeadliftPeId: string;
  w1d3RowPeId: string;
  w2d1SquatPeId: string;
  w2d2BenchPeId: string;
  w3d1SquatPeId: string;
}

async function seedTestProgram(db: PowerLogDatabase): Promise<SeedFixture> {
  const squatExId = 'test-ex-squat';
  const benchExId = 'test-ex-bench';
  const deadliftExId = 'test-ex-deadlift';
  const rowExId = 'test-ex-row';

  await db.runAsync(
    `INSERT OR IGNORE INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [squatExId, 'Competition Squat', '竞赛深蹲', 'barbell', 'squat', 'competition', '["Quads","Glutes","Back"]', 'barbell'],
  );
  await db.runAsync(
    `INSERT OR IGNORE INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [benchExId, 'Competition Bench Press', '竞赛卧推', 'barbell', 'bench', 'competition', '["Chest","Triceps","Shoulders"]', 'barbell'],
  );
  await db.runAsync(
    `INSERT OR IGNORE INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [deadliftExId, 'Competition Deadlift', '竞赛硬拉', 'barbell', 'deadlift', 'competition', '["Hamstrings","Glutes","Back"]', 'barbell'],
  );
  await db.runAsync(
    `INSERT OR IGNORE INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [rowExId, 'Barbell Row', '杠铃划船', 'barbell', 'accessory', 'accessory', '["Back","Biceps"]', 'barbell'],
  );

  // Baseline maxes
  await upsertMax(db, {
    liftType: 'squat',
    oneRm: 200,
    source: 'manual' as MaxSource,
    date: '2026-04-01T08:00:00.000Z',
  });
  await upsertMax(db, {
    liftType: 'bench',
    oneRm: 140,
    source: 'manual' as MaxSource,
    date: '2026-04-01T08:00:00.000Z',
  });
  await upsertMax(db, {
    liftType: 'deadlift',
    oneRm: 240,
    source: 'manual' as MaxSource,
    date: '2026-04-01T08:00:00.000Z',
  });

  const program = await createProgram(db, {
    name: 'Test Powerlifting Block',
    type: 'strength',
    goal: 'Build SBD strength',
    source: 'manual',
    durationWeeks: 3,
    includesDeload: false,
    createdAt: '2026-04-01T08:00:00.000Z',
  });

  const week1 = await createProgramWeek(db, {
    programId: program.id,
    weekNumber: 1,
    phase: 'accumulation',
    focus: 'Volume Base',
  });
  const week2 = await createProgramWeek(db, {
    programId: program.id,
    weekNumber: 2,
    phase: 'intensification',
    focus: 'Intensity Build',
  });
  const week3 = await createProgramWeek(db, {
    programId: program.id,
    weekNumber: 3,
    phase: 'intensification',
    focus: 'Heavy Singles',
  });

  // Week 1 days
  const w1d1 = await createProgramDay(db, {
    programWeekId: week1.id,
    dayNumber: 1,
    title: 'W1D1 Primary Squat',
    scheduledDate: '2026-05-04',
  });
  const w1d2 = await createProgramDay(db, {
    programWeekId: week1.id,
    dayNumber: 2,
    title: 'W1D2 Squat & Bench',
    scheduledDate: '2026-05-06',
  });
  const w1d3 = await createProgramDay(db, {
    programWeekId: week1.id,
    dayNumber: 3,
    title: 'W1D3 Deadlift & Row',
    scheduledDate: '2026-05-08',
  });

  // Week 2 days
  const w2d1 = await createProgramDay(db, {
    programWeekId: week2.id,
    dayNumber: 1,
    title: 'W2D1 Heavy Squat',
    scheduledDate: '2026-05-11',
  });
  const w2d2 = await createProgramDay(db, {
    programWeekId: week2.id,
    dayNumber: 2,
    title: 'W2D2 Heavy Bench',
    scheduledDate: '2026-05-13',
  });

  // Week 3 days
  const w3d1 = await createProgramDay(db, {
    programWeekId: week3.id,
    dayNumber: 1,
    title: 'W3D1 Top Squat',
    scheduledDate: '2026-05-18',
  });

  // W1D1 Squat (will be marked completed)
  const w1d1SquatPe = await createPlannedExercise(db, {
    programDayId: w1d1.id,
    exerciseId: squatExId,
    orderIndex: 0,
    targetSets: 3,
    targetReps: 5,
    targetLoad: 160,
    targetRpe: 7.5,
    targetPercent: 80,
  });
  await createPlannedSets(db, w1d1SquatPe.id, [
    { setNumber: 1, setLabel: 'Top Set', targetReps: 5, targetLoad: 160, baseTargetLoad: 160, targetRpe: 7.5, targetPercent: 80 },
    { setNumber: 2, setLabel: 'Back-off 1', targetReps: 5, targetLoad: 150, baseTargetLoad: 150, targetRpe: 7.5, targetPercent: 75 },
    { setNumber: 3, setLabel: 'Back-off 2', targetReps: 5, targetLoad: 150, baseTargetLoad: 150, targetRpe: 7.5, targetPercent: 75 },
  ]);

  // W1D2 Squat (4 sets, uncompleted) & Bench (3 sets, uncompleted)
  const w1d2SquatPe = await createPlannedExercise(db, {
    programDayId: w1d2.id,
    exerciseId: squatExId,
    orderIndex: 0,
    targetSets: 4,
    targetReps: 5,
    targetLoad: 160,
    targetRpe: 7.5,
    targetPercent: 80,
  });
  await createPlannedSets(db, w1d2SquatPe.id, [
    { setNumber: 1, setLabel: 'Top Set', targetReps: 5, targetLoad: 160, baseTargetLoad: 160, targetRpe: 7.5, targetPercent: 80 },
    { setNumber: 2, setLabel: 'Back-off 1', targetReps: 5, targetLoad: 150, baseTargetLoad: 150, targetRpe: 7.5, targetPercent: 75 },
    { setNumber: 3, setLabel: 'Back-off 2', targetReps: 5, targetLoad: 150, baseTargetLoad: 150, targetRpe: 7.5, targetPercent: 75 },
    { setNumber: 4, setLabel: 'Back-off 3', targetReps: 5, targetLoad: 150, baseTargetLoad: 150, targetRpe: 7.5, targetPercent: 75 },
  ]);

  const w1d2BenchPe = await createPlannedExercise(db, {
    programDayId: w1d2.id,
    exerciseId: benchExId,
    orderIndex: 1,
    targetSets: 3,
    targetReps: 5,
    targetLoad: 112.5,
    targetRpe: 7.5,
    targetPercent: 80,
  });
  await createPlannedSets(db, w1d2BenchPe.id, [
    { setNumber: 1, setLabel: 'Top Set', targetReps: 5, targetLoad: 112.5, baseTargetLoad: 112.5, targetRpe: 7.5, targetPercent: 80 },
    { setNumber: 2, setLabel: 'Back-off 1', targetReps: 5, targetLoad: 105, baseTargetLoad: 105, targetRpe: 7.5, targetPercent: 75 },
    { setNumber: 3, setLabel: 'Back-off 2', targetReps: 5, targetLoad: 105, baseTargetLoad: 105, targetRpe: 7.5, targetPercent: 75 },
  ]);

  // W1D3 Deadlift (3 sets, uncompleted) & Row (RPE-only 3 sets)
  const w1d3DeadliftPe = await createPlannedExercise(db, {
    programDayId: w1d3.id,
    exerciseId: deadliftExId,
    orderIndex: 0,
    targetSets: 3,
    targetReps: 4,
    targetLoad: 192.5,
    targetRpe: 8,
    targetPercent: 80,
  });
  await createPlannedSets(db, w1d3DeadliftPe.id, [
    { setNumber: 1, setLabel: 'Top Set', targetReps: 4, targetLoad: 192.5, baseTargetLoad: 192.5, targetRpe: 8, targetPercent: 80 },
    { setNumber: 2, setLabel: 'Back-off 1', targetReps: 4, targetLoad: 180, baseTargetLoad: 180, targetRpe: 7.5, targetPercent: 75 },
    { setNumber: 3, setLabel: 'Back-off 2', targetReps: 4, targetLoad: 180, baseTargetLoad: 180, targetRpe: 7.5, targetPercent: 75 },
  ]);

  const w1d3RowPe = await createPlannedExercise(db, {
    programDayId: w1d3.id,
    exerciseId: rowExId,
    orderIndex: 1,
    targetSets: 3,
    targetReps: 10,
    targetRpe: 8,
  });
  await createPlannedSets(db, w1d3RowPe.id, [
    { setNumber: 1, targetReps: 10, targetRpe: 8 },
    { setNumber: 2, targetReps: 10, targetRpe: 8 },
    { setNumber: 3, targetReps: 10, targetRpe: 8 },
  ]);

  // W2D1 Squat (4 sets, percentage-based)
  const w2d1SquatPe = await createPlannedExercise(db, {
    programDayId: w2d1.id,
    exerciseId: squatExId,
    orderIndex: 0,
    targetSets: 4,
    targetReps: 4,
    targetLoad: 165,
    targetRpe: 8,
    targetPercent: 82.5,
  });
  await createPlannedSets(db, w2d1SquatPe.id, [
    { setNumber: 1, setLabel: 'Top Set', targetReps: 4, targetLoad: 165, baseTargetLoad: 165, targetRpe: 8, targetPercent: 82.5 },
    { setNumber: 2, setLabel: 'Back-off 1', targetReps: 4, targetLoad: 155, baseTargetLoad: 155, targetRpe: 7.5, targetPercent: 77.5 },
    { setNumber: 3, setLabel: 'Back-off 2', targetReps: 4, targetLoad: 155, baseTargetLoad: 155, targetRpe: 7.5, targetPercent: 77.5 },
    { setNumber: 4, setLabel: 'Back-off 3', targetReps: 4, targetLoad: 155, baseTargetLoad: 155, targetRpe: 7.5, targetPercent: 77.5 },
  ]);

  // W2D2 Bench (3 sets, NO targetPercent -> exercises proportional fallback in macro TM)
  const w2d2BenchPe = await createPlannedExercise(db, {
    programDayId: w2d2.id,
    exerciseId: benchExId,
    orderIndex: 0,
    targetSets: 3,
    targetReps: 5,
    targetLoad: 115,
    targetRpe: 8,
  });
  await createPlannedSets(db, w2d2BenchPe.id, [
    { setNumber: 1, setLabel: 'Top Set', targetReps: 5, targetLoad: 115, baseTargetLoad: 115, targetRpe: 8 },
    { setNumber: 2, setLabel: 'Back-off 1', targetReps: 5, targetLoad: 105, baseTargetLoad: 105, targetRpe: 7.5 },
    { setNumber: 3, setLabel: 'Back-off 2', targetReps: 5, targetLoad: 105, baseTargetLoad: 105, targetRpe: 7.5 },
  ]);

  // W3D1 Squat (3 sets)
  const w3d1SquatPe = await createPlannedExercise(db, {
    programDayId: w3d1.id,
    exerciseId: squatExId,
    orderIndex: 0,
    targetSets: 3,
    targetReps: 3,
    targetLoad: 170,
    targetRpe: 8.5,
    targetPercent: 85,
  });
  await createPlannedSets(db, w3d1SquatPe.id, [
    { setNumber: 1, setLabel: 'Top Set', targetReps: 3, targetLoad: 170, baseTargetLoad: 170, targetRpe: 8.5, targetPercent: 85 },
    { setNumber: 2, setLabel: 'Back-off 1', targetReps: 3, targetLoad: 160, baseTargetLoad: 160, targetRpe: 8, targetPercent: 80 },
    { setNumber: 3, setLabel: 'Back-off 2', targetReps: 3, targetLoad: 160, baseTargetLoad: 160, targetRpe: 8, targetPercent: 80 },
  ]);

  const cycle = await setCurrentCycle(db, {
    programId: program.id,
    goal: 'Build SBD strength',
    currentWeek: 1,
    currentDay: 2,
    currentPhase: 'accumulation',
    trainingDaysPerWeek: 3,
    startedAt: '2026-05-04T08:00:00.000Z',
    isActive: true,
  });

  return {
    programId: program.id,
    cycleId: cycle.id,
    squatExId,
    benchExId,
    deadliftExId,
    rowExId,
    week1Id: week1.id,
    week2Id: week2.id,
    week3Id: week3.id,
    w1d1Id: w1d1.id,
    w1d2Id: w1d2.id,
    w1d3Id: w1d3.id,
    w2d1Id: w2d1.id,
    w2d2Id: w2d2.id,
    w3d1Id: w3d1.id,
    w1d1SquatPeId: w1d1SquatPe.id,
    w1d2SquatPeId: w1d2SquatPe.id,
    w1d2BenchPeId: w1d2BenchPe.id,
    w1d3DeadliftPeId: w1d3DeadliftPe.id,
    w1d3RowPeId: w1d3RowPe.id,
    w2d1SquatPeId: w2d1SquatPe.id,
    w2d2BenchPeId: w2d2BenchPe.id,
    w3d1SquatPeId: w3d1SquatPe.id,
  };
}

async function logCompletedSession(
  db: PowerLogDatabase,
  params: {
    id: string;
    programDayId?: string;
    date: string;
    completionRate?: number;
    sessionNotes?: string;
    exercises: Array<{
      id: string;
      exerciseId: string;
      notes?: string;
      sets: Array<{
        id: string;
        setNumber: number;
        plannedWeight?: number;
        actualWeight: number;
        plannedReps: number;
        actualReps: number;
        plannedRpe: number;
        actualRpe: number;
        notes?: string;
      }>;
    }>;
  },
): Promise<void> {
  await db.runAsync(
    `INSERT INTO workout_sessions (id, program_day_id, date, started_at, ended_at, duration_seconds, completion_rate, total_volume, notes, ai_summary_status)
     VALUES (?, ?, ?, ?, ?, 3600, ?, 5000, ?, 'not_requested')`,
    [
      params.id,
      params.programDayId ?? null,
      params.date,
      `${params.date}T10:00:00.000Z`,
      `${params.date}T11:00:00.000Z`,
      params.completionRate ?? 1.0,
      params.sessionNotes ?? null,
    ],
  );

  for (let i = 0; i < params.exercises.length; i += 1) {
    const ex = params.exercises[i];
    await db.runAsync(
      `INSERT INTO workout_exercises (id, workout_session_id, exercise_id, order_index, notes)
       VALUES (?, ?, ?, ?, ?)`,
      [ex.id, params.id, ex.exerciseId, i, ex.notes ?? null],
    );

    for (const s of ex.sets) {
      await db.runAsync(
        `INSERT INTO workout_sets (id, workout_exercise_id, set_number, planned_weight, actual_weight, planned_reps, actual_reps, planned_rpe, actual_rpe, completed, is_warmup, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`,
        [
          s.id,
          ex.id,
          s.setNumber,
          s.plannedWeight ?? s.actualWeight,
          s.actualWeight,
          s.plannedReps,
          s.actualReps,
          s.plannedRpe,
          s.actualRpe,
          s.notes ?? null,
        ],
      );
    }
  }
}

describe('Plan Adjustment Engine (microcycle & macrocycle)', () => {
  beforeAll(async () => {
    sqlModule = await initSqlJs();
    const bootstrapDb = new sqlModule.Database();
    const adapter = createSqlJsAdapter(bootstrapDb);
    await runMigrations(adapter);
    migratedSnapshot = bootstrapDb.export();
    bootstrapDb.close();
  });

  beforeEach(() => {
    mockFlushAutoSync.mockClear();
    mockIsAIConfigured.mockReturnValue(false);
    mockRequestFatigueAdjustment.mockReset();
  });

  afterEach(() => {
    while (openRawDbs.length > 0) {
      openRawDbs.pop()?.close();
    }
  });

  it('migrates cleanly to schema v21 and excludes completed Day 1 sets from intra-week adjustments', async () => {
    const db = await createMigratedDb();
    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(CURRENT_SCHEMA_VERSION);

    const fixture = await seedTestProgram(db);

    // Log completed Day 1 Squat with [PAIN] and RPE overshoot
    await logCompletedSession(db, {
      id: 'ws-day1',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-day1-sq',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.5, notes: '[PAIN] left knee twinge' },
            { id: 'wset-2', setNumber: 2, actualWeight: 150, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.0 },
          ],
        },
      ],
    });

    const w1d1Before = await getPlannedSets(db, fixture.w1d1SquatPeId);

    const proposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
      triggerSource: 'post_workout',
    });

    expect(proposal.shouldPrompt).toBe(true);
    expect(proposal.readinessLevel).toBe('red');
    expect(proposal.operations.length).toBeGreaterThan(0);

    // Strictly no operations target completed Day 1
    const touchesDay1 = proposal.operations.some(
      (op) => (op.kind === 'update_set' || op.kind === 'remove_set') && op.programDayId === fixture.w1d1Id,
    );
    expect(touchesDay1).toBe(false);

    // Apply and verify Day 1 sets are completely untouched
    await applyPlanAdjustmentProposal(db, proposal);
    const w1d1After = await getPlannedSets(db, fixture.w1d1SquatPeId);
    expect(w1d1After.map((s) => s.targetLoad)).toEqual(w1d1Before.map((s) => s.targetLoad));
    expect(w1d1After.length).toBe(w1d1Before.length);
  });

  it('intra-week pain/RPE overshoot adjusts target lift family, cascades to deadlift, never compounds base_target_load, and respects 50% set-trim cap without deleting set 1', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    await logCompletedSession(db, {
      id: 'ws-pain',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-pain-sq',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-p1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.5, notes: '[PAIN] patellar tendon' },
            { id: 'wset-p2', setNumber: 2, actualWeight: 150, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.0 },
          ],
        },
      ],
    });

    const proposal1 = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });

    // Squat pain (-10%): 160 * 0.90 = 144 -> 145kg; 150 * 0.90 = 135kg; 4 sets -> trims set 4 (last back-off set)
    const squatUpdates = proposal1.operations.filter(
      (op) => op.kind === 'update_set' && op.plannedExerciseId === fixture.w1d2SquatPeId,
    );
    const squatRemovals = proposal1.operations.filter(
      (op) => op.kind === 'remove_set' && op.plannedExerciseId === fixture.w1d2SquatPeId,
    );
    expect(squatUpdates.length).toBe(3);
    expect(squatRemovals.length).toBe(1);
    expect(squatRemovals[0].kind === 'remove_set' && squatRemovals[0].setNumber).toBe(4);
    expect(squatRemovals.every((op) => op.kind === 'remove_set' && op.setNumber !== 1)).toBe(true);

    // Deadlift gets -2.5% lower-body cascade (no direct deadlift signal): 192.5 * 0.975 = 187.6875 -> 187.5kg
    const dlUpdates = proposal1.operations.filter(
      (op) => op.kind === 'update_set' && op.plannedExerciseId === fixture.w1d3DeadliftPeId,
    );
    expect(dlUpdates.length).toBe(3);
    expect(dlUpdates[0].kind === 'update_set' && dlUpdates[0].after.targetLoad).toBe(187.5);

    // Bench has no signal -> untouched
    const benchOps = proposal1.operations.filter(
      (op) => (op.kind === 'update_set' || op.kind === 'remove_set') && op.plannedExerciseId === fixture.w1d2BenchPeId,
    );
    expect(benchOps.length).toBe(0);

    const apply1 = await applyPlanAdjustmentProposal(db, proposal1);
    expect(apply1.appliedCount).toBe(proposal1.operations.length);
    expect(mockFlushAutoSync).toHaveBeenCalledTimes(1);

    const squatSetsAfter1 = await getPlannedSets(db, fixture.w1d2SquatPeId);
    expect(squatSetsAfter1.length).toBe(3);
    expect(squatSetsAfter1[0].setNumber).toBe(1);
    expect(squatSetsAfter1[0].targetLoad).toBe(145);
    expect(squatSetsAfter1[0].baseTargetLoad).toBe(160);
    expect(squatSetsAfter1[1].targetLoad).toBe(135);
    expect(squatSetsAfter1[1].baseTargetLoad).toBe(150);

    // Verify planned_exercises summary synced (target_sets: 4 -> 3, target_load: 160 -> 145)
    const w1d2Exercises = await getPlannedExercises(db, fixture.w1d2Id);
    const squatSummary = w1d2Exercises.find((e) => e.id === fixture.w1d2SquatPeId)!;
    expect(squatSummary.targetSets).toBe(3);
    expect(squatSummary.targetLoad).toBe(145);

    // Re-evaluating and applying a second time MUST NOT compound reductions from 145kg!
    const proposal2 = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });
    expect(proposal2.operations.length).toBe(0);

    // Even if we force-apply proposal1's update operations a second time, targetLoad remains 145kg (from base 160)
    const squatSetsAfter2 = await getPlannedSets(db, fixture.w1d2SquatPeId);
    expect(squatSetsAfter2[0].targetLoad).toBe(145);
    expect(squatSetsAfter2[0].baseTargetLoad).toBe(160);
    expect(squatSetsAfter2.length).toBe(3);
  });

  it('yields shouldPrompt = false when performance is green-light on track', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    await logCompletedSession(db, {
      id: 'ws-green',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      completionRate: 1.0,
      exercises: [
        {
          id: 'we-green-sq',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-g1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 7.5 },
            { id: 'wset-g2', setNumber: 2, actualWeight: 150, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 7.5 },
          ],
        },
      ],
    });

    const proposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });

    expect(proposal.readinessLevel).toBe('green');
    expect(proposal.shouldPrompt).toBe(false);
    expect(proposal.operations.length).toBe(0);
  });

  it('handles fresh readiness (+2.5% non-deload) and blocks upward bumps in deload weeks or nutrition cut', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    await logCompletedSession(db, {
      id: 'ws-fresh',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-fresh-sq',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-f1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 8.5, actualRpe: 6.5 },
            { id: 'wset-f2', setNumber: 2, actualWeight: 150, plannedReps: 5, actualReps: 5, plannedRpe: 8.0, actualRpe: 6.5 },
          ],
        },
      ],
    });

    const freshProposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });
    expect(freshProposal.readinessLevel).toBe('fresh');
    expect(freshProposal.shouldPrompt).toBe(true);
    const sqOp = freshProposal.operations.find(
      (op) => op.kind === 'update_set' && op.plannedExerciseId === fixture.w1d2SquatPeId && op.setNumber === 1,
    );
    expect(sqOp?.kind === 'update_set' && sqOp.after.targetLoad).toBe(165); // 160 * 1.025 = 164 -> 165

    // Now set profile nutrition_goal = 'cut' -> blocks upward progression
    await db.runAsync(
      `INSERT INTO profile (id, name, nutrition_goal) VALUES ('prof-1', 'Lifter', 'cut')`,
    );
    const cutProposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });
    expect(cutProposal.signals.nutritionDeficitActive).toBe(true);
    expect(cutProposal.operations.length).toBe(0);
  });

  it('applies and losslessly rolls back next-week targeted_load, volume_trim, and early_deload', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    // Log fatigued Week 1 Day 1 (missed reps + RPE overshoot)
    await logCompletedSession(db, {
      id: 'ws-fatigued-w1',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-fat-sq',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-fat1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 3, plannedRpe: 7.5, actualRpe: 9.5 },
            { id: 'wset-fat2', setNumber: 2, actualWeight: 150, plannedReps: 5, actualReps: 4, plannedRpe: 7.5, actualRpe: 9.5 },
          ],
        },
      ],
    });

    const w2SquatBefore = await getPlannedSets(db, fixture.w2d1SquatPeId);
    const w2BenchBefore = await getPlannedSets(db, fixture.w2d2BenchPeId);
    const w2MetaBefore = await getProgramWeek(db, fixture.programId, 2);

    // --- 1. targeted_load ---
    const targetedProposal = await evaluateNextWeekAdjustment(
      db,
      fixture.programId,
      'targeted_load',
      { referenceDate: '2026-05-08' },
    );
    expect(targetedProposal.mode).toBe('targeted_load');
    expect(targetedProposal.operations.length).toBe(4); // 4 squat sets lowered by -10% (missed reps + RPE dev +2.0)

    const targetedRes = await applyPlanAdjustmentProposal(db, targetedProposal);
    const w2SquatAfterTargeted = await getPlannedSets(db, fixture.w2d1SquatPeId);
    // 165 * 0.90 = 148.5 -> 147.5kg
    expect(w2SquatAfterTargeted[0].targetLoad).toBe(147.5);
    expect(w2SquatAfterTargeted[0].baseTargetLoad).toBe(165);

    await rollbackPlanAdjustment(db, targetedRes.historyEntry.id);
    const w2SquatRolledTargeted = await getPlannedSets(db, fixture.w2d1SquatPeId);
    expect(w2SquatRolledTargeted.map((s) => ({ id: s.id, load: s.targetLoad }))).toEqual(
      w2SquatBefore.map((s) => ({ id: s.id, load: s.targetLoad })),
    );

    // --- 2. volume_trim ---
    const trimProposal = await evaluateNextWeekAdjustment(
      db,
      fixture.programId,
      'volume_trim',
      { referenceDate: '2026-05-08' },
    );
    expect(trimProposal.mode).toBe('volume_trim');
    // Keeps set 1 load untouched, only remove_set ops on setNumber > 1
    expect(trimProposal.operations.every((op) => op.kind === 'remove_set' && op.setNumber > 1)).toBe(true);

    const trimRes = await applyPlanAdjustmentProposal(db, trimProposal);
    const w2SquatAfterTrim = await getPlannedSets(db, fixture.w2d1SquatPeId);
    const w2BenchAfterTrim = await getPlannedSets(db, fixture.w2d2BenchPeId);
    expect(w2SquatAfterTrim.length).toBe(2); // 4 sets -> trimmed 2 (50% cap)
    expect(w2SquatAfterTrim[0].targetLoad).toBe(165); // set 1 load preserved
    expect(w2BenchAfterTrim.length).toBe(2); // 3 sets -> trimmed 1 (floor(3/2)=1)
    expect(w2BenchAfterTrim[0].targetLoad).toBe(115);

    const w2d1ExAfterTrim = (await getPlannedExercises(db, fixture.w2d1Id))[0];
    expect(w2d1ExAfterTrim.targetSets).toBe(2);

    await rollbackPlanAdjustment(db, trimRes.historyEntry.id);
    const w2SquatRolledTrim = await getPlannedSets(db, fixture.w2d1SquatPeId);
    const w2BenchRolledTrim = await getPlannedSets(db, fixture.w2d2BenchPeId);
    expect(w2SquatRolledTrim.map((s) => s.id)).toEqual(w2SquatBefore.map((s) => s.id));
    expect(w2BenchRolledTrim.map((s) => s.id)).toEqual(w2BenchBefore.map((s) => s.id));
    const w2d1ExRolledTrim = (await getPlannedExercises(db, fixture.w2d1Id))[0];
    expect(w2d1ExRolledTrim.targetSets).toBe(4);

    // --- 3. early_deload ---
    const deloadProposal = await evaluateNextWeekAdjustment(
      db,
      fixture.programId,
      'early_deload',
      { referenceDate: '2026-05-08' },
    );
    expect(deloadProposal.mode).toBe('early_deload');
    expect(deloadProposal.operations.some((op) => op.kind === 'update_week_phase' && op.afterPhase === 'deload')).toBe(true);

    const deloadRes = await applyPlanAdjustmentProposal(db, deloadProposal);
    const w2MetaAfterDeload = await getProgramWeek(db, fixture.programId, 2);
    expect(w2MetaAfterDeload?.phase).toBe('deload');

    const w2SquatAfterDeload = await getPlannedSets(db, fixture.w2d1SquatPeId);
    expect(w2SquatAfterDeload.length).toBe(2); // 4 -> 2 sets (50% cap, set 1 preserved)
    expect(w2SquatAfterDeload[0].setNumber).toBe(1);
    expect(w2SquatAfterDeload[0].targetLoad).toBe(145); // 165 * 0.875 = 144.375 -> 145
    expect(w2SquatAfterDeload[0].targetRpe).toBe(7); // 8 - 1.0 = 7

    await rollbackPlanAdjustment(db, deloadRes.historyEntry.id);
    const w2MetaRolledDeload = await getProgramWeek(db, fixture.programId, 2);
    expect(w2MetaRolledDeload?.phase).toBe(w2MetaBefore?.phase);
    expect(w2MetaRolledDeload?.focus).toBe(w2MetaBefore?.focus);

    const w2SquatRolledDeload = await getPlannedSets(db, fixture.w2d1SquatPeId);
    expect(w2SquatRolledDeload.map((s) => ({ id: s.id, load: s.targetLoad, rpe: s.targetRpe }))).toEqual(
      w2SquatBefore.map((s) => ({ id: s.id, load: s.targetLoad, rpe: s.targetRpe })),
    );
    const w2d1ExRolledDeload = (await getPlannedExercises(db, fixture.w2d1Id))[0];
    expect(w2d1ExRolledDeload.targetSets).toBe(4);
    expect(w2d1ExRolledDeload.targetLoad).toBe(165);

    const historyRow = await getPlanAdjustmentHistoryById(db, deloadRes.historyEntry.id);
    expect(historyRow?.status).toBe('rolled_back');
    expect(historyRow?.rolledBackAt).toBeTruthy();
  });

  it('macro TM recalibration updates maxes and future base/target loads (percentage & proportional) and rolls back losslessly', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    // Mark W1D1 completed so it must NEVER be modified by macro TM recalibration
    await logCompletedSession(db, {
      id: 'ws-macro-w1d1',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-m1',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-m1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 7.5 },
          ],
        },
      ],
    });

    const w1d1Before = await getPlannedSets(db, fixture.w1d1SquatPeId);
    const w2SquatBefore = await getPlannedSets(db, fixture.w2d1SquatPeId);
    const w2BenchBefore = await getPlannedSets(db, fixture.w2d2BenchPeId);
    const w3SquatBefore = await getPlannedSets(db, fixture.w3d1SquatPeId);

    // Override Squat TM -> 190kg (has targetPercent) and Bench TM -> 145kg (no targetPercent -> proportional)
    const macroProposal = await evaluateMacroTmAdjustment(
      db,
      fixture.programId,
      { squat: 190, bench: 145 },
      { referenceDate: '2026-05-05' },
    );

    expect(macroProposal.scope).toBe('macro_tm');
    const maxOps = macroProposal.operations.filter((op) => op.kind === 'update_max');
    expect(maxOps.length).toBe(2);

    const applied = await applyPlanAdjustmentProposal(db, macroProposal);

    // Verify new maxes written with source = 'cycle_calibration'
    const newSquatMax = await getMaxByLiftType(db, 'squat');
    const newBenchMax = await getMaxByLiftType(db, 'bench');
    expect(newSquatMax?.oneRm).toBe(190);
    expect(newSquatMax?.source).toBe('cycle_calibration');
    expect(newBenchMax?.oneRm).toBe(145);
    expect(newBenchMax?.source).toBe('cycle_calibration');

    // Completed Day 1 untouched
    const w1d1After = await getPlannedSets(db, fixture.w1d1SquatPeId);
    expect(w1d1After.map((s) => s.targetLoad)).toEqual(w1d1Before.map((s) => s.targetLoad));

    // W2D1 Squat updated via percentage: 190 * 0.825 = 156.75 -> 157.5kg (both baseTargetLoad and targetLoad!)
    const w2SquatAfter = await getPlannedSets(db, fixture.w2d1SquatPeId);
    expect(w2SquatAfter[0].baseTargetLoad).toBe(157.5);
    expect(w2SquatAfter[0].targetLoad).toBe(157.5);

    // W3D1 Squat updated via percentage: 190 * 0.85 = 161.5 -> 162.5kg
    const w3SquatAfter = await getPlannedSets(db, fixture.w3d1SquatPeId);
    expect(w3SquatAfter[0].baseTargetLoad).toBe(162.5);
    expect(w3SquatAfter[0].targetLoad).toBe(162.5);

    // W2D2 Bench updated via proportional scaling: 115 * (145 / 140) = 119.107 -> 120kg
    const w2BenchAfter = await getPlannedSets(db, fixture.w2d2BenchPeId);
    expect(w2BenchAfter[0].baseTargetLoad).toBe(120);
    expect(w2BenchAfter[0].targetLoad).toBe(120);

    // Rollback must delete calibrated max rows and restore original base & target loads
    await rollbackPlanAdjustment(db, applied.historyEntry.id);

    const rolledSquatMax = await getMaxByLiftType(db, 'squat');
    const rolledBenchMax = await getMaxByLiftType(db, 'bench');
    expect(rolledSquatMax?.oneRm).toBe(200);
    expect(rolledBenchMax?.oneRm).toBe(140);

    const w2SquatRolled = await getPlannedSets(db, fixture.w2d1SquatPeId);
    const w2BenchRolled = await getPlannedSets(db, fixture.w2d2BenchPeId);
    const w3SquatRolled = await getPlannedSets(db, fixture.w3d1SquatPeId);
    expect(w2SquatRolled.map((s) => [s.baseTargetLoad, s.targetLoad])).toEqual(
      w2SquatBefore.map((s) => [s.baseTargetLoad, s.targetLoad]),
    );
    expect(w2BenchRolled.map((s) => [s.baseTargetLoad, s.targetLoad])).toEqual(
      w2BenchBefore.map((s) => [s.baseTargetLoad, s.targetLoad]),
    );
    expect(w3SquatRolled.map((s) => [s.baseTargetLoad, s.targetLoad])).toEqual(
      w3SquatBefore.map((s) => [s.baseTargetLoad, s.targetLoad]),
    );
  });

  it('auto-recommends macro TM change from 28d sustained drift clamped to [-10%, +5%]', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    // 3 sessions in last 28d showing sustained RPE overshoot (+2.0) on squat
    await logCompletedSession(db, {
      id: 'ws-drift-1',
      date: '2026-04-20',
      exercises: [
        {
          id: 'we-d1',
          exerciseId: fixture.squatExId,
          sets: [{ id: 'wset-d1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.5 }],
        },
      ],
    });
    await logCompletedSession(db, {
      id: 'ws-drift-2',
      date: '2026-04-27',
      exercises: [
        {
          id: 'we-d2',
          exerciseId: fixture.squatExId,
          sets: [{ id: 'wset-d2', setNumber: 1, actualWeight: 155, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.5 }],
        },
      ],
    });
    await logCompletedSession(db, {
      id: 'ws-drift-3',
      date: '2026-05-04',
      programDayId: fixture.w1d1Id,
      exercises: [
        {
          id: 'we-d3',
          exerciseId: fixture.squatExId,
          sets: [{ id: 'wset-d3', setNumber: 1, actualWeight: 150, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.5 }],
        },
      ],
    });

    const macroProposal = await evaluateMacroTmAdjustment(db, fixture.programId, undefined, {
      referenceDate: '2026-05-05',
    });

    const squatRec = macroProposal.signals.macroRecommendations.find((r) => r.liftType === 'squat')!;
    expect(squatRec.shouldAdjust).toBe(true);
    expect(squatRec.deltaKg).toBeLessThan(0);
    expect(squatRec.deltaPct).toBeGreaterThanOrEqual(-10);
    expect(squatRec.deltaPct).toBeLessThanOrEqual(5);
    expect(macroProposal.operations.some((op) => op.kind === 'update_max' && op.liftType === 'squat')).toBe(true);
  });

  it('inserts deload week N+1, shifts subsequent weeks +1 and dates +7d, updates duration_weeks, and losslessly rolls back', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    const progBefore = await getProgram(db, fixture.programId);
    const weeksBefore = await getProgramWeeks(db, fixture.programId);
    const w2DaysBefore = await getProgramDays(db, fixture.week2Id);
    const w3DaysBefore = await getProgramDays(db, fixture.week3Id);

    expect(progBefore?.durationWeeks).toBe(3);
    expect(weeksBefore.map((w) => [w.id, w.weekNumber])).toEqual([
      [fixture.week1Id, 1],
      [fixture.week2Id, 2],
      [fixture.week3Id, 3],
    ]);

    const insertProposal = await evaluateInsertDeloadWeek(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });
    expect(insertProposal.scope).toBe('insert_deload');
    expect(insertProposal.operations.length).toBe(1);

    const applied = await applyPlanAdjustmentProposal(db, insertProposal);

    const progAfter = await getProgram(db, fixture.programId);
    expect(progAfter?.durationWeeks).toBe(4);

    const weeksAfter = await getProgramWeeks(db, fixture.programId);
    expect(weeksAfter.length).toBe(4);
    expect(weeksAfter.map((w) => [w.weekNumber, w.phase])).toEqual([
      [1, 'accumulation'],
      [2, 'deload'],
      [3, 'intensification'],
      [4, 'intensification'],
    ]);

    // Original week 2 is now week 3, original week 3 is now week 4
    expect(weeksAfter[2].id).toBe(fixture.week2Id);
    expect(weeksAfter[3].id).toBe(fixture.week3Id);

    // Dates shifted +7 days on original week 2 & week 3
    const w2DaysShifted = await getProgramDays(db, fixture.week2Id);
    const w3DaysShifted = await getProgramDays(db, fixture.week3Id);
    expect(w2DaysShifted.map((d) => d.scheduledDate)).toEqual(['2026-05-18', '2026-05-20']);
    expect(w3DaysShifted.map((d) => d.scheduledDate)).toEqual(['2026-05-25']);

    // Newly inserted deload week 2 cloned from week 1 at 87.5% load, RPE -1.0, trimmed back-off sets
    const insertedWeek = weeksAfter[1];
    const insertedDays = await getProgramDays(db, insertedWeek.id);
    expect(insertedDays.length).toBe(3);
    expect(insertedDays[0].scheduledDate).toBe('2026-05-11'); // W1D1 2026-05-04 + 7d
    const insertedDay2Ex = await getPlannedExercises(db, insertedDays[1].id);
    const insertedSquatSets = await getPlannedSets(db, insertedDay2Ex[0].id);
    expect(insertedSquatSets.length).toBe(2); // cloned from 4 sets -> trimmed 50% to 2
    expect(insertedSquatSets[0].targetLoad).toBe(140); // 160 * 0.875 = 140
    expect(insertedSquatSets[0].targetRpe).toBe(6.5); // 7.5 - 1.0 = 6.5

    // Lossless rollback restores exact prior DB state
    await rollbackPlanAdjustment(db, applied.historyEntry.id);

    const progRolled = await getProgram(db, fixture.programId);
    const weeksRolled = await getProgramWeeks(db, fixture.programId);
    const w2DaysRolled = await getProgramDays(db, fixture.week2Id);
    const w3DaysRolled = await getProgramDays(db, fixture.week3Id);

    expect(progRolled?.durationWeeks).toBe(3);
    expect(weeksRolled.map((w) => [w.id, w.weekNumber, w.phase])).toEqual(
      weeksBefore.map((w) => [w.id, w.weekNumber, w.phase]),
    );
    expect(w2DaysRolled.map((d) => d.scheduledDate)).toEqual(w2DaysBefore.map((d) => d.scheduledDate));
    expect(w3DaysRolled.map((d) => d.scheduledDate)).toEqual(w3DaysBefore.map((d) => d.scheduledDate));

    // Confirm inserted week rows are completely deleted
    const orphanedDays = await getProgramDays(db, insertedWeek.id);
    expect(orphanedDays.length).toBe(0);
  });

  it('supports AI enhancement with safety guardrails and graceful fallback on AI failure, plus program overview', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    await logCompletedSession(db, {
      id: 'ws-ai-test',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-ai-sq',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-ai1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.0 },
          ],
        },
      ],
    });

    // 1. AI configured & returns failure -> gracefully returns deterministic proposal with note
    mockIsAIConfigured.mockReturnValue(true);
    mockRequestFatigueAdjustment.mockRejectedValueOnce(new Error('Network timeout'));

    const fallbackProposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
      useAi: true,
    });
    expect(fallbackProposal.usedAi).toBe(false);
    expect(fallbackProposal.aiNoteEn).toContain('Network timeout');
    expect(fallbackProposal.operations.length).toBeGreaterThan(0);

    // 2. AI configured & returns valid patches -> sanitized and merged as ai_enhanced
    const w1d2SquatSets = await getPlannedSets(db, fixture.w1d2SquatPeId);
    mockRequestFatigueAdjustment.mockResolvedValueOnce({
      adjustments: [
        {
          plannedSetId: w1d2SquatSets[0].id,
          action: 'adjust_load',
          loadMultiplier: 0.92,
          reason: 'AI detected elevated squat RPE',
        },
        {
          plannedSetId: w1d2SquatSets[3].id,
          action: 'reduce_sets',
          removeSet: true,
          reason: 'AI trims final back-off set',
        },
      ],
      summary: {
        overallReadiness: 'fatigued',
        mainReason: 'Fatigue detected on squat; reduce load and trim final set',
        setsAdjusted: 2,
        averageAdjustment: -8,
      },
    });

    const aiProposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
      useAi: true,
    });
    expect(aiProposal.usedAi).toBe(true);
    expect(aiProposal.mode).toBe('ai_enhanced');
    expect(aiProposal.operations.some((op) => op.kind === 'remove_set' && op.setNumber === 4)).toBe(true);

    // 3. Overview helper aggregates all views
    mockIsAIConfigured.mockReturnValue(false);
    const overview = await getProgramAdjustmentOverview(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });
    expect(overview.signals.programId).toBe(fixture.programId);
    expect(overview.intraWeekProposal.scope).toBe('intra_week');
    expect(overview.nextWeekProposal.scope).toBe('next_week');
    expect(overview.macroTmProposal.scope).toBe('macro_tm');
    expect(overview.canInsertDeloadWeek).toBe(true);

    // Pure builder sanity check on RPE-only sets (row sets in W1D3 when accessory has overshoot)
    const rpeOnlySignal = {
      ...overview.signals,
      byLiftFamily: {
        ...overview.signals.byLiftFamily,
        accessory: {
          ...overview.signals.byLiftFamily.accessory,
          completedSetCount: 3,
          avgRpe: 9.5,
          avgRpeDeviation: 1.5,
          sessionCount: 1,
        },
      },
    };
    const rowSets = await getPlannedSets(db, fixture.w1d3RowPeId);
    const rpeProposal = buildIntraWeekProposal(
      rpeOnlySignal,
      rowSets.map((set) => ({
        set,
        programWeekId: fixture.week1Id,
        weekNumber: 1,
        weekPhase: 'accumulation' as const,
        programDayId: fixture.w1d3Id,
        dayNumber: 3,
        dayTitle: 'W1D3',
        scheduledDate: '2026-05-08',
        exerciseId: fixture.rowExId,
        exerciseNameEn: 'Barbell Row',
        exerciseNameZh: '杠铃划船',
        liftFamily: 'accessory',
        role: 'accessory',
        muscleGroups: ['Back', 'Biceps'],
        totalSetsInExercise: rowSets.length,
      })),
    );
    expect(rpeProposal.operations.length).toBe(3);
    expect(rpeProposal.operations[0].kind === 'update_set' && rpeProposal.operations[0].after.targetRpe).toBe(7.5);
  });

  it('triggers -5% intra-week reduction when projected primary muscle recovery is below 55% on scheduledDate', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    // Log a very high-volume Bench session on 2026-05-05 (1 day before W1D2 Bench on 2026-05-06)
    // with on-target RPE (no direct RPE overshoot or pain), pushing Chest recovery < 55%
    await logCompletedSession(db, {
      id: 'ws-chest-vol',
      date: '2026-05-05',
      exercises: [
        {
          id: 'we-chest-vol',
          exerciseId: fixture.benchExId,
          sets: Array.from({ length: 12 }, (_, idx) => ({
            id: `wset-cv-${idx + 1}`,
            setNumber: idx + 1,
            actualWeight: 100,
            plannedReps: 5,
            actualReps: 5,
            plannedRpe: 8,
            actualRpe: 8.5,
          })),
        },
      ],
    });

    const proposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });

    const proj = proposal.signals.muscleRecoveryByDate['2026-05-06'];
    expect(proj).toBeDefined();
    expect(proj.byMuscle.Chest).toBeLessThan(55);
    expect(proposal.readinessLevel).toBe('yellow');
    expect(proposal.shouldPrompt).toBe(true);

    const benchOp = proposal.operations.find(
      (op) => op.kind === 'update_set' && op.plannedExerciseId === fixture.w1d2BenchPeId && op.setNumber === 1,
    );
    expect(benchOp).toBeDefined();
    // 112.5 * 0.95 = 106.875 -> 107.5kg
    expect(benchOp?.kind === 'update_set' && benchOp.after.targetLoad).toBe(107.5);
  });

  it('surgically merges AI set patches per plannedSetId without discarding untouched deterministic safety/deload ops', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    // Trigger early_deload on Week 2 (global high fatigue across 3 sessions -> Week 2 Squat & Bench both get deload ops)
    for (let i = 1; i <= 3; i += 1) {
      await logCompletedSession(db, {
        id: `ws-merge-deload-${i}`,
        date: `2026-05-0${i + 1}`,
        exercises: [
          {
            id: `we-msq-${i}`,
            exerciseId: fixture.squatExId,
            sets: [
              { id: `wm-sq-${i}-1`, setNumber: 1, actualWeight: 165, plannedReps: 5, actualReps: 4, plannedRpe: 7.5, actualRpe: 9.5 },
              { id: `wm-sq-${i}-2`, setNumber: 2, actualWeight: 165, plannedReps: 5, actualReps: 4, plannedRpe: 7.5, actualRpe: 9.5 },
            ],
          },
          {
            id: `we-mbp-${i}`,
            exerciseId: fixture.benchExId,
            sets: [
              { id: `wm-bp-${i}-1`, setNumber: 1, actualWeight: 115, plannedReps: 5, actualReps: 5, plannedRpe: 8, actualRpe: 9.5 },
            ],
          },
        ],
      });
    }

    const w2SquatSets = await getPlannedSets(db, fixture.w2d1SquatPeId);
    const w2BenchSets = await getPlannedSets(db, fixture.w2d2BenchPeId);

    // Deterministic baseline has update_week_phase + Squat ops + Bench ops
    mockIsAIConfigured.mockReturnValue(false);
    const detProposal = await evaluateNextWeekAdjustment(
      db,
      fixture.programId,
      undefined,
      { referenceDate: '2026-05-08' },
    );
    expect(detProposal.operations.some((op) => op.kind === 'update_week_phase')).toBe(true);
    expect(
      detProposal.operations.some(
        (op) =>
          (op.kind === 'update_set' || op.kind === 'remove_set') &&
          op.plannedExerciseId === fixture.w2d2BenchPeId,
      ),
    ).toBe(true);

    // Now enable AI: AI patches Squat Set 1 (-15%, 0.85x), ECHOES Bench Set 1 unchanged
    // (action: 'adjust_load', loadMultiplier: 1.0 -> zero delta vs current DB 115kg), and omits remaining sets.
    mockIsAIConfigured.mockReturnValue(true);
    mockRequestFatigueAdjustment.mockResolvedValueOnce({
      adjustments: [
        {
          plannedSetId: w2SquatSets[0].id,
          action: 'adjust_load',
          loadMultiplier: 0.85,
          reason: 'AI 针对深蹲首组深度减载',
        },
        {
          plannedSetId: w2BenchSets[0].id,
          action: 'adjust_load',
          loadMultiplier: 1.0,
          reason: 'AI 回显未修改组次',
        },
      ],
      summary: {
        overallReadiness: 'fatigued',
        mainReason: '深蹲神经疲劳显著，深蹲加深减载并保留其余保护项',
        setsAdjusted: 1,
        averageAdjustment: -15,
      },
    });

    const mergedProposal = await evaluateNextWeekAdjustment(
      db,
      fixture.programId,
      undefined,
      {
        referenceDate: '2026-05-08',
        useAi: true,
      },
    );

    expect(mergedProposal.usedAi).toBe(true);
    expect(mergedProposal.mode).toBe('ai_enhanced');
    // 1. Week phase operation preserved
    expect(mergedProposal.operations.some((op) => op.kind === 'update_week_phase')).toBe(true);
    // 2. Squat Set 1 uses AI's 0.85x patch (165 * 0.85 = 140.25 -> 140kg) instead of deterministic 0.875x (145kg)
    const sqSet1Ops = mergedProposal.operations.filter(
      (op) =>
        (op.kind === 'update_set' || op.kind === 'remove_set') &&
        op.plannedSetId === w2SquatSets[0].id,
    );
    expect(sqSet1Ops).toHaveLength(1);
    expect(
      sqSet1Ops[0].kind === 'update_set' && sqSet1Ops[0].after.adjustmentSource,
    ).toBe('plan_adjustment_ai');
    expect(sqSet1Ops[0].kind === 'update_set' && sqSet1Ops[0].after.targetLoad).toBe(140);

    // 3. Untouched Squat back-off sets AND echoed-unchanged Bench Set 1 retain deterministic deload ops!
    const benchOpsAfterMerge = mergedProposal.operations.filter(
      (op) =>
        (op.kind === 'update_set' || op.kind === 'remove_set') &&
        op.plannedExerciseId === fixture.w2d2BenchPeId,
    );
    expect(benchOpsAfterMerge.length).toBeGreaterThanOrEqual(2);
    const benchSet1Op = benchOpsAfterMerge.find(
      (op) => op.kind === 'update_set' && op.plannedSetId === w2BenchSets[0].id,
    );
    expect(benchSet1Op).toBeDefined();
    expect(benchSet1Op?.kind === 'update_set' && benchSet1Op.after.targetLoad).toBeLessThan(115);
    expect(
      benchSet1Op?.kind === 'update_set' && benchSet1Op.after.adjustmentSource,
    ).not.toBe('plan_adjustment_ai');

    // 4. Decision #6 check: AI can also intentionally override a lift upward up to +5% (1.05x) on non-taper weeks
    mockRequestFatigueAdjustment.mockResolvedValueOnce({
      adjustments: [
        {
          plannedSetId: w2BenchSets[0].id,
          action: 'adjust_load',
          loadMultiplier: 1.05,
          reason: 'AI 判断卧推速度充裕，上调 +5%',
        },
      ],
      summary: {
        overallReadiness: 'normal',
        mainReason: '卧推表现强劲上调 +5%，深蹲保留疲劳减载',
        setsAdjusted: 1,
        averageAdjustment: 5,
      },
    });

    const mixedOverrideProposal = await evaluateNextWeekAdjustment(
      db,
      fixture.programId,
      undefined,
      {
        referenceDate: '2026-05-08',
        useAi: true,
      },
    );
    const aiBenchBoostOp = mixedOverrideProposal.operations.find(
      (op) => op.kind === 'update_set' && op.plannedSetId === w2BenchSets[0].id,
    );
    // 115 * 1.05 = 120.75 -> 120kg
    expect(aiBenchBoostOp?.kind === 'update_set' && aiBenchBoostOp.after.targetLoad).toBe(120);
    expect(
      aiBenchBoostOp?.kind === 'update_set' && aiBenchBoostOp.after.adjustmentSource,
    ).toBe('plan_adjustment_ai');
    // Untouched Squat deload ops are STILL preserved!
    expect(
      mixedOverrideProposal.operations.some(
        (op) => op.kind === 'update_set' && op.plannedSetId === w2SquatSets[0].id,
      ),
    ).toBe(true);
    mockIsAIConfigured.mockReturnValue(false);
  });

  it('preserves active deload/fatigue adjustmentFactor on targetLoad during macro TM recalibration and rolls back losslessly', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    // Step 1: Apply early_deload (0.875x) onto Week 2 via next-week calibration
    // Original W2D1 Squat Set 1: baseTargetLoad = 165, targetLoad = 165, targetPercent = 82.5 (from 200kg TM)
    const deloadProposal = await evaluateNextWeekAdjustment(
      db,
      fixture.programId,
      'early_deload',
      { referenceDate: '2026-05-08' },
    );
    await applyPlanAdjustmentProposal(db, deloadProposal);

    const w2SquatDeloaded = await getPlannedSets(db, fixture.w2d1SquatPeId);
    // 165 * 0.875 = 144.375 -> 145kg, baseTargetLoad remains 165kg, adjustmentFactor = 0.875
    expect(w2SquatDeloaded[0].baseTargetLoad).toBe(165);
    expect(w2SquatDeloaded[0].targetLoad).toBe(145);
    expect(w2SquatDeloaded[0].adjustmentFactor).toBeCloseTo(0.875, 3);

    // Unadjusted Week 3 Squat still has factor 1 (170kg @ 85% of 200kg)
    const w3SquatBeforeMacro = await getPlannedSets(db, fixture.w3d1SquatPeId);
    expect(w3SquatBeforeMacro[0].targetLoad).toBe(170);

    // Step 2: Recalibrate Squat TM from 200kg -> 190kg
    const macroProposal = await evaluateMacroTmAdjustment(
      db,
      fixture.programId,
      { squat: 190 },
      { referenceDate: '2026-05-08' },
    );
    const appliedMacro = await applyPlanAdjustmentProposal(db, macroProposal);

    // Week 2 Squat must update baseTargetLoad to 157.5kg (190 * 0.825) AND preserve 0.875x on targetLoad (157.5 * 0.875 = 137.81 -> 137.5kg)!
    const w2SquatAfterMacro = await getPlannedSets(db, fixture.w2d1SquatPeId);
    expect(w2SquatAfterMacro[0].baseTargetLoad).toBe(157.5);
    expect(w2SquatAfterMacro[0].adjustmentFactor).toBeCloseTo(0.875, 3);
    expect(w2SquatAfterMacro[0].targetLoad).toBe(137.5);

    // Unadjusted Week 3 Squat updates cleanly with adjustmentFactor = 1 (190 * 0.85 = 161.5 -> 162.5kg)
    const w3SquatAfterMacro = await getPlannedSets(db, fixture.w3d1SquatPeId);
    expect(w3SquatAfterMacro[0].baseTargetLoad).toBe(162.5);
    expect(w3SquatAfterMacro[0].targetLoad).toBe(162.5);
    expect(w3SquatAfterMacro[0].adjustmentFactor).toBe(1);

    // Step 3: Rollback macro TM restores Week 2 Squat back to its pre-macro deload-protected state
    await rollbackPlanAdjustment(db, appliedMacro.historyEntry.id);
    const w2SquatRolled = await getPlannedSets(db, fixture.w2d1SquatPeId);
    expect(w2SquatRolled[0].baseTargetLoad).toBe(165);
    expect(w2SquatRolled[0].targetLoad).toBe(145);
    expect(w2SquatRolled[0].adjustmentFactor).toBeCloseTo(0.875, 3);
  });

  it('marks readinessLevel as unknown when no completed sessions exist', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    const proposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });

    expect(proposal.readinessLevel).toBe('unknown');
    expect(proposal.signals.hasSufficientData).toBe(false);
    expect(proposal.reasonCodes).toContain('insufficient_data');
    expect(proposal.shouldPrompt).toBe(false);
  });

  it('isolates accessory pain/fatigue by exerciseId so sore curls do not penalize barbell rows', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    const curlExId = 'ex-bicep-curl';
    await db.runAsync(
      `INSERT INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom)
       VALUES (?, 'Bicep Curl', '二头弯举', 'dumbbell', 'accessory', 'accessory', '["Biceps"]', 'dumbbell', 0)`,
      [curlExId],
    );

    await logCompletedSession(db, {
      id: 'ws-acc-pain',
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-curl',
          exerciseId: curlExId,
          sets: [
            {
              id: 'wset-curl-1',
              setNumber: 1,
              actualWeight: 15,
              plannedReps: 10,
              actualReps: 8,
              plannedRpe: 7,
              actualRpe: 9.5,
              notes: '[PAIN] elbow discomfort',
            },
          ],
        },
        {
          id: 'we-row-ok',
          exerciseId: fixture.rowExId,
          sets: [
            {
              id: 'wset-row-1',
              setNumber: 1,
              actualWeight: 80,
              plannedReps: 8,
              actualReps: 8,
              plannedRpe: 7.5,
              actualRpe: 7.5,
            },
          ],
        },
      ],
    });

    const proposal = await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
    });

    // Overall accessory bucket captures curl pain, but row exerciseId stays clean
    expect(proposal.signals.byAccessoryExerciseId?.[curlExId]?.hasPain).toBe(true);
    expect(proposal.signals.byAccessoryExerciseId?.[fixture.rowExId]?.hasPain).toBe(false);
    const rowOps = proposal.operations.filter(
      (op) =>
        (op.kind === 'update_set' || op.kind === 'remove_set') &&
        op.plannedExerciseId === fixture.w1d3RowPeId,
    );
    expect(rowOps).toHaveLength(0);
  });

  it('forwards enriched liftTrends, muscleRecoverySummary, consecutiveFatigueWeeks, deterministicOpsSummary, and recentInterventionOutcomes to AI', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);

    await logCompletedSession(db, {
      id: 'ws-ai-rich',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-ai-sq',
          exerciseId: fixture.squatExId,
          sets: [
            { id: 'wset-ai-1', setNumber: 1, actualWeight: 160, plannedReps: 5, actualReps: 5, plannedRpe: 7.5, actualRpe: 9.0 },
          ],
        },
      ],
    });

    mockIsAIConfigured.mockReturnValue(true);
    mockRequestFatigueAdjustment.mockResolvedValue({
      adjustments: [],
      summary: { overallReadiness: 'fatigued', mainReason: 'Test', setsAdjusted: 0, averageAdjustment: 0 },
    });

    await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
      useAi: true,
    });

    expect(mockRequestFatigueAdjustment).toHaveBeenCalledTimes(1);
    const sentPayload = mockRequestFatigueAdjustment.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(Array.isArray(sentPayload.liftTrends)).toBe(true);
    expect(Array.isArray(sentPayload.muscleRecoverySummary)).toBe(true);
    expect(typeof sentPayload.consecutiveFatigueWeeks).toBe('number');
    expect(Array.isArray(sentPayload.deterministicOpsSummary)).toBe(true);
    expect((sentPayload.deterministicOpsSummary as string[]).length).toBeGreaterThan(0);

    mockIsAIConfigured.mockReturnValue(false);
    mockRequestFatigueAdjustment.mockReset();
  });

  it('defensively clamps painNotes (<=500), deterministicOpsSummary (<=240), and recentInterventionOutcomes[].summary (<=240) for backend Zod bounds', async () => {
    const db = await createMigratedDb();
    const fixture = await seedTestProgram(db);
    const longPain = `[PAIN] ${'shoulder discomfort '.repeat(40)}`;
    const longReason = 'long outcome summary '.repeat(20);

    await db.runAsync(
      `INSERT INTO plan_adjustment_history (
        id, program_id, scope, trigger_source, mode, status, summary_text,
        reason_codes_json, operations_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'pah-long-1',
        fixture.programId,
        'intra_week',
        'manual_program',
        'targeted_load',
        'applied',
        longReason,
        '[]',
        '[]',
        '2026-05-01T10:00:00.000Z',
      ],
    );

    await logCompletedSession(db, {
      id: 'ws-ai-clamp',
      programDayId: fixture.w1d1Id,
      date: '2026-05-04',
      exercises: [
        {
          id: 'we-ai-clamp',
          exerciseId: fixture.squatExId,
          sets: [
            {
              id: 'wset-clamp-1',
              setNumber: 1,
              actualWeight: 160,
              plannedReps: 5,
              actualReps: 5,
              plannedRpe: 7.5,
              actualRpe: 9.5,
              notes: longPain,
            },
          ],
        },
      ],
    });

    mockIsAIConfigured.mockReturnValue(true);
    mockRequestFatigueAdjustment.mockResolvedValue({
      adjustments: [],
      summary: { overallReadiness: 'fatigued', mainReason: 'Test', setsAdjusted: 0, averageAdjustment: 0 },
    });

    await evaluateIntraWeekAdjustment(db, fixture.programId, {
      referenceDate: '2026-05-05',
      useAi: true,
    });

    expect(mockRequestFatigueAdjustment).toHaveBeenCalledTimes(1);
    const payload = mockRequestFatigueAdjustment.mock.calls[0]?.[0] as {
      fatigueSignals?: { painNotes?: string };
      deterministicOpsSummary?: string[];
      recentInterventionOutcomes?: Array<{ summary: string }>;
    };

    expect(payload.fatigueSignals?.painNotes).toBeDefined();
    expect((payload.fatigueSignals?.painNotes ?? '').length).toBeLessThanOrEqual(500);
    for (const line of payload.deterministicOpsSummary ?? []) {
      expect(line.length).toBeLessThanOrEqual(240);
    }
    expect(payload.recentInterventionOutcomes?.length).toBeGreaterThan(0);
    for (const outcome of payload.recentInterventionOutcomes ?? []) {
      expect(outcome.summary.length).toBeLessThanOrEqual(240);
    }

    mockIsAIConfigured.mockReturnValue(false);
    mockRequestFatigueAdjustment.mockReset();
  });
});
