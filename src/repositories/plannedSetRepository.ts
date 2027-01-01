import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type { CyclePhase, PlannedSet } from '@/src/domain/types';
import generateId from '@/src/lib/uuid';

export interface PlannedSetRow {
  id: string;
  planned_exercise_id: string;
  set_number: number;
  set_label: string | null;
  target_reps: number | null;
  target_rep_range: string | null;
  target_load: number | null;
  target_rpe: number | null;
  target_percent: number | null;
  base_target_load: number | null;
  adjustment_factor: number | null;
  adjustment_reason: string | null;
  adjustment_source: string | null;
  adjustment_created_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string | null;
}

export const toPlannedSet = (row: PlannedSetRow): PlannedSet => ({
  id: row.id,
  plannedExerciseId: row.planned_exercise_id,
  setNumber: row.set_number,
  setLabel: row.set_label ?? undefined,
  targetReps: row.target_reps ?? undefined,
  targetRepRange: row.target_rep_range ?? undefined,
  targetLoad: row.target_load ?? undefined,
  targetRpe: row.target_rpe ?? undefined,
  targetPercent: row.target_percent ?? undefined,
  baseTargetLoad: row.base_target_load ?? undefined,
  adjustmentFactor: row.adjustment_factor ?? undefined,
  adjustmentReason: row.adjustment_reason ?? undefined,
  adjustmentSource: row.adjustment_source ?? undefined,
  adjustmentCreatedAt: row.adjustment_created_at ?? undefined,
  notes: row.notes ?? undefined,
  createdAt: row.created_at,
  updatedAt: row.updated_at ?? undefined,
});

