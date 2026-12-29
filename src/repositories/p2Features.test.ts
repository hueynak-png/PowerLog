import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs from 'sql.js';

import { createTables } from '@/src/db/schema';
import { seedExercises } from '@/src/db/seedExercises';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  addWorkoutExercise,
  addWorkoutSet,
  completeWorkoutSession,
  copyWorkoutToDate,
  createWorkoutSession,
  getSessionSets,
  getWorkoutExercises,
  getWorkoutSession,
} from '@/src/repositories/workoutRepository';

async function createMemoryDb(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const normalizeParams = (params: unknown[] = []) =>
    params.map((p) => (p === undefined ? null : p)) as never;

  const db: PowerLogDatabase = {
    execAsync: async (sql) => {
      rawDb.exec(sql);
    },
    runAsync: async (sql, params = []) => {
      rawDb.run(sql, normalizeParams(params));
      const res = rawDb.exec('SELECT last_insert_rowid() AS id, changes() AS ch');
      const row = res[0]?.values[0] ?? [0, 0];
      return { lastInsertRowId: Number(row[0]), changes: Number(row[1]) };
    },
    getFirstAsync: async <T,>(sql: string, params: unknown[] = []) => {
      const stmt = rawDb.prepare(sql);
      stmt.bind(normalizeParams(params));
      const hasRow = stmt.step();
      const row = hasRow ? (stmt.getAsObject() as T) : null;
      stmt.free();
      return row;
    },
    getAllAsync: async <T,>(sql: string, params: unknown[] = []) => {
      const stmt = rawDb.prepare(sql);
      stmt.bind(normalizeParams(params));
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      stmt.free();
      return rows;
    },
    withBatchAsync: async <T,>(fn: () => Promise<T>) => fn(),
  };

  await createTables(db);
  await seedExercises(db);
  return db;
}

