import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';

import type { AiSummaryStatus, WorkoutExercise, WorkoutSession, WorkoutSet } from '@/src/domain/types';
import generateId from '@/src/lib/uuid';

interface WorkoutSessionRow {
  id: string;
  program_day_id: string | null;
  date: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  completion_rate: number | null;
  total_volume: number | null;
  notes: string | null;
  ai_summary_status: AiSummaryStatus;
  ai_summary_json: string | null;
}

interface WorkoutExerciseRow {
  id: string;
  workout_session_id: string;
  exercise_id: string;
  planned_exercise_id: string | null;
  order_index: number;
  notes: string | null;
}

interface WorkoutSetRow {
  id: string;
  workout_exercise_id: string;
  set_number: number;
  set_label: string | null;
  planned_weight: number | null;
  actual_weight: number | null;
  planned_reps: number | null;
  actual_reps: number | null;
  planned_rep_range: string | null;
  planned_rpe: number | null;
  actual_rpe: number | null;
  vbt_suggested_rpe?: number | null;
  planned_percent: number | null;
  completed: number;
  is_warmup: number;
  notes: string | null;
}

interface ExerciseHistorySetRow {
  session_id: string;
  date: string;
  session_notes: string | null;
  exercise_name_en: string;
  exercise_name_zh: string;
  exercise_notes: string | null;
  set_id: string;
  set_number: number;
  actual_weight: number | null;
  actual_reps: number | null;
  actual_rpe: number | null;
  completed: number;
}

interface ExerciseHistoryBucket {
  date: string;
  exerciseNameEn: string;
  exerciseNameZh: string;
  sessionNotes: string | null;
  exerciseNotes: string | null;
  sets: ExerciseHistorySetRow[];
}

interface BatchCapableDatabase {
  withBatchAsync?: (task: () => Promise<void>) => Promise<void>;
}

const toOptional = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

const runWithOptionalBatch = async (db: SQLiteDatabase, task: () => Promise<void>): Promise<void> => {
  const batchable = db as unknown as BatchCapableDatabase;

  if (typeof batchable.withBatchAsync === 'function') {
    await batchable.withBatchAsync(task);
    return;
  }

  await task();
};

const compareNullableDesc = (a: number | null, b: number | null): number => {
  if (a === b) {
    return 0;
  }

  if (a === null) {
    return 1;
  }

  if (b === null) {
    return -1;
  }

  return b - a;
};

const toWorkoutSession = (row: WorkoutSessionRow): WorkoutSession => ({
  id: row.id,
  programDayId: toOptional(row.program_day_id),
  date: row.date,
  startedAt: row.started_at,
  endedAt: toOptional(row.ended_at),
  durationSeconds: toOptional(row.duration_seconds),
  completionRate: toOptional(row.completion_rate),
  totalVolume: toOptional(row.total_volume),
  notes: toOptional(row.notes),
  aiSummaryStatus: row.ai_summary_status,
  aiSummaryJson: toOptional(row.ai_summary_json),
});

const toWorkoutExercise = (row: WorkoutExerciseRow): WorkoutExercise => ({
  id: row.id,
  workoutSessionId: row.workout_session_id,
  exerciseId: row.exercise_id,
  plannedExerciseId: toOptional(row.planned_exercise_id),
  orderIndex: row.order_index,
  notes: toOptional(row.notes),
});

const toWorkoutSet = (row: WorkoutSetRow): WorkoutSet => ({
  id: row.id,
  workoutExerciseId: row.workout_exercise_id,
  setNumber: row.set_number,
  setLabel: toOptional(row.set_label),
  plannedWeight: toOptional(row.planned_weight),
  actualWeight: toOptional(row.actual_weight),
  plannedReps: toOptional(row.planned_reps),
  actualReps: toOptional(row.actual_reps),
  plannedRepRange: toOptional(row.planned_rep_range),
  plannedRpe: toOptional(row.planned_rpe),
  actualRpe: toOptional(row.actual_rpe),
  vbtSuggestedRpe: toOptional(row.vbt_suggested_rpe),
  plannedPercent: toOptional(row.planned_percent),
  completed: row.completed === 1,
  isWarmup: row.is_warmup === 1,
  notes: toOptional(row.notes),
});