export const createPlannedSets = async (
  db: SQLiteDatabase,
  plannedExerciseId: string,
  sets: Array<Omit<PlannedSet, 'id' | 'plannedExerciseId' | 'createdAt' | 'updatedAt'>>,
): Promise<PlannedSet[]> => {
  const now = new Date().toISOString();
  const results: PlannedSet[] = [];

  for (const set of sets) {
    const id = generateId();
    const plannedSet: PlannedSet = {
      id,
      plannedExerciseId,
      setNumber: set.setNumber,
      setLabel: set.setLabel,
      targetReps: set.targetReps,
      targetRepRange: set.targetRepRange,
      targetLoad: set.targetLoad,
      targetRpe: set.targetRpe,
      targetPercent: set.targetPercent,
      baseTargetLoad: set.baseTargetLoad,
      adjustmentFactor: set.adjustmentFactor,
      adjustmentReason: set.adjustmentReason,
      adjustmentSource: set.adjustmentSource,
      adjustmentCreatedAt: set.adjustmentCreatedAt,
      notes: set.notes,
      createdAt: now,
    };

    await db.runAsync(
      `INSERT INTO planned_sets (
        id, planned_exercise_id, set_number, set_label,
        target_reps, target_rep_range, target_load, target_rpe,
        target_percent, base_target_load, adjustment_factor,
        adjustment_reason, adjustment_source, adjustment_created_at,
        notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        plannedSet.id,
        plannedSet.plannedExerciseId,
        plannedSet.setNumber,
        plannedSet.setLabel ?? null,
        plannedSet.targetReps ?? null,
        plannedSet.targetRepRange ?? null,
        plannedSet.targetLoad ?? null,
        plannedSet.targetRpe ?? null,
        plannedSet.targetPercent ?? null,
        plannedSet.baseTargetLoad ?? null,
        plannedSet.adjustmentFactor ?? null,
        plannedSet.adjustmentReason ?? null,
        plannedSet.adjustmentSource ?? null,
        plannedSet.adjustmentCreatedAt ?? null,
        plannedSet.notes ?? null,
        plannedSet.createdAt,
      ],
    );

    results.push(plannedSet);
  }

  return results;
};

export const getPlannedSets = async (
  db: SQLiteDatabase,
  plannedExerciseId: string,
): Promise<PlannedSet[]> => {
  const rows = await db.getAllAsync<PlannedSetRow>(
    'SELECT * FROM planned_sets WHERE planned_exercise_id = ? ORDER BY set_number',
    [plannedExerciseId],
  );
  return rows.map(toPlannedSet);
};

export interface PlannedSetWithContext {
  set: PlannedSet;
  weekNumber: number;
  weekPhase: string;
  dayNumber: number;
  scheduledDate: string;
  exerciseName: string;
  liftFamily: string;
  role: string;
}

interface PlannedSetWithContextRow extends PlannedSetRow {
  week_number: number;
  week_phase: string | null;
  day_number: number;
  scheduled_date: string | null;
  exercise_name_en: string | null;
  exercise_name_zh: string | null;
  lift_family: string | null;
  role: string | null;
}

export const getPlannedSetsWithContextForProgram = async (
  db: SQLiteDatabase,
  programId: string,
  limit?: number,
): Promise<PlannedSetWithContext[]> => {
  const hasLimit = typeof limit === 'number' && Number.isInteger(limit) && limit > 0;
  const rows = await db.getAllAsync<PlannedSetWithContextRow>(
    `SELECT
       ps.*,
       pw.week_number,
       pw.phase AS week_phase,
       pd.day_number,
       pd.scheduled_date,
       e.name_en AS exercise_name_en,
       e.name_zh AS exercise_name_zh,
       e.lift_family,
       e.role
     FROM planned_sets ps
     INNER JOIN planned_exercises pe ON pe.id = ps.planned_exercise_id
     INNER JOIN exercises e ON e.id = pe.exercise_id
     INNER JOIN program_days pd ON pd.id = pe.program_day_id
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ?
     ORDER BY pw.week_number, pd.day_number, pe.order_index, ps.set_number
     ${hasLimit ? 'LIMIT ?' : ''}`,
    hasLimit ? [programId, limit] : [programId],
  );
  return rows.map((row) => ({
    set: toPlannedSet(row),
    weekNumber: row.week_number,
    weekPhase: row.week_phase ?? '',
    dayNumber: row.day_number,
    scheduledDate: row.scheduled_date ?? '',
    exerciseName: row.exercise_name_en || row.exercise_name_zh || '',
    liftFamily: row.lift_family ?? 'unknown',
    role: row.role ?? '',
  }));
};

export const deletePlannedSet = async (
  db: SQLiteDatabase,
  setId: string,
): Promise<void> => {
  await db.runAsync('DELETE FROM planned_sets WHERE id = ?', [setId]);
};

export const updatePlannedSetLoad = async (
  db: SQLiteDatabase,
  setId: string,
  targetLoad: number,
  adjustmentFactor: number,
  adjustmentReason: string,
  adjustmentSource: string,
  targetRpe?: number,
): Promise<void> => {
  const now = new Date().toISOString();

  if (typeof targetRpe === 'number' && Number.isFinite(targetRpe)) {
    await db.runAsync(
      `UPDATE planned_sets SET
        target_load = ?,
        target_rpe = ?,
        adjustment_factor = ?,
        adjustment_reason = ?,
        adjustment_source = ?,
        adjustment_created_at = ?
      WHERE id = ?`,
      [
        targetLoad,
        targetRpe,
        adjustmentFactor,
        adjustmentReason,
        adjustmentSource,
        now,
        setId,
      ],
    );
    return;
  }

  await db.runAsync(
    `UPDATE planned_sets SET
      target_load = ?,
      adjustment_factor = ?,
      adjustment_reason = ?,
      adjustment_source = ?,
      adjustment_created_at = ?
    WHERE id = ?`,
    [targetLoad, adjustmentFactor, adjustmentReason, adjustmentSource, now, setId],
  );
};

export const updatePlannedSetRpe = async (
  db: SQLiteDatabase,
  setId: string,
  targetRpe: number,
  adjustmentReason: string,
  adjustmentSource: string,
): Promise<void> => {
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE planned_sets SET
      target_rpe = ?,
      adjustment_factor = 1,
      adjustment_reason = ?,
      adjustment_source = ?,
      adjustment_created_at = ?,
      updated_at = ?
    WHERE id = ?`,
    [targetRpe, adjustmentReason, adjustmentSource, now, now, setId],
  );
};

export interface FuturePlannedSetWithContext {
  set: PlannedSet;
  programWeekId: string;
  weekNumber: number;
  weekPhase: CyclePhase;
  weekFocus?: string;
  programDayId: string;
  dayNumber: number;
  dayTitle: string;
  scheduledDate: string;
  exerciseId: string;
  exerciseNameEn: string;
  exerciseNameZh: string;
  liftFamily: string;
  role: string;
  equipment?: string;
  muscleGroups: string[];
  totalSetsInExercise: number;
}

interface FuturePlannedSetWithContextRow extends PlannedSetRow {
  program_week_id: string;
  week_number: number;
  week_phase: string | null;
  week_focus: string | null;
  program_day_id: string;
  day_number: number;
  day_title: string | null;
  scheduled_date: string | null;
  exercise_id: string;
  exercise_name_en: string | null;
  exercise_name_zh: string | null;
  lift_family: string | null;
  role: string | null;
  equipment: string | null;
  muscle_groups: string | null;
  total_sets_in_exercise: number;
}

const parseMuscleGroupsJson = (raw: string | null): string[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
};

export const getFuturePlannedSetsWithContext = async (
  db: SQLiteDatabase,
  programId: string,
  options: {
    minWeekNumber?: number;
    maxWeekNumber?: number;
    onlyWeekNumber?: number;
    minDayNumberInMinWeek?: number;
    excludeCompletedDays?: boolean;
  } = {},
): Promise<FuturePlannedSetWithContext[]> => {
  const conditions: string[] = ['pw.program_id = ?'];
  const params: unknown[] = [programId];

  if (typeof options.onlyWeekNumber === 'number') {
    conditions.push('pw.week_number = ?');
    params.push(options.onlyWeekNumber);
  } else {
    if (typeof options.minWeekNumber === 'number') {
      conditions.push('pw.week_number >= ?');
      params.push(options.minWeekNumber);
    }
    if (typeof options.maxWeekNumber === 'number') {
      conditions.push('pw.week_number <= ?');
      params.push(options.maxWeekNumber);
    }
  }

  if (
    typeof options.minDayNumberInMinWeek === 'number' &&
    typeof (options.onlyWeekNumber ?? options.minWeekNumber) === 'number'
  ) {
    const anchorWeek = options.onlyWeekNumber ?? options.minWeekNumber!;
    conditions.push('(pw.week_number > ? OR pd.day_number >= ?)');
    params.push(anchorWeek, options.minDayNumberInMinWeek);
  }

  if (options.excludeCompletedDays !== false) {
    conditions.push(
      `NOT EXISTS (
        SELECT 1 FROM workout_sessions ws
        WHERE ws.program_day_id = pd.id
          AND ws.ended_at IS NOT NULL
          AND COALESCE(ws.duration_seconds, 0) > 0
      )`,
    );
  }

  const rows = await db.getAllAsync<FuturePlannedSetWithContextRow>(
    `SELECT
       ps.*,
       pw.id AS program_week_id,
       pw.week_number,
       pw.phase AS week_phase,
       pw.focus AS week_focus,
       pd.id AS program_day_id,
       pd.day_number,
       pd.title AS day_title,
       pd.scheduled_date,
       pe.exercise_id,
       e.name_en AS exercise_name_en,
       e.name_zh AS exercise_name_zh,
       e.lift_family,
       e.role,
       e.equipment,
       e.muscle_groups,
       (SELECT COUNT(*) FROM planned_sets ps2 WHERE ps2.planned_exercise_id = ps.planned_exercise_id) AS total_sets_in_exercise
     FROM planned_sets ps
     INNER JOIN planned_exercises pe ON pe.id = ps.planned_exercise_id
     INNER JOIN exercises e ON e.id = pe.exercise_id
     INNER JOIN program_days pd ON pd.id = pe.program_day_id
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY pw.week_number, pd.day_number, pe.order_index, ps.set_number`,
    params,
  );

  return rows.map((row) => ({
    set: toPlannedSet(row),
    programWeekId: row.program_week_id,
    weekNumber: row.week_number,
    weekPhase: (row.week_phase as CyclePhase | null) ?? 'accumulation',
    weekFocus: row.week_focus ?? undefined,
    programDayId: row.program_day_id,
    dayNumber: row.day_number,
    dayTitle: row.day_title ?? `Day ${row.day_number}`,
    scheduledDate: row.scheduled_date ?? '',
    exerciseId: row.exercise_id,
    exerciseNameEn: row.exercise_name_en ?? '',
    exerciseNameZh: row.exercise_name_zh ?? row.exercise_name_en ?? '',
    liftFamily: row.lift_family ?? 'accessory',
    role: row.role ?? 'accessory',
    equipment: row.equipment ?? undefined,
    muscleGroups: parseMuscleGroupsJson(row.muscle_groups),
    totalSetsInExercise: Number(row.total_sets_in_exercise ?? 1),
  }));
};

export const updatePlannedSetBaseAndTargetLoad = async (
  db: SQLiteDatabase,
  setId: string,
  baseTargetLoad: number,
  targetLoad: number,
  adjustmentFactor: number,
  adjustmentReason: string,
  adjustmentSource: string,
  targetRpe?: number,
): Promise<void> => {
  const now = new Date().toISOString();
  if (typeof targetRpe === 'number' && Number.isFinite(targetRpe)) {
    await db.runAsync(
      `UPDATE planned_sets SET
        base_target_load = ?,
        target_load = ?,
        target_rpe = ?,
        adjustment_factor = ?,
        adjustment_reason = ?,
        adjustment_source = ?,
        adjustment_created_at = ?,
        updated_at = ?
      WHERE id = ?`,
      [baseTargetLoad, targetLoad, targetRpe, adjustmentFactor, adjustmentReason, adjustmentSource, now, now, setId],
    );
    return;
  }

  await db.runAsync(
    `UPDATE planned_sets SET
      base_target_load = ?,
      target_load = ?,
      adjustment_factor = ?,
      adjustment_reason = ?,
      adjustment_source = ?,
      adjustment_created_at = ?,
      updated_at = ?
    WHERE id = ?`,
    [baseTargetLoad, targetLoad, adjustmentFactor, adjustmentReason, adjustmentSource, now, now, setId],
  );
};

export const restorePlannedSetFields = async (
  db: SQLiteDatabase,
  set: PlannedSet,
): Promise<void> => {
  const now = new Date().toISOString();
  await db.runAsync(
    `UPDATE planned_sets SET
      target_reps = ?,
      target_rep_range = ?,
      target_load = ?,
      target_rpe = ?,
      target_percent = ?,
      base_target_load = ?,
      adjustment_factor = ?,
      adjustment_reason = ?,
      adjustment_source = ?,
      adjustment_created_at = ?,
      notes = ?,
      updated_at = ?
    WHERE id = ?`,
    [
      set.targetReps ?? null,
      set.targetRepRange ?? null,
      set.targetLoad ?? null,
      set.targetRpe ?? null,
      set.targetPercent ?? null,
      set.baseTargetLoad ?? null,
      set.adjustmentFactor ?? null,
      set.adjustmentReason ?? null,
      set.adjustmentSource ?? null,
      set.adjustmentCreatedAt ?? null,
      set.notes ?? null,
      now,
      set.id,
    ],
  );
};

export const restorePlannedSet = async (
  db: SQLiteDatabase,
  set: PlannedSet,
): Promise<void> => {
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT OR REPLACE INTO planned_sets (
      id, planned_exercise_id, set_number, set_label, target_reps, target_rep_range,
      target_load, target_rpe, target_percent, base_target_load, adjustment_factor,
      adjustment_reason, adjustment_source, adjustment_created_at, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      set.id,
      set.plannedExerciseId,
      set.setNumber,
      set.setLabel ?? null,
      set.targetReps ?? null,
      set.targetRepRange ?? null,
      set.targetLoad ?? null,
      set.targetRpe ?? null,
      set.targetPercent ?? null,
      set.baseTargetLoad ?? null,
      set.adjustmentFactor ?? null,
      set.adjustmentReason ?? null,
      set.adjustmentSource ?? null,
      set.adjustmentCreatedAt ?? null,
      set.notes ?? null,
      set.createdAt || now,
      now,
    ],
  );
};

export const syncPlannedExerciseSummaryFromSets = async (
  db: SQLiteDatabase,
  plannedExerciseId: string,
): Promise<void> => {
  const sets = await getPlannedSets(db, plannedExerciseId);
  if (sets.length === 0) return;
  const first = sets[0];
  await db.runAsync(
    `UPDATE planned_exercises
     SET target_sets = ?,
         target_load = ?,
         target_rpe = ?
     WHERE id = ?`,
    [
      sets.length,
      first.targetLoad ?? null,
      first.targetRpe ?? null,
      plannedExerciseId,
    ],
  );
};