describe('P2-3 repository features (copyWorkoutToDate)', () => {
  it('clones session, exercises, and sets onto targetDate with fresh IDs and resets completion/actuals', async () => {
    const db = await createMemoryDb();
    const squat = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM exercises WHERE lift_family = 'squat' AND role = 'competition' LIMIT 1",
    );
    const bench = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM exercises WHERE lift_family = 'bench' AND role = 'competition' LIMIT 1",
    );
    expect(squat?.id).toBeTruthy();
    expect(bench?.id).toBeTruthy();

    const sourceSession = await createWorkoutSession(db, {
      programDayId: 'prog-day-1',
      date: '2026-12-20',
      startedAt: '2026-12-20T09:00:00.000Z',
      notes: 'Solid squat day',
      aiSummaryStatus: 'generated',
      aiSummaryJson: '{"verdict":"Great"}',
    });

    const ex1 = await addWorkoutExercise(db, {
      workoutSessionId: sourceSession.id,
      exerciseId: squat!.id,
      plannedExerciseId: 'pe-1',
      orderIndex: 0,
      notes: 'Beltless',
    });
    const ex2 = await addWorkoutExercise(db, {
      workoutSessionId: sourceSession.id,
      exerciseId: bench!.id,
      orderIndex: 1,
    });

    const s1Set1 = await addWorkoutSet(db, {
      workoutExerciseId: ex1.id,
      setNumber: 1,
      setLabel: 'Warm-up',
      plannedWeight: 60,
      actualWeight: 60,
      plannedReps: 5,
      actualReps: 5,
      completed: true,
      isWarmup: true,
    });
    const s1Set2 = await addWorkoutSet(db, {
      workoutExerciseId: ex1.id,
      setNumber: 2,
      plannedWeight: 140,
      actualWeight: 145,
      plannedReps: 5,
      actualReps: 6,
      plannedRpe: 8,
      actualRpe: 8.5,
      plannedRepRange: '4-6',
      plannedPercent: 80,
      completed: true,
      isWarmup: false,
      notes: 'Moved fast',
    });
    const s2Set1 = await addWorkoutSet(db, {
      workoutExerciseId: ex2.id,
      setNumber: 1,
      plannedWeight: 95,
      plannedReps: 5,
      plannedRpe: 7.5,
      completed: false,
      isWarmup: false,
    });

    await completeWorkoutSession(
      db,
      sourceSession.id,
      '2026-12-20T10:15:00.000Z',
      4500,
      0.85,
      1170,
    );

    const copied = await copyWorkoutToDate(db, sourceSession.id, '2026-12-28');

    expect(copied.id).not.toBe(sourceSession.id);
    expect(copied.date).toBe('2026-12-28');
    expect(copied.programDayId).toBe('prog-day-1');
    expect(copied.notes).toBe('Solid squat day');
    expect(copied.endedAt).toBeUndefined();
    expect(copied.durationSeconds).toBeUndefined();
    expect(copied.totalVolume).toBe(0);
    expect(copied.aiSummaryStatus).toBe('not_requested');
    expect(copied.aiSummaryJson).toBeUndefined();

    const copiedExercises = await getWorkoutExercises(db, copied.id);
    expect(copiedExercises).toHaveLength(2);
    expect(copiedExercises.map((e) => e.id)).not.toContain(ex1.id);
    expect(copiedExercises.map((e) => e.id)).not.toContain(ex2.id);
    expect(copiedExercises[0].exerciseId).toBe(squat!.id);
    expect(copiedExercises[0].plannedExerciseId).toBe('pe-1');
    expect(copiedExercises[0].orderIndex).toBe(0);
    expect(copiedExercises[0].notes).toBe('Beltless');
    expect(copiedExercises[1].exerciseId).toBe(bench!.id);
    expect(copiedExercises[1].orderIndex).toBe(1);

    const copiedSets = await getSessionSets(db, copied.id);
    expect(copiedSets).toHaveLength(3);
    expect(copiedSets.map((s) => s.id)).not.toContain(s1Set1.id);
    expect(copiedSets.map((s) => s.id)).not.toContain(s1Set2.id);
    expect(copiedSets.map((s) => s.id)).not.toContain(s2Set1.id);

    // Warm-up set cloned accurately
    expect(copiedSets[0].workoutExerciseId).toBe(copiedExercises[0].id);
    expect(copiedSets[0].setNumber).toBe(1);
    expect(copiedSets[0].isWarmup).toBe(true);
    expect(copiedSets[0].setLabel).toBe('Warm-up');
    expect(copiedSets[0].plannedWeight).toBe(60);
    expect(copiedSets[0].plannedReps).toBe(5);
    expect(copiedSets[0].actualWeight).toBeUndefined();
    expect(copiedSets[0].actualReps).toBeUndefined();
    expect(copiedSets[0].completed).toBe(false);

    // Working set converts actuals -> planned and resets actuals & completion
    expect(copiedSets[1].workoutExerciseId).toBe(copiedExercises[0].id);
    expect(copiedSets[1].setNumber).toBe(2);
    expect(copiedSets[1].plannedWeight).toBe(145);
    expect(copiedSets[1].plannedReps).toBe(6);
    expect(copiedSets[1].plannedRpe).toBe(8.5);
    expect(copiedSets[1].plannedRepRange).toBe('4-6');
    expect(copiedSets[1].plannedPercent).toBe(80);
    expect(copiedSets[1].notes).toBe('Moved fast');
    expect(copiedSets[1].actualWeight).toBeUndefined();
    expect(copiedSets[1].actualReps).toBeUndefined();
    expect(copiedSets[1].actualRpe).toBeUndefined();
    expect(copiedSets[1].completed).toBe(false);
    expect(copiedSets[1].isWarmup).toBe(false);

    // Set without actuals preserves original planned fields
    expect(copiedSets[2].workoutExerciseId).toBe(copiedExercises[1].id);
    expect(copiedSets[2].plannedWeight).toBe(95);
    expect(copiedSets[2].plannedReps).toBe(5);
    expect(copiedSets[2].plannedRpe).toBe(7.5);
    expect(copiedSets[2].actualWeight).toBeUndefined();
    expect(copiedSets[2].completed).toBe(false);
  });

  it('leaves the original completed session and sets completely untouched', async () => {
    const db = await createMemoryDb();
    const squat = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM exercises WHERE lift_family = 'squat' AND role = 'competition' LIMIT 1",
    );

    const sourceSession = await createWorkoutSession(db, {
      date: '2026-12-18',
      startedAt: '2026-12-18T08:00:00.000Z',
      notes: 'Heavy singles',
      aiSummaryStatus: 'generated',
      aiSummaryJson: '{"ok":true}',
    });
    const ex = await addWorkoutExercise(db, {
      workoutSessionId: sourceSession.id,
      exerciseId: squat!.id,
      orderIndex: 0,
    });
    await addWorkoutSet(db, {
      workoutExerciseId: ex.id,
      setNumber: 1,
      plannedWeight: 170,
      actualWeight: 175,
      plannedReps: 1,
      actualReps: 1,
      plannedRpe: 8,
      actualRpe: 8.5,
      completed: true,
      isWarmup: false,
    });
    await completeWorkoutSession(db, sourceSession.id, '2026-12-18T09:00:00.000Z', 3600, 1, 175);

    await copyWorkoutToDate(db, sourceSession.id, '2026-12-28');

    const originalAfter = await getWorkoutSession(db, sourceSession.id);
    expect(originalAfter?.date).toBe('2026-12-18');
    expect(originalAfter?.endedAt).toBe('2026-12-18T09:00:00.000Z');
    expect(originalAfter?.durationSeconds).toBe(3600);
    expect(originalAfter?.totalVolume).toBe(175);
    expect(originalAfter?.aiSummaryStatus).toBe('generated');
    expect(originalAfter?.aiSummaryJson).toBe('{"ok":true}');

    const originalExercises = await getWorkoutExercises(db, sourceSession.id);
    expect(originalExercises).toHaveLength(1);
    const originalSets = await getSessionSets(db, sourceSession.id);
    expect(originalSets).toHaveLength(1);
    expect(originalSets[0].actualWeight).toBe(175);
    expect(originalSets[0].actualReps).toBe(1);
    expect(originalSets[0].actualRpe).toBe(8.5);
    expect(originalSets[0].completed).toBe(true);
  });

  it('rejects cleanly when sourceSessionId does not exist', async () => {
    const db = await createMemoryDb();

    await expect(
      copyWorkoutToDate(db, 'non-existent-session-id', '2026-12-28'),
    ).rejects.toThrow('Workout session not found: non-existent-session-id');
  });
});
