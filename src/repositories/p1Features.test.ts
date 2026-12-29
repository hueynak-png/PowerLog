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
  getExerciseBestBeforeSession,
  getPersonalRecords,
} from '@/src/repositories/analyticsRepository';
import {
  cloneProgram,
  loadFullProgramTree,
  saveManualProgramTree,
} from '@/src/repositories/programRepository';
import {
  addWorkoutExercise,
  addWorkoutSet,
  createWorkoutSession,
} from '@/src/repositories/workoutRepository';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';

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

describe('P1-3 & P1-4 repository features (PR Wall + Manual Program Editor)', () => {
  it('computes all-time Personal Records and prior-session bests accurately', async () => {
    const db = await createMemoryDb();
    const squat = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM exercises WHERE lift_family = 'squat' AND role = 'competition' LIMIT 1",
    );
    expect(squat?.id).toBeTruthy();

    const s1 = await createWorkoutSession(db, {
      date: '2026-12-01',
      startedAt: '2026-12-01T08:00:00Z',
      aiSummaryStatus: 'not_requested',
    });
    const we1 = await addWorkoutExercise(db, {
      workoutSessionId: s1.id,
      exerciseId: squat!.id,
      orderIndex: 0,
    });
    // Warmup set should be ignored
    await addWorkoutSet(db, {
      workoutExerciseId: we1.id,
      setNumber: 1,
      actualWeight: 200,
      actualReps: 1,
      completed: true,
      isWarmup: true,
    });
    await addWorkoutSet(db, {
      workoutExerciseId: we1.id,
      setNumber: 2,
      actualWeight: 150,
      actualReps: 5,
      actualRpe: 8,
      completed: true,
      isWarmup: false,
    });

    const s2 = await createWorkoutSession(db, {
      date: '2026-12-10',
      startedAt: '2026-12-10T08:00:00Z',
      aiSummaryStatus: 'not_requested',
    });
    const we2 = await addWorkoutExercise(db, {
      workoutSessionId: s2.id,
      exerciseId: squat!.id,
      orderIndex: 0,
    });
    await addWorkoutSet(db, {
      workoutExerciseId: we2.id,
      setNumber: 1,
      actualWeight: 165,
      actualReps: 3,
      actualRpe: 9,
      completed: true,
      isWarmup: false,
    });

    const prs = await getPersonalRecords(db, 10);
    expect(prs).toHaveLength(1);
    expect(prs[0].bestWeight).toBe(165);
    expect(prs[0].bestWeightReps).toBe(3);
    expect(prs[0].bestE1rm).toBeGreaterThan(170);

    // Excluding s2 should return s1's 150kg baseline
    const prior = await getExerciseBestBeforeSession(db, [squat!.id], s2.id);
    expect(prior[squat!.id]?.bestWeight).toBe(150);
  });

  it('creates, edits (preserving scheduled dates), and clones manual programs atomically', async () => {
    const db = await createMemoryDb();
    const squat = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM exercises WHERE lift_family = 'squat' AND role = 'competition' LIMIT 1",
    );
    const bench = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM exercises WHERE lift_family = 'bench' AND role = 'competition' LIMIT 1",
    );

    const created = await saveManualProgramTree(db, {
      name: 'My 2-Week Block',
      type: 'custom',
      goal: 'strength',
      description: 'Initial block',
      includesDeload: false,
      weeks: [
        {
          weekNumber: 1,
          phase: 'accumulation',
          days: [
            {
              dayNumber: 1,
              title: 'Squat Focus',
              scheduledDate: '2026-12-29',
              exercises: [
                {
                  exerciseId: squat!.id,
                  orderIndex: 0,
                  targetSets: 4,
                  targetReps: 5,
                  targetLoad: 140,
                  targetRpe: 8,
                },
              ],
            },
          ],
        },
      ],
    });

    const loaded = await loadFullProgramTree(db, created.id);
    expect(loaded?.name).toBe('My 2-Week Block');
    expect(loaded?.weeks).toHaveLength(1);
    expect(loaded?.weeks[0].days[0].scheduledDate).toBe('2026-12-29');
    expect(loaded?.weeks[0].days[0].exercises[0].targetLoad).toBe(140);

    // Edit in-place: rename + add Bench Press + add Week 2 Deload, verify scheduledDate preserved!
    await saveManualProgramTree(db, {
      ...loaded!,
      name: 'My 2-Week Block v2',
      weeks: [
        {
          ...loaded!.weeks[0],
          days: [
            {
              ...loaded!.weeks[0].days[0],
              exercises: [
                ...loaded!.weeks[0].days[0].exercises,
                {
                  exerciseId: bench!.id,
                  orderIndex: 1,
                  targetSets: 3,
                  targetReps: 6,
                  targetLoad: 95,
                  targetRpe: 7.5,
                },
              ],
            },
          ],
        },
        {
          weekNumber: 2,
          phase: 'deload',
          days: [
            {
              dayNumber: 1,
              title: 'Deload Squat',
              exercises: [
                {
                  exerciseId: squat!.id,
                  orderIndex: 0,
                  targetSets: 2,
                  targetReps: 5,
                  targetLoad: 110,
                },
              ],
            },
          ],
        },
      ],
    });

    const updated = await loadFullProgramTree(db, created.id);
    expect(updated?.name).toBe('My 2-Week Block v2');
    expect(updated?.includesDeload).toBe(true);
    expect(updated?.weeks).toHaveLength(2);
    expect(updated?.weeks[0].days[0].scheduledDate).toBe('2026-12-29');
    expect(updated?.weeks[0].days[0].exercises).toHaveLength(2);

    // Deep clone
    const cloned = await cloneProgram(db, created.id, 'Cloned Block');
    expect(cloned.id).not.toBe(created.id);
    expect(cloned.name).toBe('Cloned Block');
    const clonedTree = await loadFullProgramTree(db, cloned.id);
    expect(clonedTree?.weeks).toHaveLength(2);
    expect(clonedTree?.weeks[0].days[0].exercises).toHaveLength(2);
  });

  it('inserts warm-up ramp sets ahead of working sets and renumbers sequentially', async () => {
    const db = await createMemoryDb();
    const squat = await db.getFirstAsync<{ id: string }>(
      "SELECT id FROM exercises WHERE lift_family = 'squat' AND role = 'competition' LIMIT 1",
    );

    await useActiveWorkoutStore.getState().startWorkout(db, '2026-12-28');
    await useActiveWorkoutStore.getState().addExercise(db, squat!.id);

    const ex = useActiveWorkoutStore.getState().exercises[0];
    await useActiveWorkoutStore.getState().updateSet(db, ex.sets[0].id, {
      plannedWeight: 140,
      plannedReps: 5,
    });

    const inserted = await useActiveWorkoutStore.getState().addWarmupSets(db, ex.id, [
      { weightKg: 20, reps: 8 },
      { weightKg: 62.5, reps: 5 },
      { weightKg: 100, reps: 2 },
    ]);

    expect(inserted).toBe(3);
    const updatedSets = useActiveWorkoutStore.getState().exercises[0].sets;
    expect(updatedSets).toHaveLength(4);
    expect(updatedSets.map((s) => s.setNumber)).toEqual([1, 2, 3, 4]);
    expect(updatedSets.map((s) => s.isWarmup)).toEqual([true, true, true, false]);
    expect(updatedSets[0].actualWeight).toBe(20);
    expect(updatedSets[3].plannedWeight).toBe(140);

    // Clean up store state
    await useActiveWorkoutStore.getState().discardWorkout(db);
  });
});