export const createWorkoutSession = async (
  db: SQLiteDatabase,
  session: Omit<WorkoutSession, 'id'>,
): Promise<WorkoutSession> => {
  const savedSession: WorkoutSession = {
    ...session,
    id: generateId(),
  };

  await db.runAsync(
    `INSERT INTO workout_sessions (
      id,
      program_day_id,
      date,
      started_at,
      ended_at,
      duration_seconds,
      completion_rate,
      total_volume,
      notes,
      ai_summary_status,
      ai_summary_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      savedSession.id,
      savedSession.programDayId ?? null,
      savedSession.date,
      savedSession.startedAt,
      savedSession.endedAt ?? null,
      savedSession.durationSeconds ?? null,
      savedSession.completionRate ?? null,
      savedSession.totalVolume ?? null,
      savedSession.notes ?? null,
      savedSession.aiSummaryStatus,
      savedSession.aiSummaryJson ?? null,
    ],
  );

  return savedSession;
};

export const getWorkoutSession = async (db: SQLiteDatabase, id: string): Promise<WorkoutSession | null> => {
  const row = await db.getFirstAsync<WorkoutSessionRow>('SELECT * FROM workout_sessions WHERE id = ? LIMIT 1', [id]);

  return row ? toWorkoutSession(row) : null;
};

export const getRecentWorkouts = async (db: SQLiteDatabase, limit = 10): Promise<WorkoutSession[]> => {
  const rows = await db.getAllAsync<WorkoutSessionRow>(
    'SELECT * FROM workout_sessions ORDER BY date DESC LIMIT ?',
    [limit],
  );

  return rows.map(toWorkoutSession);
};

export const getRecentExerciseHistory = async (
  db: SQLiteDatabase,
  exerciseId: string,
  excludeSessionId: string,
  limit = 3,
): Promise<Array<{
  date: string;
  exerciseNameEn: string;
  exerciseNameZh: string;
  topWeight?: number;
  topReps?: number;
  avgRpe?: number;
  setsCompleted?: number;
  setsTotal?: number;
  notes?: string;
}>> => {
  const rows = await db.getAllAsync<ExerciseHistorySetRow>(
    `SELECT
      ws.id AS session_id,
      ws.date AS date,
      ws.notes AS session_notes,
      e.name_en AS exercise_name_en,
      e.name_zh AS exercise_name_zh,
      we.notes AS exercise_notes,
      wset.id AS set_id,
      wset.set_number AS set_number,
      wset.actual_weight AS actual_weight,
      wset.actual_reps AS actual_reps,
      wset.actual_rpe AS actual_rpe,
      wset.completed AS completed
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    JOIN exercises e ON e.id = we.exercise_id
    WHERE we.exercise_id = ?
      AND ws.id <> ?
      AND wset.is_warmup = 0
      AND ws.id IN (
        SELECT ws2.id
        FROM workout_sessions ws2
        JOIN workout_exercises we2 ON we2.workout_session_id = ws2.id
        JOIN workout_sets wset2 ON wset2.workout_exercise_id = we2.id
        WHERE we2.exercise_id = ?
          AND ws2.id <> ?
          AND wset2.is_warmup = 0
        GROUP BY ws2.id
        ORDER BY ws2.date DESC, ws2.started_at DESC
        LIMIT ?
      )
    ORDER BY ws.date DESC, ws.started_at DESC, wset.set_number ASC`,
    [exerciseId, excludeSessionId, exerciseId, excludeSessionId, limit],
  );

  const sessions = new Map<string, ExerciseHistoryBucket>();

  for (const row of rows) {
    const existing = sessions.get(row.session_id);

    if (existing) {
      existing.sets.push(row);

      if (!existing.exerciseNotes && row.exercise_notes) {
        existing.exerciseNotes = row.exercise_notes;
      }

      continue;
    }

    sessions.set(row.session_id, {
      date: row.date,
      exerciseNameEn: row.exercise_name_en,
      exerciseNameZh: row.exercise_name_zh,
      sessionNotes: row.session_notes,
      exerciseNotes: row.exercise_notes,
      sets: [row],
    });
  }

  return Array.from(sessions.values()).map((bucket) => {
    const setsTotal = bucket.sets.length;
    const completedSets = bucket.sets.filter((set) => set.completed === 1);
    const setsCompleted = completedSets.length;

    const rpeValues = completedSets
      .map((set) => set.actual_rpe)
      .filter((value): value is number => value !== null && value !== undefined);

    const avgRpe = rpeValues.length > 0
      ? Math.round((rpeValues.reduce((total, value) => total + value, 0) / rpeValues.length) * 10) / 10
      : undefined;

    let candidates = completedSets.filter((set) => set.actual_weight !== null);

    if (candidates.length === 0) {
      candidates = completedSets.filter((set) => set.actual_reps !== null);
    }

    const topSet = [...candidates].sort((a, b) => {
      const weightDiff = compareNullableDesc(a.actual_weight, b.actual_weight);

      if (weightDiff !== 0) {
        return weightDiff;
      }

      const repsDiff = compareNullableDesc(a.actual_reps, b.actual_reps);

      if (repsDiff !== 0) {
        return repsDiff;
      }

      return a.set_number - b.set_number;
    })[0];

    return {
      date: bucket.date,
      exerciseNameEn: bucket.exerciseNameEn,
      exerciseNameZh: bucket.exerciseNameZh,
      topWeight: topSet ? toOptional(topSet.actual_weight) : undefined,
      topReps: topSet ? toOptional(topSet.actual_reps) : undefined,
      avgRpe,
      setsCompleted,
      setsTotal,
      notes: [bucket.sessionNotes, bucket.exerciseNotes].filter(Boolean).join('；') || undefined,
    };
  });
};

export const updateWorkoutSession = async (
  db: SQLiteDatabase,
  id: string,
  updates: Partial<WorkoutSession>,
): Promise<void> => {
  const existing = await getWorkoutSession(db, id);

  if (!existing) {
    return;
  }

  const next: WorkoutSession = { ...existing, ...updates, id };

  await db.runAsync(
    `UPDATE workout_sessions SET
      program_day_id = ?,
      date = ?,
      started_at = ?,
      ended_at = ?,
      duration_seconds = ?,
      completion_rate = ?,
      total_volume = ?,
      notes = ?,
      ai_summary_status = ?,
      ai_summary_json = ?
    WHERE id = ?`,
    [
      next.programDayId ?? null,
      next.date,
      next.startedAt,
      next.endedAt ?? null,
      next.durationSeconds ?? null,
      next.completionRate ?? null,
      next.totalVolume ?? null,
      next.notes ?? null,
      next.aiSummaryStatus,
      next.aiSummaryJson ?? null,
      id,
    ],
  );
};

export const clearSessionAiSummary = async (
  db: SQLiteDatabase,
  sessionId: string,
): Promise<void> => {
  await db.runAsync(
    `UPDATE workout_sessions
     SET ai_summary_json = NULL,
         ai_summary_status = 'not_requested'
     WHERE id = ?`,
    [sessionId],
  );
};

export const completeWorkoutSession = async (
  db: SQLiteDatabase,
  id: string,
  endedAt: string,
  durationSeconds: number,
  completionRate: number,
  totalVolume: number,
): Promise<void> => {
  await db.runAsync(
    `UPDATE workout_sessions SET
      ended_at = ?,
      duration_seconds = ?,
      completion_rate = ?,
      total_volume = ?
    WHERE id = ?`,
    [endedAt, durationSeconds, completionRate, totalVolume, id],
  );
};

export const addWorkoutExercise = async (
  db: SQLiteDatabase,
  exercise: Omit<WorkoutExercise, 'id'>,
): Promise<WorkoutExercise> => {
  const savedExercise: WorkoutExercise = {
    ...exercise,
    id: generateId(),
  };

  await db.runAsync(
    `INSERT INTO workout_exercises (
      id,
      workout_session_id,
      exercise_id,
      planned_exercise_id,
      order_index,
      notes
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      savedExercise.id,
      savedExercise.workoutSessionId,
      savedExercise.exerciseId,
      savedExercise.plannedExerciseId ?? null,
      savedExercise.orderIndex,
      savedExercise.notes ?? null,
    ],
  );

  return savedExercise;
};

