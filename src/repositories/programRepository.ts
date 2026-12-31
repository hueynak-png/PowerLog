import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';

import type {
  Program,
  ProgramWeek,
  ProgramDay,
  PlannedExercise,
  PlannedSet,
  CurrentCycle,
  ProgramSource,
  CyclePhase,
} from '@/src/domain/types';
import generateId from '@/src/lib/uuid';
import { formatLocalDate, parseLocalDate, getFirstTrainingOffset, getWeekStart } from '@/src/lib/date';

// --- Row types ---

interface ProgramRow {
  id: string;
  name: string;
  type: string;
  goal: string;
  source: string;
  duration_weeks: number;
  includes_deload: number;
  description: string | null;
  template_key: string | null;
  instantiation_strategy: string | null;
  requires_instantiation: number;
  created_at: string;
}

interface ProgramWeekRow {
  id: string;
  program_id: string;
  week_number: number;
  phase: string;
  focus: string | null;
  notes: string | null;
}

interface ProgramDayRow {
  id: string;
  program_week_id: string;
  day_number: number;
  title: string;
  main_focus: string | null;
  estimated_duration: number | null;
  scheduled_date: string | null;
}

interface PlannedExerciseRow {
  id: string;
  program_day_id: string;
  exercise_id: string;
  order_index: number;
  target_sets: number | null;
  target_reps: number | null;
  target_rep_range: string | null;
  target_load: number | null;
  target_rpe: number | null;
  target_percent: number | null;
  accessory_category: string | null;
  notes: string | null;
}

