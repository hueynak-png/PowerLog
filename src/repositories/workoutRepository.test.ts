import type { Database as SqlJsDatabase, SqlJsStatic } from 'sql.js';

import { createTables } from '@/src/db/schema';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  getRecentExerciseHistory,
  getWorkoutExercises,
  updateWorkoutExerciseOrder,
} from '@/src/repositories/workoutRepository';

// sql.js ships an asm.js build without dedicated type declarations.
// eslint-disable-next-line
const initSqlJs = require('sql.js/dist/sql-asm.js') as () => Promise<SqlJsStatic>;

type BindParam = string | number | null | Uint8Array;

let SQL: SqlJsStatic;
let activeClose: (() => void) | null = null;

beforeAll(async () => {
  SQL = await initSqlJs();
});

afterEach(() => {
  activeClose?.();
  activeClose = null;
});

const createTestDatabase = async (): Promise<PowerLogDatabase> => {
  const sqlite: SqlJsDatabase = new SQL.Database();

  activeClose = () => {
    sqlite.close();
  };

  const execAsync = async (sql: string): Promise<void> => {
    sqlite.exec(sql);
  };

  const runAsync = async (sql: string, params: unknown[] = []): Promise<void> => {
    if (params.length > 0) {
      sqlite.run(sql, params as BindParam[]);
    } else {
      sqlite.run(sql);
    }
  };

  const getFirstAsync = async <T>(sql: string, params: unknown[] = []): Promise<T | null> => {
    const statement = sqlite.prepare(sql);

    try {
      if (params.length > 0) {
        statement.bind(params as BindParam[]);
      }

      if (!statement.step()) {
        return null;
      }

      return statement.getAsObject() as unknown as T;
    } finally {
      statement.free();
    }
  };

  const getAllAsync = async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
    const statement = sqlite.prepare(sql);

    try {
      if (params.length > 0) {
        statement.bind(params as BindParam[]);
      }

      const rows: T[] = [];

      while (statement.step()) {
        rows.push(statement.getAsObject() as unknown as T);
      }

      return rows;
    } finally {
      statement.free();
    }
  };

  const database = {
    execAsync,
    runAsync,
    getFirstAsync,
    getAllAsync,
  } as unknown as PowerLogDatabase;

  await createTables(database);

  return database;
};

const insertExercise = async (
  db: PowerLogDatabase,
  id: string,
  nameEn: string,
  nameZh: string,
): Promise<void> => {
  await db.runAsync(
    `INSERT INTO exercises (
      id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, nameEn, nameZh, 'compound', 'squat', 'primary', '["quads","glutes"]', 'barbell', 0],
  );
};

const insertSession = async (
  db: PowerLogDatabase,
  id: string,
  date: string,
  startedAt: string,
): Promise<void> => {
  await db.runAsync(
    `INSERT INTO workout_sessions (id, date, started_at, ai_summary_status) VALUES (?, ?, ?, ?)`,
    [id, date, startedAt, 'not_requested'],
  );
};

describe('getRecentExerciseHistory', () => {
  it('仅统计已完成工作组，正确选出重量最高的 TOP 组与 RPE 均值', async () => {
    const db = await createTestDatabase();

    await insertExercise(db, 'squat', 'Back Squat', '深蹲');
    await insertSession(db, 'session-history', '2024-01-10', '2024-01-10T09:00:00');
    await db.runAsync(
      `INSERT INTO workout_exercises (id, workout_session_id, exercise_id, order_index)
       VALUES (?, ?, ?, ?)`,
      ['we-1', 'session-history', 'squat', 0],
    );

    const sets: Array<{
      id: string;
      setNumber: number;
      weight: number;
      reps: number;
      rpe: number | null;
      completed: number;
      isWarmup: number;
    }> = [
      { id: 'set-warmup', setNumber: 1, weight: 60, reps: 8, rpe: null, completed: 1, isWarmup: 1 },
      { id: 'set-1', setNumber: 2, weight: 140, reps: 3, rpe: 8.5, completed: 1, isWarmup: 0 },
      { id: 'set-2', setNumber: 3, weight: 100, reps: 10, rpe: 7.5, completed: 1, isWarmup: 0 },
      { id: 'set-3', setNumber: 4, weight: 160, reps: 1, rpe: 9.5, completed: 0, isWarmup: 0 },
    ];

    for (const set of sets) {
      await db.runAsync(
        `INSERT INTO workout_sets (
          id, workout_exercise_id, set_number, actual_weight, actual_reps, actual_rpe, completed, is_warmup
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [set.id, 'we-1', set.setNumber, set.weight, set.reps, set.rpe, set.completed, set.isWarmup],
      );
    }

    const history = await getRecentExerciseHistory(db, 'squat', 'current-session-id', 3);

    expect(history).toHaveLength(1);
    expect(history[0]?.topWeight).toBe(140);
    expect(history[0]?.topReps).toBe(3);
    expect(history[0]?.avgRpe).toBe(8);
    expect(history[0]?.setsCompleted).toBe(2);
    expect(history[0]?.setsTotal).toBe(3);
  });
});

describe('updateWorkoutExerciseOrder', () => {
  it('按传入顺序持久化 order_index 并能在查询时按序返回', async () => {
    const db = await createTestDatabase();

    await insertExercise(db, 'squat', 'Back Squat', '深蹲');
    await insertSession(db, 'session-reorder', '2024-01-11', '2024-01-11T09:00:00');

    const initialOrder: Array<{ id: string; orderIndex: number }> = [
      { id: 'id1', orderIndex: 0 },
      { id: 'id2', orderIndex: 1 },
      { id: 'id3', orderIndex: 2 },
    ];

    for (const entry of initialOrder) {
      await db.runAsync(
        `INSERT INTO workout_exercises (id, workout_session_id, exercise_id, order_index)
         VALUES (?, ?, ?, ?)`,
        [entry.id, 'session-reorder', 'squat', entry.orderIndex],
      );
    }

    await updateWorkoutExerciseOrder(db, ['id3', 'id1', 'id2']);

    const exercises = await getWorkoutExercises(db, 'session-reorder');

    expect(exercises.map((exercise) => exercise.id)).toEqual(['id3', 'id1', 'id2']);
    expect(exercises.map((exercise) => exercise.orderIndex)).toEqual([0, 1, 2]);
  });
});
