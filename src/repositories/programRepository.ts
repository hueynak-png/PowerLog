import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type {
  CyclePhase,
  PlannedExercise,
  Program,
  ProgramDay,
  ProgramSource,
  ProgramWeek,
} from '@/src/domain/types';
import generateId from '@/src/lib/uuid';

import { createPlannedSets, getPlannedSets } from './plannedSetRepository';

export * from './plannedSetRepository';
export * from './scheduleRepository';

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

// --- Manual Program Editor CRUD & Cloning ---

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