interface PlannedSetRow {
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

interface CurrentCycleRow {
  id: string;
  program_id: string;
  goal: string;
  current_week: number;
  current_day: number;
  current_phase: string;
  training_days_per_week: number;
  started_at: string;
  is_active: number;
}

// --- Mappers ---

const toProgram = (row: ProgramRow): Program => ({
  id: row.id,
  name: row.name,
  type: row.type,
  goal: row.goal,
  source: row.source as ProgramSource,
  durationWeeks: row.duration_weeks,
  includesDeload: row.includes_deload === 1,
  description: row.description ?? undefined,
  createdAt: row.created_at,
  templateKey: row.template_key ?? undefined,
  instantiationStrategy: row.instantiation_strategy ?? undefined,
  requiresInstantiation: row.requires_instantiation === 1,
});

const toProgramWeek = (row: ProgramWeekRow): ProgramWeek => ({
  id: row.id,
  programId: row.program_id,
  weekNumber: row.week_number,
  phase: row.phase as CyclePhase,
  focus: row.focus ?? undefined,
  notes: row.notes ?? undefined,
});

const toProgramDay = (row: ProgramDayRow): ProgramDay => ({
  id: row.id,
  programWeekId: row.program_week_id,
  dayNumber: row.day_number,
  title: row.title,
  mainFocus: row.main_focus ?? undefined,
  estimatedDuration: row.estimated_duration ?? undefined,
  scheduledDate: row.scheduled_date ?? undefined,
});

const toPlannedExercise = (row: PlannedExerciseRow): PlannedExercise => ({
  id: row.id,
  programDayId: row.program_day_id,
  exerciseId: row.exercise_id,
  orderIndex: row.order_index,
  targetSets: row.target_sets ?? undefined,
  targetReps: row.target_reps ?? undefined,
  targetRepRange: row.target_rep_range ?? undefined,
  targetLoad: row.target_load ?? undefined,
  targetRpe: row.target_rpe ?? undefined,
  targetPercent: row.target_percent ?? undefined,
  accessoryCategory: row.accessory_category ?? undefined,
  notes: row.notes ?? undefined,
});

const toPlannedSet = (row: PlannedSetRow): PlannedSet => ({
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

const toCurrentCycle = (row: CurrentCycleRow): CurrentCycle => ({
  id: row.id,
  programId: row.program_id,
  goal: row.goal,
  currentWeek: row.current_week,
  currentDay: row.current_day,
  currentPhase: row.current_phase as CyclePhase,
  trainingDaysPerWeek: row.training_days_per_week,
  startedAt: row.started_at,
  isActive: row.is_active === 1,
});

// --- Programs ---

export const createProgram = async (
  db: SQLiteDatabase,
  program: Omit<Program, 'id'>,
): Promise<Program> => {
  const id = generateId();

  await db.runAsync(
    `INSERT INTO programs (
      id, name, type, goal, source, duration_weeks,
      includes_deload, description, template_key, instantiation_strategy,
      requires_instantiation, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      program.name,
      program.type,
      program.goal,
      program.source,
      program.durationWeeks,
      program.includesDeload ? 1 : 0,
      program.description ?? null,
      program.templateKey ?? null,
      program.instantiationStrategy ?? null,
      program.requiresInstantiation ? 1 : 0,
      program.createdAt,
    ],
  );

  return { id, ...program };
};

export const getPrograms = async (db: SQLiteDatabase): Promise<Program[]> => {
  const rows = await db.getAllAsync<ProgramRow>(
    'SELECT * FROM programs ORDER BY created_at DESC',
  );
  return rows.map(toProgram);
};

export const getProgram = async (
  db: SQLiteDatabase,
  id: string,
): Promise<Program | null> => {
  const row = await db.getFirstAsync<ProgramRow>(
    'SELECT * FROM programs WHERE id = ?',
    [id],
  );
  return row ? toProgram(row) : null;
};

export const deleteProgram = async (
  db: SQLiteDatabase,
  id: string,
): Promise<void> => {
  const runDelete = async () => {
    await db.runAsync(
      `DELETE FROM planned_sets WHERE planned_exercise_id IN (
        SELECT pe.id FROM planned_exercises pe
        INNER JOIN program_days pd ON pd.id = pe.program_day_id
        INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
        WHERE pw.program_id = ?
      )`,
      [id],
    );
    await db.runAsync(
      `DELETE FROM planned_exercises WHERE program_day_id IN (
        SELECT pd.id FROM program_days pd
        INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
        WHERE pw.program_id = ?
      )`,
      [id],
    );
    await db.runAsync(
      `DELETE FROM program_day_reschedules WHERE program_day_id IN (
        SELECT pd.id FROM program_days pd
        INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
        WHERE pw.program_id = ?
      )`,
      [id],
    );
    await db.runAsync(
      `UPDATE workout_sessions SET program_day_id = NULL WHERE program_day_id IN (
        SELECT pd.id FROM program_days pd
        INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
        WHERE pw.program_id = ?
      )`,
      [id],
    );
    await db.runAsync(
      `DELETE FROM program_days WHERE program_week_id IN (
        SELECT id FROM program_weeks WHERE program_id = ?
      )`,
      [id],
    );
    await db.runAsync('DELETE FROM program_weeks WHERE program_id = ?', [id]);
    await db.runAsync('DELETE FROM current_cycle WHERE program_id = ?', [id]);
    await db.runAsync('DELETE FROM programs WHERE id = ?', [id]);
  };

  if (db.withBatchAsync) {
    await db.withBatchAsync(runDelete);
  } else {
    await runDelete();
  }
};

// --- Program Weeks ---

export const createProgramWeek = async (
  db: SQLiteDatabase,
  week: Omit<ProgramWeek, 'id'>,
): Promise<ProgramWeek> => {
  const id = generateId();

  await db.runAsync(
    `INSERT INTO program_weeks (
      id, program_id, week_number, phase, focus, notes
    ) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      id,
      week.programId,
      week.weekNumber,
      week.phase,
      week.focus ?? null,
      week.notes ?? null,
    ],
  );

  return { id, ...week };
};

export const getProgramWeeks = async (
  db: SQLiteDatabase,
  programId: string,
): Promise<ProgramWeek[]> => {
  const rows = await db.getAllAsync<ProgramWeekRow>(
    'SELECT * FROM program_weeks WHERE program_id = ? ORDER BY week_number',
    [programId],
  );
  return rows.map(toProgramWeek);
};

// --- Program Days ---

export const createProgramDay = async (
  db: SQLiteDatabase,
  day: Omit<ProgramDay, 'id'>,
): Promise<ProgramDay> => {
  const id = generateId();

  await db.runAsync(
    `INSERT INTO program_days (
      id, program_week_id, day_number, title,
      main_focus, estimated_duration, scheduled_date
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      day.programWeekId,
      day.dayNumber,
      day.title,
      day.mainFocus ?? null,
      day.estimatedDuration ?? null,
      day.scheduledDate ?? null,
    ],
  );

  return { id, ...day };
};

export const getProgramDays = async (
  db: SQLiteDatabase,
  programWeekId: string,
): Promise<ProgramDay[]> => {
  const rows = await db.getAllAsync<ProgramDayRow>(
    'SELECT * FROM program_days WHERE program_week_id = ? ORDER BY day_number',
    [programWeekId],
  );
  return rows.map(toProgramDay);
};

// --- Planned Exercises ---

export const createPlannedExercise = async (
  db: SQLiteDatabase,
  ex: Omit<PlannedExercise, 'id'>,
): Promise<PlannedExercise> => {
  const id = generateId();

  await db.runAsync(
    `INSERT INTO planned_exercises (
      id, program_day_id, exercise_id, order_index,
      target_sets, target_reps, target_rep_range, target_load, target_rpe,
      target_percent, accessory_category, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      ex.programDayId,
      ex.exerciseId,
      ex.orderIndex,
      ex.targetSets ?? null,
      ex.targetReps ?? null,
      ex.targetRepRange ?? null,
      ex.targetLoad ?? null,
      ex.targetRpe ?? null,
      ex.targetPercent ?? null,
      ex.accessoryCategory ?? null,
      ex.notes ?? null,
    ],
  );

  return { id, ...ex };
};

export const getPlannedExercises = async (
  db: SQLiteDatabase,
  programDayId: string,
): Promise<PlannedExercise[]> => {
  const rows = await db.getAllAsync<PlannedExerciseRow>(
    'SELECT * FROM planned_exercises WHERE program_day_id = ? ORDER BY order_index',
    [programDayId],
  );
  return rows.map(toPlannedExercise);
};

// --- Planned Sets ---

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

export const getPlannedSetsForProgram = async (
  db: SQLiteDatabase,
  programId: string,
  limit?: number,
): Promise<PlannedSet[]> => {
  const hasLimit = typeof limit === 'number' && Number.isInteger(limit) && limit > 0;
  const rows = await db.getAllAsync<PlannedSetRow>(
    `SELECT ps.* FROM planned_sets ps
     INNER JOIN planned_exercises pe ON pe.id = ps.planned_exercise_id
     INNER JOIN program_days pd ON pd.id = pe.program_day_id
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ?
     ORDER BY pw.week_number, pd.day_number, pe.order_index, ps.set_number
     ${hasLimit ? 'LIMIT ?' : ''}`,
    hasLimit ? [programId, limit] : [programId],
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

// --- Current Cycle ---

export const getCurrentCycle = async (
  db: SQLiteDatabase,
): Promise<CurrentCycle | null> => {
  const row = await db.getFirstAsync<CurrentCycleRow>(
    'SELECT * FROM current_cycle WHERE is_active = 1 LIMIT 1',
  );
  return row ? toCurrentCycle(row) : null;
};

export const setCurrentCycle = async (
  db: SQLiteDatabase,
  cycle: Omit<CurrentCycle, 'id'>,
): Promise<CurrentCycle> => {
  const id = generateId();
  const apply = async () => {
    await deactivateCurrentCycle(db);
    await db.runAsync(
      `INSERT INTO current_cycle (
        id, program_id, goal, current_week, current_day, current_phase,
        training_days_per_week, started_at, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        cycle.programId,
        cycle.goal,
        cycle.currentWeek,
        cycle.currentDay,
        cycle.currentPhase,
        cycle.trainingDaysPerWeek,
        cycle.startedAt,
        cycle.isActive ? 1 : 0,
      ],
    );
  };

  if (db.withBatchAsync) {
    await db.withBatchAsync(apply);
  } else {
    await apply();
  }

  return { id, ...cycle };
};

export const updateCurrentCycle = async (
  db: SQLiteDatabase,
  id: string,
  updates: Partial<CurrentCycle>,
): Promise<void> => {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (updates.goal !== undefined) {
    fields.push('goal = ?');
    values.push(updates.goal);
  }
  if (updates.currentWeek !== undefined) {
    fields.push('current_week = ?');
    values.push(updates.currentWeek);
  }
  if (updates.currentDay !== undefined) {
    fields.push('current_day = ?');
    values.push(updates.currentDay);
  }
  if (updates.currentPhase !== undefined) {
    fields.push('current_phase = ?');
    values.push(updates.currentPhase);
  }
  if (updates.trainingDaysPerWeek !== undefined) {
    fields.push('training_days_per_week = ?');
    values.push(updates.trainingDaysPerWeek);
  }
  if (updates.isActive !== undefined) {
    fields.push('is_active = ?');
    values.push(updates.isActive ? 1 : 0);
  }

  if (fields.length === 0) return;

  values.push(id);
  await db.runAsync(
    `UPDATE current_cycle SET ${fields.join(', ')} WHERE id = ?`,
    values,
  );
};

export const deactivateCurrentCycle = async (
  db: SQLiteDatabase,
): Promise<void> => {
  await db.runAsync('UPDATE current_cycle SET is_active = 0 WHERE is_active = 1');
};

// --- Rest Days ---

export interface RestDayEntry {
  date: string;
  reason: string | null;
  createdAt: string;
}

interface RestDayRow {
  date: string;
  reason: string | null;
  created_at: string;
}

const toRestDayEntry = (row: RestDayRow): RestDayEntry => ({
  date: row.date,
  reason: row.reason ?? null,
  createdAt: row.created_at,
});

export const getDefaultScheduleOffsets = (trainingDaysPerWeek?: number | null): number[] => {
  switch (trainingDaysPerWeek) {
    case 2:
      return [0, 3];
    case 3:
      return [0, 2, 4];
    case 5:
      return [0, 1, 2, 3, 4];
    case 6:
      return [0, 1, 2, 3, 4, 5];
    case 7:
      return [0, 1, 2, 3, 4, 5, 6];
    case 4:
    default:
      return [0, 1, 3, 4];
  }
};

export const getRestDaysByMonth = async (
  db: SQLiteDatabase,
  year: number,
  month: number,
): Promise<RestDayEntry[]> => {
  const monthStr = `${year}-${String(month).padStart(2, '0')}`;
  const start = `${monthStr}-01`;
  const end = `${monthStr}-31`;
  try {
    const rows = await db.getAllAsync<RestDayRow>(
      'SELECT date, reason, created_at FROM rest_days WHERE date >= ? AND date <= ? ORDER BY date ASC',
      [start, end],
    );
    return rows.map(toRestDayEntry);
  } catch {
    return [];
  }
};

export const getRestDayByDate = async (
  db: SQLiteDatabase,
  date: string,
): Promise<RestDayEntry | null> => {
  try {
    const row = await db.getFirstAsync<RestDayRow>(
      'SELECT date, reason, created_at FROM rest_days WHERE date = ? LIMIT 1',
      [date],
    );
    return row ? toRestDayEntry(row) : null;
  } catch {
    return null;
  }
};

export const getAllRestDayDates = async (db: SQLiteDatabase): Promise<Set<string>> => {
  try {
    const rows = await db.getAllAsync<{ date: string }>(
      'SELECT date FROM rest_days ORDER BY date ASC',
    );
    return new Set(rows.map((row) => row.date));
  } catch {
    return new Set();
  }
};

export const setRestDay = async (
  db: SQLiteDatabase,
  date: string,
  reason?: string | null,
): Promise<void> => {
  const now = new Date().toISOString();
  try {
    await db.runAsync(
      `INSERT INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)
       ON CONFLICT(date) DO UPDATE SET reason = excluded.reason, created_at = excluded.created_at`,
      [date, reason ?? null, now],
    );
  } catch {
    // Ignore when legacy mock DBs lack the rest_days table.
  }
};

export const removeRestDay = async (
  db: SQLiteDatabase,
  date: string,
): Promise<void> => {
  try {
    await db.runAsync('DELETE FROM rest_days WHERE date = ?', [date]);
  } catch {
    // Ignore when legacy mock DBs lack the rest_days table.
  }
};

export const getUncompletedScheduledDates = async (
  db: SQLiteDatabase,
  programId: string,
): Promise<Set<string>> => {
  try {
    const rows = await db.getAllAsync<{ scheduled_date: string }>(
      `SELECT DISTINCT pd.scheduled_date
       FROM program_days pd
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
         AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
       WHERE pw.program_id = ? AND pd.scheduled_date IS NOT NULL AND ws.id IS NULL`,
      [programId],
    );
    return new Set(rows.map((row) => row.scheduled_date));
  } catch {
    return new Set();
  }
};

// --- Cycle Day Navigation ---

export const getProgramWeek = async (
  db: SQLiteDatabase,
  programId: string,
  weekNumber: number,
): Promise<ProgramWeek | null> => {
  const row = await db.getFirstAsync<ProgramWeekRow>(
    'SELECT * FROM program_weeks WHERE program_id = ? AND week_number = ? LIMIT 1',
    [programId, weekNumber],
  );
  return row ? toProgramWeek(row) : null;
};

export const getProgramDayByWeekDay = async (
  db: SQLiteDatabase,
  programId: string,
  weekNumber: number,
  dayNumber: number,
): Promise<ProgramDay | null> => {
  const row = await db.getFirstAsync<ProgramDayRow>(
    `SELECT pd.* FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ? AND pw.week_number = ? AND pd.day_number = ?
     LIMIT 1`,
    [programId, weekNumber, dayNumber],
  );
  return row ? toProgramDay(row) : null;
};

export const getProgramDayContext = async (
  db: SQLiteDatabase,
  programDayId: string,
): Promise<{ programId: string; weekNumber: number; phase: CyclePhase; dayNumber: number } | null> => {
  const row = await db.getFirstAsync<{ program_id: string; week_number: number; phase: string; day_number: number }>(
    `SELECT pw.program_id, pw.week_number, pw.phase, pd.day_number
     FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pd.id = ? LIMIT 1`,
    [programDayId],
  );
  if (!row) return null;
  return { programId: row.program_id, weekNumber: row.week_number, phase: row.phase as CyclePhase, dayNumber: row.day_number };
};

export const getAvailableTrainingDays = async (
  db: SQLiteDatabase,
  programId: string,
): Promise<ProgramDay[]> => {
  // Try week 1 first, then fall back to earliest available week
  let days = await getProgramDaysForWeek(db, programId, 1);
  if (days.length > 0) return days;

  // Scan all weeks for the first one with days
  const weeks = await getProgramWeeks(db, programId);
  for (const week of weeks) {
    days = await getProgramDaysForWeek(db, programId, week.weekNumber);
    if (days.length > 0) return days;
  }

  return [];
};

export const scheduleProgramDays = async (
  db: SQLiteDatabase,
  programId: string,
  startDate: string,
  scheduleOffsets: number[] = [0, 1, 3, 4],
): Promise<number> => {
  const startDateObj = parseLocalDate(startDate);
  const startOffset = getFirstTrainingOffset(startDate, scheduleOffsets);
  const weeks = await getProgramWeeks(db, programId);
  const updates: Array<{ id: string; scheduledDate: string }> = [];

  for (const week of weeks) {
    const days = await getProgramDays(db, week.id);
    const weekOffset = (week.weekNumber - 1) * 7;

    for (const day of days) {
      const dayOffset = scheduleOffsets[(day.dayNumber - 1) % scheduleOffsets.length] ?? (day.dayNumber - 1);
      const scheduledDate = new Date(startDateObj);
      scheduledDate.setDate(scheduledDate.getDate() + startOffset + weekOffset + dayOffset);
      updates.push({ id: day.id, scheduledDate: formatLocalDate(scheduledDate) });
    }
  }

  const writeSchedule = async () => {
    for (const update of updates) {
      await db.runAsync(
        `UPDATE program_days SET scheduled_date = ? WHERE id = ?`,
        [update.scheduledDate, update.id],
      );
    }
  };

  if (db.withBatchAsync) await db.withBatchAsync(writeSchedule);
  else await writeSchedule();

  return updates.length;
};

interface ScheduleRow {
  id: string;
  week_number: number;
  day_number: number;
  scheduled_date: string | null;
}

export const scheduleProgramFromDate = async (
  db: SQLiteDatabase,
  programId: string,
  startDate: string,
  trainingDaysPerWeek?: number | null,
  options?: { scheduleOffsets?: number[]; fromWeekNumber?: number; fromDayNumber?: number },
): Promise<number> => {
  const fromWeekNumber = options?.fromWeekNumber;
  const fromDayNumber = options?.fromDayNumber ?? 1;

  let rows: ScheduleRow[];
  if (fromWeekNumber != null) {
    rows = await db.getAllAsync<ScheduleRow>(
      `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date
       FROM program_days pd
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
         AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
       WHERE pw.program_id = ?
         AND (pw.week_number > ? OR (pw.week_number = ? AND pd.day_number >= ?))
         AND ws.id IS NULL
       ORDER BY pw.week_number ASC, pd.day_number ASC`,
      [programId, fromWeekNumber, fromWeekNumber, fromDayNumber],
    );
  } else {
    rows = await db.getAllAsync<ScheduleRow>(
      `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date
       FROM program_days pd
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
         AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
       WHERE pw.program_id = ? AND ws.id IS NULL
       ORDER BY pw.week_number ASC, pd.day_number ASC`,
      [programId],
    );
  }

  if (rows.length === 0) return 0;

  const restDates = await getAllRestDayDates(db);

  let offsets = [
    ...(options?.scheduleOffsets ?? getDefaultScheduleOffsets(trainingDaysPerWeek)),
  ].sort((a, b) => a - b);
  if (offsets.length === 0) offsets = [0, 1, 3, 4];

  const minGapDays = offsets.length <= 3 ? 2 : 1;

  const anchorDate = parseLocalDate(startDate);
  let anchorGuard = 0;
  while (restDates.has(formatLocalDate(anchorDate)) && anchorGuard < 30) {
    anchorDate.setDate(anchorDate.getDate() + 1);
    anchorGuard++;
  }

  const baseWeekMonday = getWeekStart(anchorDate);
  const firstWeekNum = rows[0].week_number;
  const firstSlotOffset = offsets[(rows[0].day_number - 1) % offsets.length] ?? 0;

  const updates: Array<{ id: string; scheduledDate: string; oldDate: string | null }> = [];
  let lastDate: Date | null = null;

  for (const row of rows) {
    const weekDiff = row.week_number - firstWeekNum;
    const slotOffset = offsets[(row.day_number - 1) % offsets.length] ?? (row.day_number - 1);

    let candidate: Date;
    if (weekDiff === 0) {
      candidate = new Date(anchorDate);
      candidate.setDate(candidate.getDate() + Math.max(0, slotOffset - firstSlotOffset));
    } else {
      candidate = new Date(baseWeekMonday);
      candidate.setDate(candidate.getDate() + weekDiff * 7 + slotOffset);
    }

    if (lastDate !== null) {
      const minAllowed = new Date(lastDate);
      minAllowed.setDate(minAllowed.getDate() + minGapDays);
      if (candidate.getTime() < minAllowed.getTime()) {
        candidate = minAllowed;
      }
    }

    let restGuard = 0;
    while (restDates.has(formatLocalDate(candidate)) && restGuard < 30) {
      candidate.setDate(candidate.getDate() + 1);
      restGuard++;
    }

    lastDate = new Date(candidate);
    updates.push({
      id: row.id,
      scheduledDate: formatLocalDate(candidate),
      oldDate: row.scheduled_date,
    });
  }

  const writeSchedule = async () => {
    for (const update of updates) {
      await db.runAsync(
        'UPDATE program_days SET scheduled_date = ? WHERE id = ?',
        [update.scheduledDate, update.id],
      );
    }
  };

  if (db.withBatchAsync) await db.withBatchAsync(writeSchedule);
  else await writeSchedule();

  return updates.length;
};

export const markDateAsRestDayAndShift = async (
  db: SQLiteDatabase,
  date: string,
  options?: { reason?: string | null },
): Promise<{ restDate: string; shiftedCount: number; nextDate: string | null }> => {
  await setRestDay(db, date, options?.reason ?? null);

  const activeCycle = await getCurrentCycle(db);
  if (!activeCycle) {
    return { restDate: date, shiftedCount: 0, nextDate: null };
  }

  const hit = await db.getFirstAsync<{
    id: string;
    week_number: number;
    day_number: number;
    scheduled_date: string | null;
  }>(
    `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
       AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0
     WHERE pw.program_id = ? AND pd.scheduled_date = ? AND ws.id IS NULL
     ORDER BY pw.week_number ASC, pd.day_number ASC
     LIMIT 1`,
    [activeCycle.programId, date],
  );

  if (!hit) {
    return { restDate: date, shiftedCount: 0, nextDate: null };
  }

  const nextDayObj = parseLocalDate(date);
  nextDayObj.setDate(nextDayObj.getDate() + 1);

  const shiftedCount = await scheduleProgramFromDate(
    db,
    activeCycle.programId,
    formatLocalDate(nextDayObj),
    activeCycle.trainingDaysPerWeek,
    { fromWeekNumber: hit.week_number, fromDayNumber: hit.day_number },
  );

  const updated = await db.getFirstAsync<{ scheduled_date: string | null }>(
    'SELECT scheduled_date FROM program_days WHERE id = ?',
    [hit.id],
  );

  return {
    restDate: date,
    shiftedCount,
    nextDate: updated?.scheduled_date ?? null,
  };
};

export const getProgramDaysForWeek = async (
  db: SQLiteDatabase,
  programId: string,
  weekNumber: number,
): Promise<ProgramDay[]> => {
  const rows = await db.getAllAsync<ProgramDayRow>(
    `SELECT pd.* FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ? AND pw.week_number = ?
     ORDER BY pd.day_number`,
    [programId, weekNumber],
  );
  return rows.map(toProgramDay);
};

export const getProgramDaysByScheduledDateRange = async (
  db: SQLiteDatabase,
  programId: string,
  startDate: string,
  endDate: string,
): Promise<Array<ProgramDay & { weekNumber: number; weekPhase: CyclePhase }>> => {
  const rows = await db.getAllAsync<
    ProgramDayRow & { week_number: number; week_phase: string | null }
  >(
    `SELECT pd.*, pw.week_number, pw.phase AS week_phase
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ?
       AND pd.scheduled_date >= ?
       AND pd.scheduled_date <= ?
     ORDER BY pd.scheduled_date ASC, pw.week_number ASC, pd.day_number ASC`,
    [programId, startDate, endDate],
  );
  return rows.map((row) => ({
    ...toProgramDay(row),
    weekNumber: row.week_number,
    weekPhase: (row.week_phase as CyclePhase) ?? 'accumulation',
  }));
};

export const getScheduledProgramDaysByDate = async (
  db: SQLiteDatabase,
  date: string,
): Promise<Array<ProgramDay & { programName: string; programId: string; weekNumber: number; exerciseCount: number }>> => {
  // Exclude program days that already have a completed workout session
  // (ended_at IS NOT NULL AND duration_seconds > 0 filters out discarded/in-progress sessions)
  const rows = await db.getAllAsync<any>(
    `SELECT pd.*, p.name as program_name, p.id as program_id, pw.week_number,
            (SELECT COUNT(*) FROM planned_exercises WHERE program_day_id = pd.id) as exercise_count
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     INNER JOIN programs p ON p.id = pw.program_id
     INNER JOIN current_cycle cc ON cc.program_id = p.id AND cc.is_active = 1
     LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
       AND ws.ended_at IS NOT NULL
       AND ws.duration_seconds > 0
     WHERE pd.scheduled_date = ?
       AND ws.id IS NULL
     ORDER BY pd.day_number`,
    [date],
  );
  return rows.map((row: any) => ({
    ...toProgramDay(row),
    programName: row.program_name,
    programId: row.program_id,
    weekNumber: row.week_number,
    exerciseCount: row.exercise_count,
  }));
};

export const advanceCycleDay = async (
  db: SQLiteDatabase,
): Promise<void> => {
  const cycle = await getCurrentCycle(db);
  if (!cycle) return;

  // Try next day in current week
  const nextDay = await getProgramDayByWeekDay(db, cycle.programId, cycle.currentWeek, cycle.currentDay + 1);
  if (nextDay) {
    await updateCurrentCycle(db, cycle.id, { currentDay: cycle.currentDay + 1 });
    return;
  }

  // Try first day of next week
  const nextWeekDay = await getProgramDayByWeekDay(db, cycle.programId, cycle.currentWeek + 1, 1);
  if (nextWeekDay) {
    const nextWeek = await getProgramWeek(db, cycle.programId, cycle.currentWeek + 1);
    await updateCurrentCycle(db, cycle.id, {
      currentWeek: cycle.currentWeek + 1,
      currentDay: 1,
      currentPhase: nextWeek?.phase ?? cycle.currentPhase,
    });
    return;
  }

  // Program complete — no more days
  await deactivateCurrentCycle(db);
};

export interface RescheduleResult {
  affectedCount: number;
  historyCreatedCount: number;
  firstChanges: Array<{ programDayId: string; from: string; to: string; label: string }>;
}

export const rescheduleSingleProgramDay = async (
  db: SQLiteDatabase,
  params: {
    programDayId: string;
    targetDate: string;
  },
): Promise<RescheduleResult> => {
  const dayRow = await db.getFirstAsync<{
    id: string; program_week_id: string; day_number: number; scheduled_date: string | null; title: string;
  }>(
    `SELECT pd.id, pd.program_week_id, pd.day_number, pd.scheduled_date, pd.title
     FROM program_days pd WHERE pd.id = ?`,
    [params.programDayId],
  );
  if (!dayRow) throw new Error(`Program day not found: ${params.programDayId}`);

  const completedCheck = await db.getFirstAsync<{ id: string }>(
    `SELECT ws.id FROM workout_sessions ws
     WHERE ws.program_day_id = ? AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0 LIMIT 1`,
    [params.programDayId],
  );
  if (completedCheck) throw new Error('该训练已完成，不能调整日期。');

  const weekRow = await db.getFirstAsync<{ program_id: string; week_number: number }>(
    `SELECT program_id, week_number FROM program_weeks WHERE id = ?`,
    [dayRow.program_week_id],
  );
  if (!weekRow) throw new Error('Program week not found');

  const targetDate = formatLocalDate(parseLocalDate(params.targetDate));
  const now = new Date().toISOString();

  const applyReschedule = async () => {
    try {
      await db.runAsync('DELETE FROM rest_days WHERE date = ?', [targetDate]);
    } catch {
      // Ignore when legacy mock DBs lack the rest_days table.
    }

    await db.runAsync(
      `UPDATE program_days SET scheduled_date = ? WHERE id = ?`,
      [targetDate, dayRow.id],
    );

    await db.runAsync(
      `INSERT INTO program_day_reschedules (id, program_id, program_day_id, from_date, to_date, operation_type, affected_count, created_at)
       VALUES (?, ?, ?, ?, ?, 'single', ?, ?)`,
      [generateId(), weekRow.program_id, dayRow.id, dayRow.scheduled_date ?? '?', targetDate, 1, now],
    );
  };

  if (db.withBatchAsync) await db.withBatchAsync(applyReschedule);
  else await applyReschedule();

  return {
    affectedCount: 1,
    historyCreatedCount: 1,
    firstChanges: [
      {
        programDayId: dayRow.id,
        from: dayRow.scheduled_date ?? '?',
        to: params.targetDate,
        label: `W${weekRow.week_number}D${dayRow.day_number}`,
      },
    ],
  };
};

/**
 * Generate consecutive training dates following a weekly schedule.
 * scheduleOffsets: day-of-week offsets (0=Mon, 1=Tue, 3=Thu, 4=Fri)
 */
export const generateTrainingDates = (startDate: string, count: number, scheduleOffsets: number[]): string[] => {
  const dates: string[] = [];
  const d = parseLocalDate(startDate);
  // Advance to first training day at or after startDate
  let offset = 0;
  while (dates.length < count) {
    const testDate = new Date(d);
    testDate.setDate(testDate.getDate() + offset);
    const dow = testDate.getDay(); // 0=Sun
    const monBased = dow === 0 ? 6 : dow - 1;
    if (scheduleOffsets.includes(monBased)) {
      dates.push(formatLocalDate(testDate));
    }
    offset++;
    if (offset > count * 14) break; // safety
  }
  return dates;
};

export const rescheduleProgramDayCascade = async (
  db: SQLiteDatabase,
  params: {
    programDayId: string;
    mode: 'next_training_day' | 'custom_date';
    targetDate?: string;
    scheduleOffsets?: number[];
  },
): Promise<RescheduleResult> => {
  const providedOffsets = params.scheduleOffsets;
  let scheduleOffsets: number[];
  if (providedOffsets) {
    scheduleOffsets = providedOffsets;
  } else {
    const activeCycle = await getCurrentCycle(db);
    scheduleOffsets = getDefaultScheduleOffsets(activeCycle?.trainingDaysPerWeek);
  }

  // Get the program day with its week info
  const dayRow = await db.getFirstAsync<{
    id: string; program_week_id: string; day_number: number; scheduled_date: string | null; title: string;
  }>(
    `SELECT pd.id, pd.program_week_id, pd.day_number, pd.scheduled_date, pd.title
     FROM program_days pd WHERE pd.id = ?`, [params.programDayId],
  );
  if (!dayRow) throw new Error(`Program day not found: ${params.programDayId}`);

  // Check if already completed
  const completedCheck = await db.getFirstAsync<{ id: string }>(
    `SELECT ws.id FROM workout_sessions ws
     WHERE ws.program_day_id = ? AND ws.ended_at IS NOT NULL AND ws.duration_seconds > 0 LIMIT 1`,
    [params.programDayId],
  );
  if (completedCheck) throw new Error('该训练已完成，不能推迟。');

  // Get all uncompleted program days from this day forward, ordered by training sequence
  const weekRow = await db.getFirstAsync<{ program_id: string; week_number: number }>(
    `SELECT program_id, week_number FROM program_weeks WHERE id = ?`, [dayRow.program_week_id],
  );
  if (!weekRow) throw new Error('Program week not found');

  const rows = await db.getAllAsync<{
    id: string; week_number: number; day_number: number; scheduled_date: string | null; title: string;
  }>(
    `SELECT pd.id, pw.week_number, pd.day_number, pd.scheduled_date, pd.title
     FROM program_days pd
     JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE pw.program_id = ?
       AND (pw.week_number > ? OR (pw.week_number = ? AND pd.day_number >= ?))
       AND pd.id NOT IN (
         SELECT ws.program_day_id FROM workout_sessions ws
         WHERE ws.ended_at IS NOT NULL AND ws.duration_seconds > 0 AND ws.program_day_id IS NOT NULL
       )
     ORDER BY pw.week_number ASC, pd.day_number ASC`,
    [weekRow.program_id, weekRow.week_number, weekRow.week_number, dayRow.day_number],
  );

  if (rows.length === 0) return { affectedCount: 0, historyCreatedCount: 0, firstChanges: [] };

  const restDates = await getAllRestDayDates(db);

  // Determine target start date
  let targetStartDate: string;
  if (params.mode === 'next_training_day') {
    const d = parseLocalDate(dayRow.scheduled_date ?? formatLocalDate(new Date()));
    d.setDate(d.getDate() + 1);
    targetStartDate = formatLocalDate(d);
  } else {
    targetStartDate = params.targetDate ?? formatLocalDate(new Date());
  }

  // Honor an explicitly chosen custom date even if it was marked as a rest day.
  if (params.mode === 'custom_date' && restDates.has(targetStartDate)) {
    await removeRestDay(db, targetStartDate);
    restDates.delete(targetStartDate);
  }

  // Only snap to default weekday pattern for 'next_training_day'; honor explicit 'custom_date'
  if (params.mode === 'next_training_day') {
    const targetObj = parseLocalDate(targetStartDate);
    const targetDow = targetObj.getDay();
    const targetMonBased = targetDow === 0 ? 6 : targetDow - 1;
    if (!scheduleOffsets.includes(targetMonBased)) {
      let advance = 0;
      let found = false;
      while (advance < 7) {
        advance++;
        const check = new Date(targetObj);
        check.setDate(check.getDate() + advance);
        const cd = check.getDay();
        const cm = cd === 0 ? 6 : cd - 1;
        if (scheduleOffsets.includes(cm)) {
          targetStartDate = formatLocalDate(check);
          found = true;
          break;
        }
      }
      if (!found) throw new Error('Cannot find next training day');
    }
  }

  // Generate new dates and shift past any rest days while preserving rest spacing.
  const minGapDays = scheduleOffsets.length <= 3 ? 2 : 1;
  const rawDates =
    params.mode === 'custom_date'
      ? (() => {
          const anchor = parseLocalDate(targetStartDate);
          const anchorWeekMonday = getWeekStart(anchor);
          const firstWeekNum = rows[0].week_number;
          const sortedOffsets = [...scheduleOffsets].sort((a, b) => a - b);
          const firstSlotOffset = sortedOffsets[(rows[0].day_number - 1) % sortedOffsets.length] ?? 0;
          return rows.map((row) => {
            const weekDiff = row.week_number - firstWeekNum;
            const slotOffset = sortedOffsets[(row.day_number - 1) % sortedOffsets.length] ?? (row.day_number - 1);
            const candidate = weekDiff === 0 ? new Date(anchor) : new Date(anchorWeekMonday);
            if (weekDiff === 0) {
              candidate.setDate(candidate.getDate() + Math.max(0, slotOffset - firstSlotOffset));
            } else {
              candidate.setDate(candidate.getDate() + weekDiff * 7 + slotOffset);
            }
            return formatLocalDate(candidate);
          });
        })()
      : generateTrainingDates(targetStartDate, rows.length, scheduleOffsets);
  const newDates: string[] = [];
  let lastScheduled: Date | null = null;
  for (const raw of rawDates) {
    let candidate = parseLocalDate(raw);
    if (lastScheduled) {
      const minAllowed = new Date(lastScheduled);
      minAllowed.setDate(minAllowed.getDate() + minGapDays);
      if (candidate.getTime() < minAllowed.getTime()) {
        candidate = minAllowed;
      }
    }
    let restGuard = 0;
    while (restDates.has(formatLocalDate(candidate)) && restGuard < 60) {
      candidate.setDate(candidate.getDate() + 1);
      restGuard++;
    }
    lastScheduled = new Date(candidate);
    newDates.push(formatLocalDate(candidate));
  }

  // Update all in transaction
  const firstChanges: RescheduleResult['firstChanges'] = [];
  const now = new Date().toISOString();
  let historyCount = 0;
  const applyReschedule = async () => {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const newDate = newDates[i];
      if (!newDate) break;
      await db.runAsync(
        `UPDATE program_days SET scheduled_date = ? WHERE id = ?`,
        [newDate, row.id],
      );
      // Write history record for each moved day
      await db.runAsync(
        `INSERT INTO program_day_reschedules (id, program_id, program_day_id, from_date, to_date, operation_type, affected_count, created_at)
         VALUES (?, ?, ?, ?, ?, 'cascade', ?, ?)`,
        [generateId(), weekRow.program_id, row.id, row.scheduled_date ?? '?', newDate, rows.length, now],
      );
      historyCount++;
      if (i < 5) {
        firstChanges.push({
          programDayId: row.id,
          from: row.scheduled_date ?? '?',
          to: newDate,
          label: `W${row.week_number}D${row.day_number}`,
        });
      }
    }
  };

  if (db.withBatchAsync) await db.withBatchAsync(applyReschedule);
  else await applyReschedule();

  return { affectedCount: rows.length, historyCreatedCount: historyCount, firstChanges };
};

// --- Manual Program Editor CRUD & Cloning (P1-4) ---

export interface ManualExerciseDraft {
  id?: string;
  exerciseId: string;
  exerciseNameEn?: string;
  exerciseNameZh?: string;
  orderIndex: number;
  targetSets?: number;
  targetReps?: number;
  targetRepRange?: string;
  targetLoad?: number;
  targetRpe?: number;
  targetPercent?: number;
  notes?: string;
}

export interface ManualDayDraft {
  id?: string;
  dayNumber: number;
  title: string;
  mainFocus?: string;
  estimatedDuration?: number;
  scheduledDate?: string;
  exercises: ManualExerciseDraft[];
}

export interface ManualWeekDraft {
  id?: string;
  weekNumber: number;
  phase: CyclePhase;
  focus?: string;
  notes?: string;
  days: ManualDayDraft[];
}

export interface ManualProgramDraft {
  id?: string;
  name: string;
  type: string;
  goal: string;
  description?: string;
  includesDeload: boolean;
  weeks: ManualWeekDraft[];
}

export const updateProgram = async (
  db: SQLiteDatabase,
  programId: string,
  updates: Partial<Pick<Program, 'name' | 'type' | 'goal' | 'description' | 'durationWeeks' | 'includesDeload'>>,
): Promise<void> => {
  const fields: string[] = [];
  const params: (string | number | null)[] = [];

  if (updates.name !== undefined) {
    fields.push('name = ?');
    params.push(updates.name);
  }
  if (updates.type !== undefined) {
    fields.push('type = ?');
    params.push(updates.type);
  }
  if (updates.goal !== undefined) {
    fields.push('goal = ?');
    params.push(updates.goal);
  }
  if (updates.description !== undefined) {
    fields.push('description = ?');
    params.push(updates.description ?? null);
  }
  if (updates.durationWeeks !== undefined) {
    fields.push('duration_weeks = ?');
    params.push(updates.durationWeeks);
  }
  if (updates.includesDeload !== undefined) {
    fields.push('includes_deload = ?');
    params.push(updates.includesDeload ? 1 : 0);
  }

  if (fields.length === 0) return;
  params.push(programId);
  await db.runAsync(`UPDATE programs SET ${fields.join(', ')} WHERE id = ?`, params);
};

export const loadFullProgramTree = async (
  db: SQLiteDatabase,
  programId: string,
): Promise<ManualProgramDraft | null> => {
  const program = await getProgram(db, programId);
  if (!program) return null;

  const weeks = await getProgramWeeks(db, programId);
  const exerciseRows = await db.getAllAsync<{
    id: string;
    name_en: string;
    name_zh: string;
  }>('SELECT id, name_en, name_zh FROM exercises');
  const exerciseMap = new Map(exerciseRows.map((row) => [row.id, row]));

  const weekDrafts: ManualWeekDraft[] = [];
  for (const week of weeks) {
    const days = await getProgramDays(db, week.id);
    const dayDrafts: ManualDayDraft[] = [];
    for (const day of days) {
      const planned = await getPlannedExercises(db, day.id);
      dayDrafts.push({
        id: day.id,
        dayNumber: day.dayNumber,
        title: day.title,
        mainFocus: day.mainFocus,
        estimatedDuration: day.estimatedDuration,
        scheduledDate: day.scheduledDate,
        exercises: planned.map((ex) => {
          const meta = exerciseMap.get(ex.exerciseId);
          return {
            id: ex.id,
            exerciseId: ex.exerciseId,
            exerciseNameEn: meta?.name_en,
            exerciseNameZh: meta?.name_zh,
            orderIndex: ex.orderIndex,
            targetSets: ex.targetSets,
            targetReps: ex.targetReps,
            targetRepRange: ex.targetRepRange,
            targetLoad: ex.targetLoad,
            targetRpe: ex.targetRpe,
            targetPercent: ex.targetPercent,
            notes: ex.notes,
          };
        }),
      });
    }
    weekDrafts.push({
      id: week.id,
      weekNumber: week.weekNumber,
      phase: week.phase,
      focus: week.focus,
      notes: week.notes,
      days: dayDrafts,
    });
  }

  return {
    id: program.id,
    name: program.name,
    type: program.type,
    goal: program.goal,
    description: program.description,
    includesDeload: program.includesDeload,
    weeks: weekDrafts,
  };
};

export const cloneProgram = async (
  db: SQLiteDatabase,
  sourceProgramId: string,
  newName?: string,
): Promise<Program> => {
  const source = await getProgram(db, sourceProgramId);
  if (!source) {
    throw new Error(`Program not found: ${sourceProgramId}`);
  }

  const weeks = await getProgramWeeks(db, sourceProgramId);
  const createdAt = new Date().toISOString();
  const clonedName = newName?.trim() || `${source.name} (Copy)`;
  let clonedProgram!: Program;

  const performClone = async () => {
    clonedProgram = await createProgram(db, {
      name: clonedName,
      type: source.type,
      goal: source.goal,
      source: 'manual',
      durationWeeks: Math.max(1, weeks.length || source.durationWeeks),
      includesDeload: source.includesDeload,
      description: source.description,
      requiresInstantiation: false,
      createdAt,
    });

    for (const week of weeks) {
      const savedWeek = await createProgramWeek(db, {
        programId: clonedProgram.id,
        weekNumber: week.weekNumber,
        phase: week.phase,
        focus: week.focus,
        notes: week.notes,
      });

      const days = await getProgramDays(db, week.id);
      for (const day of days) {
        const savedDay = await createProgramDay(db, {
          programWeekId: savedWeek.id,
          dayNumber: day.dayNumber,
          title: day.title,
          mainFocus: day.mainFocus,
          estimatedDuration: day.estimatedDuration,
        });

        const plannedExercises = await getPlannedExercises(db, day.id);
        for (const ex of plannedExercises) {
          const savedEx = await createPlannedExercise(db, {
            programDayId: savedDay.id,
            exerciseId: ex.exerciseId,
            orderIndex: ex.orderIndex,
            targetSets: ex.targetSets,
            targetReps: ex.targetReps,
            targetRepRange: ex.targetRepRange,
            targetLoad: ex.targetLoad,
            targetRpe: ex.targetRpe,
            targetPercent: ex.targetPercent,
            accessoryCategory: ex.accessoryCategory,
            notes: ex.notes,
          });

          const plannedSets = await getPlannedSets(db, ex.id);
          if (plannedSets.length > 0) {
            await createPlannedSets(
              db,
              savedEx.id,
              plannedSets.map((ps) => ({
                setNumber: ps.setNumber,
                setLabel: ps.setLabel,
                targetReps: ps.targetReps,
                targetRepRange: ps.targetRepRange,
                targetLoad: ps.targetLoad,
                targetRpe: ps.targetRpe,
                targetPercent: ps.targetPercent,
                baseTargetLoad: ps.baseTargetLoad,
                notes: ps.notes,
              })),
            );
          }
        }
      }
    }
  };

  if (db.withBatchAsync) {
    await db.withBatchAsync(performClone);
  } else {
    await performClone();
  }

  return clonedProgram;
};

/**
 * Atomically creates a new manual program OR updates an existing non-seed program
 * with the full week/day/exercise tree, preserving existing scheduled dates when matching.
 */
export const saveManualProgramTree = async (
  db: SQLiteDatabase,
  draft: ManualProgramDraft,
): Promise<Program> => {
  const trimmedName = draft.name.trim();
  if (!trimmedName) {
    throw new Error('Program name is required');
  }
  if (!draft.weeks.length) {
    throw new Error('Program must contain at least one week');
  }

  const now = new Date().toISOString();
  const normalizedWeeks = draft.weeks.map((week, wIdx) => ({
    ...week,
    weekNumber: wIdx + 1,
    days: week.days.map((day, dIdx) => ({
      ...day,
      dayNumber: dIdx + 1,
      title: day.title.trim() || `Day ${dIdx + 1}`,
      exercises: day.exercises.map((ex, eIdx) => ({
        ...ex,
        orderIndex: eIdx,
      })),
    })),
  }));

  const includesDeload =
    draft.includesDeload || normalizedWeeks.some((w) => w.phase === 'deload');

  let savedProgram!: Program;

  const persistTree = async () => {
    const existing = draft.id ? await getProgram(db, draft.id) : null;
    const isEditingExisting = Boolean(existing && !existing.id.startsWith('seed-program-'));

    // Preserve scheduled dates from existing days if editing in-place
    const existingDateByDayId = new Map<string, string>();
    const existingDateByWeekDay = new Map<string, string>();

    if (isEditingExisting && existing) {
      const oldWeeks = await getProgramWeeks(db, existing.id);
      for (const oldWeek of oldWeeks) {
        const oldDays = await getProgramDays(db, oldWeek.id);
        for (const oldDay of oldDays) {
          if (oldDay.scheduledDate) {
            existingDateByDayId.set(oldDay.id, oldDay.scheduledDate);
            existingDateByWeekDay.set(`${oldWeek.weekNumber}:${oldDay.dayNumber}`, oldDay.scheduledDate);
          }
        }
      }

      // Delete old tree bottom-up (FK safe)
      await db.runAsync(
        `DELETE FROM planned_sets WHERE planned_exercise_id IN (
           SELECT pe.id FROM planned_exercises pe
           JOIN program_days pd ON pd.id = pe.program_day_id
           JOIN program_weeks pw ON pw.id = pd.program_week_id
           WHERE pw.program_id = ?
         )`,
        [existing.id],
      );
      await db.runAsync(
        `DELETE FROM planned_exercises WHERE program_day_id IN (
           SELECT pd.id FROM program_days pd
           JOIN program_weeks pw ON pw.id = pd.program_week_id
           WHERE pw.program_id = ?
         )`,
        [existing.id],
      );
      await db.runAsync(
        `DELETE FROM program_days WHERE program_week_id IN (
           SELECT id FROM program_weeks WHERE program_id = ?
         )`,
        [existing.id],
      );
      await db.runAsync('DELETE FROM program_weeks WHERE program_id = ?', [existing.id]);

      await updateProgram(db, existing.id, {
        name: trimmedName,
        type: draft.type.trim() || existing.type,
        goal: draft.goal.trim() || existing.goal,
        description: draft.description?.trim() ?? '',
        durationWeeks: normalizedWeeks.length,
        includesDeload,
      });

      savedProgram = {
        ...existing,
        name: trimmedName,
        type: draft.type.trim() || existing.type,
        goal: draft.goal.trim() || existing.goal,
        description: draft.description?.trim() ?? '',
        durationWeeks: normalizedWeeks.length,
        includesDeload,
      };
    } else {
      savedProgram = await createProgram(db, {
        name: trimmedName,
        type: draft.type.trim() || 'custom',
        goal: draft.goal.trim() || 'strength',
        source: 'manual',
        durationWeeks: normalizedWeeks.length,
        includesDeload,
        description: draft.description?.trim() || undefined,
        requiresInstantiation: false,
        createdAt: now,
      });
    }

    for (const week of normalizedWeeks) {
      const savedWeek = await createProgramWeek(db, {
        programId: savedProgram.id,
        weekNumber: week.weekNumber,
        phase: week.phase,
        focus: week.focus?.trim() || undefined,
        notes: week.notes?.trim() || undefined,
      });

      for (const day of week.days) {
        const preservedDate =
          day.scheduledDate ??
          (day.id ? existingDateByDayId.get(day.id) : undefined) ??
          existingDateByWeekDay.get(`${week.weekNumber}:${day.dayNumber}`);

        const savedDay = await createProgramDay(db, {
          programWeekId: savedWeek.id,
          dayNumber: day.dayNumber,
          title: day.title,
          mainFocus: day.mainFocus?.trim() || undefined,
          estimatedDuration: day.estimatedDuration ?? 75,
          scheduledDate: preservedDate,
        });

        for (const ex of day.exercises) {
          await createPlannedExercise(db, {
            programDayId: savedDay.id,
            exerciseId: ex.exerciseId,
            orderIndex: ex.orderIndex,
            targetSets: ex.targetSets,
            targetReps: ex.targetReps,
            targetRepRange: ex.targetRepRange?.trim() || undefined,
            targetLoad: ex.targetLoad,
            targetRpe: ex.targetRpe,
            targetPercent: ex.targetPercent,
            notes: ex.notes?.trim() || undefined,
          });
        }
      }
    }
  };

  if (db.withBatchAsync) {
    await db.withBatchAsync(persistTree);
  } else {
    await persistTree();
  }

  return savedProgram;
};