export const getWorkoutExercises = async (db: SQLiteDatabase, sessionId: string): Promise<WorkoutExercise[]> => {
  const rows = await db.getAllAsync<WorkoutExerciseRow>(
    'SELECT * FROM workout_exercises WHERE workout_session_id = ? ORDER BY order_index ASC',
    [sessionId],
  );

  return rows.map(toWorkoutExercise);
};

export const updateWorkoutExercise = async (
  db: SQLiteDatabase,
  id: string,
  updates: Partial<WorkoutExercise>,
): Promise<void> => {
  const existingRow = await db.getFirstAsync<WorkoutExerciseRow>('SELECT * FROM workout_exercises WHERE id = ? LIMIT 1', [id]);

  if (!existingRow) {
    return;
  }

  const next: WorkoutExercise = { ...toWorkoutExercise(existingRow), ...updates, id };

  await db.runAsync(
    `UPDATE workout_exercises SET
      workout_session_id = ?,
      exercise_id = ?,
      planned_exercise_id = ?,
      order_index = ?,
      notes = ?
    WHERE id = ?`,
    [
      next.workoutSessionId,
      next.exerciseId,
      next.plannedExerciseId ?? null,
      next.orderIndex,
      next.notes ?? null,
      id,
    ],
  );
};

export const updateWorkoutExerciseOrder = async (
  db: SQLiteDatabase,
  orderedExerciseIds: string[],
): Promise<void> => {
  if (orderedExerciseIds.length === 0) {
    return;
  }

  const runUpdate = async (): Promise<void> => {
    let index = 0;

    for (const exerciseId of orderedExerciseIds) {
      await db.runAsync('UPDATE workout_exercises SET order_index = ? WHERE id = ?', [index, exerciseId]);
      index += 1;
    }
  };

  await runWithOptionalBatch(db, runUpdate);
};

export const deleteWorkoutExercise = async (db: SQLiteDatabase, id: string): Promise<void> => {
  const runDelete = async (): Promise<void> => {
    await db.runAsync('DELETE FROM workout_sets WHERE workout_exercise_id = ?', [id]);
    await db.runAsync('DELETE FROM workout_exercises WHERE id = ?', [id]);
  };

  await runWithOptionalBatch(db, runDelete);
};

export const addWorkoutSet = async (db: SQLiteDatabase, set: Omit<WorkoutSet, 'id'>): Promise<WorkoutSet> => {
  const savedSet: WorkoutSet = {
    ...set,
    id: generateId(),
  };

  await db.runAsync(
    `INSERT INTO workout_sets (
      id,
      workout_exercise_id,
      set_number,
      set_label,
      planned_weight,
      actual_weight,
      planned_reps,
      actual_reps,
      planned_rep_range,
      planned_rpe,
      actual_rpe,
      vbt_suggested_rpe,
      planned_percent,
      completed,
      is_warmup,
      notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      savedSet.id,
      savedSet.workoutExerciseId,
      savedSet.setNumber,
      savedSet.setLabel ?? null,
      savedSet.plannedWeight ?? null,
      savedSet.actualWeight ?? null,
      savedSet.plannedReps ?? null,
      savedSet.actualReps ?? null,
      savedSet.plannedRepRange ?? null,
      savedSet.plannedRpe ?? null,
      savedSet.actualRpe ?? null,
      savedSet.vbtSuggestedRpe ?? null,
      savedSet.plannedPercent ?? null,
      savedSet.completed ? 1 : 0,
      savedSet.isWarmup ? 1 : 0,
      savedSet.notes ?? null,
    ],
  );

  return savedSet;
};

export const getWorkoutSets = async (db: SQLiteDatabase, workoutExerciseId: string): Promise<WorkoutSet[]> => {
  const rows = await db.getAllAsync<WorkoutSetRow>(
    'SELECT * FROM workout_sets WHERE workout_exercise_id = ? ORDER BY set_number ASC',
    [workoutExerciseId],
  );

  return rows.map(toWorkoutSet);
};

export const updateWorkoutSet = async (
  db: SQLiteDatabase,
  id: string,
  updates: Partial<WorkoutSet>,
): Promise<void> => {
  const existingRow = await db.getFirstAsync<WorkoutSetRow>('SELECT * FROM workout_sets WHERE id = ? LIMIT 1', [id]);

  if (!existingRow) {
    return;
  }

  const next: WorkoutSet = { ...toWorkoutSet(existingRow), ...updates, id };

  await db.runAsync(
    `UPDATE workout_sets SET
      workout_exercise_id = ?,
      set_number = ?,
      set_label = ?,
      planned_weight = ?,
      actual_weight = ?,
      planned_reps = ?,
      actual_reps = ?,
      planned_rep_range = ?,
      planned_rpe = ?,
      actual_rpe = ?,
      vbt_suggested_rpe = ?,
      planned_percent = ?,
      completed = ?,
      is_warmup = ?,
      notes = ?
    WHERE id = ?`,
    [
      next.workoutExerciseId,
      next.setNumber,
      next.setLabel ?? null,
      next.plannedWeight ?? null,
      next.actualWeight ?? null,
      next.plannedReps ?? null,
      next.actualReps ?? null,
      next.plannedRepRange ?? null,
      next.plannedRpe ?? null,
      next.actualRpe ?? null,
      next.vbtSuggestedRpe ?? null,
      next.plannedPercent ?? null,
      next.completed ? 1 : 0,
      next.isWarmup ? 1 : 0,
      next.notes ?? null,
      id,
    ],
  );
};

export const deleteWorkoutSet = async (db: SQLiteDatabase, id: string): Promise<void> => {
  await db.runAsync('DELETE FROM workout_sets WHERE id = ?', [id]);
};

export const getSessionSets = async (db: SQLiteDatabase, sessionId: string): Promise<WorkoutSet[]> => {
  const rows = await db.getAllAsync<WorkoutSetRow>(
    `SELECT workout_sets.*
    FROM workout_sets
    INNER JOIN workout_exercises ON workout_exercises.id = workout_sets.workout_exercise_id
    WHERE workout_exercises.workout_session_id = ?
    ORDER BY workout_exercises.order_index ASC, workout_sets.set_number ASC`,
    [sessionId],
  );

  return rows.map(toWorkoutSet);
};

export const deleteWorkoutSession = async (db: SQLiteDatabase, sessionId: string): Promise<void> => {
  const runDelete = async (): Promise<void> => {
    await db.runAsync(
      `DELETE FROM workout_sets WHERE workout_exercise_id IN (
        SELECT id FROM workout_exercises WHERE workout_session_id = ?
      )`,
      [sessionId],
    );
    await db.runAsync('DELETE FROM workout_exercises WHERE workout_session_id = ?', [sessionId]);
    await db.runAsync('DELETE FROM workout_sessions WHERE id = ?', [sessionId]);
  };

  await runWithOptionalBatch(db, runDelete);
};

export const getWorkoutsByDateRange = async (
  db: SQLiteDatabase,
  startDate: string,
  endDate: string,
): Promise<WorkoutSession[]> => {
  const rows = await db.getAllAsync<WorkoutSessionRow>(
    'SELECT * FROM workout_sessions WHERE date >= ? AND date <= ? ORDER BY date ASC, started_at ASC',
    [startDate, endDate],
  );

  return rows.map(toWorkoutSession);
};

export const getWorkoutsByMonth = async (db: SQLiteDatabase, year: number, month: number): Promise<WorkoutSession[]> => {
  const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
  const endMonth = month === 12 ? 1 : month + 1;
  const endYear = month === 12 ? year + 1 : year;
  const endDate = `${endYear}-${String(endMonth).padStart(2, '0')}-01`;

  const rows = await db.getAllAsync<WorkoutSessionRow>(
    'SELECT * FROM workout_sessions WHERE date >= ? AND date < ? ORDER BY date ASC',
    [startDate, endDate],
  );

  return rows.map(toWorkoutSession);
};

export const getWorkoutsByDate = async (db: SQLiteDatabase, date: string): Promise<WorkoutSession[]> => {
  const rows = await db.getAllAsync<WorkoutSessionRow>(
    'SELECT * FROM workout_sessions WHERE date = ? ORDER BY started_at DESC',
    [date],
  );

  return rows.map(toWorkoutSession);
};

export const copyWorkoutToDate = async (
  db: SQLiteDatabase,
  sourceSessionId: string,
  targetDate: string,
): Promise<WorkoutSession> => {
  const sourceRow = await db.getFirstAsync<WorkoutSessionRow>(
    'SELECT * FROM workout_sessions WHERE id = ? LIMIT 1',
    [sourceSessionId],
  );

  if (!sourceRow) {
    throw new Error(`Workout session not found: ${sourceSessionId}`);
  }

  const sourceExercises = await db.getAllAsync<WorkoutExerciseRow>(
    'SELECT * FROM workout_exercises WHERE workout_session_id = ? ORDER BY order_index ASC',
    [sourceSessionId],
  );

  const sourceSets = await db.getAllAsync<WorkoutSetRow>(
    `SELECT workout_sets.*
     FROM workout_sets
     INNER JOIN workout_exercises ON workout_exercises.id = workout_sets.workout_exercise_id
     WHERE workout_exercises.workout_session_id = ?
     ORDER BY workout_exercises.order_index ASC, workout_sets.set_number ASC`,
    [sourceSessionId],
  );

  const setsByExerciseId = new Map<string, WorkoutSetRow[]>();
  for (const row of sourceSets) {
    const existing = setsByExerciseId.get(row.workout_exercise_id);
    if (existing) {
      existing.push(row);
    } else {
      setsByExerciseId.set(row.workout_exercise_id, [row]);
    }
  }

  const newSessionId = generateId();
  const startedAt = new Date().toISOString();
  const newSessionRow: WorkoutSessionRow = {
    id: newSessionId,
    program_day_id: sourceRow.program_day_id ?? null,
    date: targetDate,
    started_at: startedAt,
    ended_at: null,
    duration_seconds: null,
    completion_rate: null,
    total_volume: 0,
    notes: sourceRow.notes ?? null,
    ai_summary_status: 'not_requested',
    ai_summary_json: null,
  };

  await runWithOptionalBatch(db, async () => {
    await db.runAsync(
      `INSERT INTO workout_sessions (
        id,
        program_day_id,
        date,
        started_at,
        ended_at,
        duration_seconds,
        completion_rate,
        total_volume,
        notes,
        ai_summary_status,
        ai_summary_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newSessionRow.id,
        newSessionRow.program_day_id,
        newSessionRow.date,
        newSessionRow.started_at,
        newSessionRow.ended_at,
        newSessionRow.duration_seconds,
        newSessionRow.completion_rate,
        newSessionRow.total_volume,
        newSessionRow.notes,
        newSessionRow.ai_summary_status,
        newSessionRow.ai_summary_json,
      ],
    );

    for (const sourceEx of sourceExercises) {
      const newExerciseId = generateId();
      await db.runAsync(
        `INSERT INTO workout_exercises (
          id,
          workout_session_id,
          exercise_id,
          planned_exercise_id,
          order_index,
          notes
        ) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          newExerciseId,
          newSessionId,
          sourceEx.exercise_id,
          sourceEx.planned_exercise_id ?? null,
          sourceEx.order_index,
          sourceEx.notes ?? null,
        ],
      );

      const exSets = setsByExerciseId.get(sourceEx.id) ?? [];
      for (const sourceSet of exSets) {
        const newSetId = generateId();
        const plannedWeight = sourceSet.actual_weight ?? sourceSet.planned_weight ?? null;
        const plannedReps = sourceSet.actual_reps ?? sourceSet.planned_reps ?? null;
        const plannedRpe = sourceSet.actual_rpe ?? sourceSet.planned_rpe ?? null;

        await db.runAsync(
          `INSERT INTO workout_sets (
            id,
            workout_exercise_id,
            set_number,
            set_label,
            planned_weight,
            actual_weight,
            planned_reps,
            actual_reps,
            planned_rep_range,
            planned_rpe,
            actual_rpe,
            planned_percent,
            completed,
            is_warmup,
            notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newSetId,
            newExerciseId,
            sourceSet.set_number,
            sourceSet.set_label ?? null,
            plannedWeight,
            null,
            plannedReps,
            null,
            sourceSet.planned_rep_range ?? null,
            plannedRpe,
            null,
            sourceSet.planned_percent ?? null,
            0,
            sourceSet.is_warmup ? 1 : 0,
            sourceSet.notes ?? null,
          ],
        );
      }
    }
  });

  return toWorkoutSession(newSessionRow);
};
