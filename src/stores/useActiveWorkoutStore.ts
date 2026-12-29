import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import { Platform } from 'react-native';
import { create } from 'zustand';

import type { CyclePhase, Exercise, WorkoutExercise, WorkoutSession, WorkoutSet } from '@/src/domain/types';
import i18n from '@/src/i18n';
import { computeNextExercisePrescription, type PreviousWorkingSet } from '@/src/lib/exerciseProgression';
import { calculateCompletionRate, calculateTotalVolume } from '@/src/lib/volume';
import {
  addWorkoutExercise,
  addWorkoutSet,
  completeWorkoutSession,
  createWorkoutSession,
  deleteWorkoutExercise,
  deleteWorkoutSet,
  getExerciseById,
  getSessionSets,
  getWorkoutExercises,
  getWorkoutSession,
  updateWorkoutSet,
} from '@/src/repositories';
import { advanceCycleDay, getPlannedExercises, getPlannedSets } from '@/src/repositories/programRepository';
import { updateWorkoutExerciseOrder } from '@/src/repositories/workoutRepository';
import { scopedStorageKey } from '@/src/lib/storageNamespace';
import { useTimerStore } from './useTimerStore';

type ActiveWorkoutExercise = WorkoutExercise & { exercise: Exercise; sets: WorkoutSet[] };

interface ActiveWorkoutState {
  session: WorkoutSession | null;
  exercises: ActiveWorkoutExercise[];
  isActive: boolean;
  startWorkout: (db: SQLiteDatabase, date?: string) => Promise<void>;
  startWorkoutFromProgram: (db: SQLiteDatabase, programDayId: string) => Promise<void>;
  loadWorkout: (db: SQLiteDatabase, sessionId: string, shouldApply?: () => boolean) => Promise<void>;
  patchSession: (updates: Partial<WorkoutSession>) => void;
  addExercise: (db: SQLiteDatabase, exerciseId: string) => Promise<void>;
  removeExercise: (db: SQLiteDatabase, workoutExerciseId: string) => Promise<void>;
  reorderExercise: (fromIndex: number, toIndex: number, db?: SQLiteDatabase | null) => void;
  addSet: (db: SQLiteDatabase, workoutExerciseId: string) => Promise<void>;
  addWarmupSets: (
    db: SQLiteDatabase,
    workoutExerciseId: string,
    specs: Array<{ weightKg: number; reps: number }>,
  ) => Promise<number>;
  removeSet: (db: SQLiteDatabase, workoutExerciseId: string, setId: string) => Promise<void>;
  updateSet: (db: SQLiteDatabase, setId: string, updates: Partial<WorkoutSet>) => Promise<void>;
  completeSet: (db: SQLiteDatabase, setId: string) => Promise<void>;
  completeWorkout: (db: SQLiteDatabase) => Promise<WorkoutSession>;
  discardWorkout: (db: SQLiteDatabase) => Promise<void>;
  clearActiveSessionIfMatches: (sessionId: string) => void;
  hydrateActiveWorkout: (db: SQLiteDatabase) => Promise<WorkoutSession | null>;
  getTotalVolume: () => number;
  getCompletionRate: () => number;
  getSetsCompleted: () => number;
  getSetsTotal: () => number;
}

const emptyWorkoutState = {
  session: null,
  exercises: [],
  isActive: false,
};

const ACTIVE_SESSION_KEY = 'powerlog-active-session';
// Native keeps the ID across route changes; SQLite provides the cold-start fallback.
let nativeActiveSessionId: string | null = null;

const addingSetFor = new Set<string>();

const getTodayLocalDate = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const persistActiveSession = (sessionId: string | null) => {
  if (Platform.OS !== 'web') {
    nativeActiveSessionId = sessionId;
    return;
  }
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const storageKey = scopedStorageKey(ACTIVE_SESSION_KEY);
      if (sessionId) window.localStorage.setItem(storageKey, sessionId);
      else window.localStorage.removeItem(storageKey);
    } catch { /* ignore */ }
  }
};

export const getPersistedActiveSessionId = (): string | null => {
  if (Platform.OS !== 'web') return nativeActiveSessionId;
  if (typeof window !== 'undefined' && window.localStorage) {
    try { return window.localStorage.getItem(scopedStorageKey(ACTIVE_SESSION_KEY)); }
    catch { return null; }
  }
  return null;
};

export const getPersistedActiveSession = getPersistedActiveSessionId;

export const clearPersistedActiveSession = (): void => {
  persistActiveSession(null);
};

const getSessionDuration = (session: WorkoutSession): number => {
  const startMs = new Date(session.startedAt).getTime();
  if (!Number.isFinite(startMs)) {
    return 0;
  }

  return Math.max(0, Math.floor((Date.now() - startMs) / 1000));
};

const loadLastCompletedWorkingSets = async (
  db: SQLiteDatabase,
  exerciseId: string,
): Promise<PreviousWorkingSet[]> => {
  try {
    const latestRow = await db.getFirstAsync<{ session_id: string }>(
      `SELECT s.id AS session_id
       FROM workout_sessions s
       INNER JOIN workout_exercises we ON we.workout_session_id = s.id
       INNER JOIN workout_sets ws ON ws.workout_exercise_id = we.id
       WHERE we.exercise_id = ?
         AND s.ended_at IS NOT NULL
         AND ws.completed = 1
         AND ws.is_warmup = 0
         AND ws.actual_weight IS NOT NULL
         AND ws.actual_weight > 0
       ORDER BY s.date DESC, s.started_at DESC
       LIMIT 1`,
      [exerciseId],
    );

    if (!latestRow?.session_id) {
      return [];
    }

    const rows = await db.getAllAsync<{
      actual_weight: number | null;
      actual_reps: number | null;
      actual_rpe: number | null;
    }>(
      `SELECT ws.actual_weight, ws.actual_reps, ws.actual_rpe
       FROM workout_sets ws
       INNER JOIN workout_exercises we ON ws.workout_exercise_id = we.id
       WHERE we.workout_session_id = ?
         AND we.exercise_id = ?
         AND ws.completed = 1
         AND ws.is_warmup = 0
         AND ws.actual_weight IS NOT NULL
         AND ws.actual_weight > 0
       ORDER BY ws.set_number ASC`,
      [latestRow.session_id, exerciseId],
    );

    return (rows ?? []).map((row) => ({
      actualWeight: row.actual_weight,
      actualReps: row.actual_reps,
      actualRpe: row.actual_rpe,
    }));
  } catch {
    return [];
  }
};

export const useActiveWorkoutStore = create<ActiveWorkoutState>((set, get) => ({
  ...emptyWorkoutState,

  startWorkout: async (db, date?) => {
    const now = new Date().toISOString();
    const workoutDate = date ?? getTodayLocalDate();
    const session = await createWorkoutSession(db, {
      date: workoutDate,
      startedAt: now,
      aiSummaryStatus: 'not_requested',
    });

    set({ session, exercises: [], isActive: true });
    persistActiveSession(session.id);
    useTimerStore.getState().startFrom(session.startedAt);
  },

  startWorkoutFromProgram: async (db, programDayId) => {
    // Prevent duplicate active sessions for the same program day.
    const existingRow = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM workout_sessions WHERE program_day_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
      [programDayId],
    );
    if (existingRow?.id) {
      await get().loadWorkout(db, existingRow.id);
      const loaded = get().session;
      if (loaded && !loaded.endedAt) {
        persistActiveSession(loaded.id);
        useTimerStore.getState().startFrom(loaded.startedAt);
        return;
      }
    }

    const now = new Date().toISOString();
    // Use the program day's scheduled date, fall back to today
    const dayRow = await db.getFirstAsync<{ scheduled_date: string | null; phase: string | null }>(
      `SELECT pd.scheduled_date AS scheduled_date, pw.phase AS phase
       FROM program_days pd
       LEFT JOIN program_weeks pw ON pd.program_week_id = pw.id
       WHERE pd.id = ?`,
      [programDayId],
    );
    const workoutDate = dayRow?.scheduled_date ?? getTodayLocalDate();
    const session = await createWorkoutSession(db, {
      programDayId,
      date: workoutDate,
      startedAt: now,
      aiSummaryStatus: 'not_requested',
    });

    const plannedExercises = await getPlannedExercises(db, programDayId);
    const exercises: ActiveWorkoutExercise[] = [];

    for (const pe of plannedExercises) {
      const exercise = await getExerciseById(db, pe.exerciseId);
      if (!exercise) continue;

      // Read planned_sets for per-set differentiation (Brad program) before creating the exercise
      // so we can tell whether an explicit target load already exists.
      const plannedSets = await getPlannedSets(db, pe.id);

      const hasExplicitLoad =
        plannedSets.length > 0
          ? plannedSets.some((ps) => typeof ps.targetLoad === 'number' && ps.targetLoad > 0)
          : typeof pe.targetLoad === 'number' && pe.targetLoad > 0;

      let autoPrescription: ReturnType<typeof computeNextExercisePrescription> | null = null;

      if (!hasExplicitLoad) {
        const previousSets = await loadLastCompletedWorkingSets(db, pe.exerciseId);
        autoPrescription = computeNextExercisePrescription({
          previousSets,
          equipment: exercise.equipment,
          exerciseRole: exercise.role,
          muscleGroups: exercise.muscleGroups,
          targetSets: plannedSets.length > 0 ? plannedSets.length : (pe.targetSets ?? 1),
          targetReps: plannedSets[0]?.targetReps ?? pe.targetReps,
          targetRepRange: plannedSets[0]?.targetRepRange ?? pe.targetRepRange,
          targetRpe: plannedSets[0]?.targetRpe ?? pe.targetRpe,
          phase: dayRow?.phase as CyclePhase | undefined,
        });
      }

      const autoNote = autoPrescription
        ? (i18n.language?.startsWith('en') ? autoPrescription.noteEn : autoPrescription.noteZh)
        : null;
      const noteParts: string[] = [];
      if (pe.notes) noteParts.push(pe.notes);
      if (autoNote) noteParts.push(autoNote);

      const workoutExercise = await addWorkoutExercise(db, {
        workoutSessionId: session.id,
        exerciseId: pe.exerciseId,
        plannedExerciseId: pe.id,
        orderIndex: pe.orderIndex,
        notes: noteParts.length > 0 ? noteParts.join('; ') : undefined,
      });

      const sets: WorkoutSet[] = [];

      if (plannedSets.length > 0) {
        for (const ps of plannedSets) {
          const explicitLoad = ps.targetLoad ?? null;
          const explicitReps = ps.targetReps ?? null;
          const resolvedWeight = explicitLoad ?? autoPrescription?.recommendedWeight ?? undefined;
          const resolvedReps =
            (explicitLoad != null ? explicitReps : autoPrescription?.recommendedReps ?? explicitReps) ?? undefined;

          const noteParts: string[] = [];
          if (ps.notes) noteParts.push(ps.notes);
          if (ps.adjustmentReason) noteParts.push(`AI ${ps.adjustmentReason}`);

          const set = await addWorkoutSet(db, {
            workoutExerciseId: workoutExercise.id,
            setNumber: ps.setNumber,
            setLabel: ps.setLabel,
            plannedWeight: resolvedWeight,
            plannedReps: resolvedReps,
            plannedRepRange: ps.targetRepRange ?? undefined,
            plannedRpe: ps.targetRpe ?? undefined,
            plannedPercent: ps.targetPercent ?? undefined,
            actualWeight: resolvedWeight,
            actualReps: resolvedReps,
            completed: false,
            isWarmup: false,
            notes: noteParts.length > 0 ? noteParts.join('; ') : undefined,
          });
          sets.push(set);
        }
      } else {
        // Fallback: exercise-level uniform sets (AI-generated programs, old plans)
        const targetSets = pe.targetSets ?? 1;
        const explicitLoad = pe.targetLoad ?? null;
        const explicitReps = pe.targetReps ?? null;
        const resolvedWeight = explicitLoad ?? autoPrescription?.recommendedWeight ?? undefined;
        const resolvedReps =
          (explicitLoad != null ? explicitReps : autoPrescription?.recommendedReps ?? explicitReps) ?? undefined;

        for (let i = 0; i < targetSets; i++) {
          const set = await addWorkoutSet(db, {
            workoutExerciseId: workoutExercise.id,
            setNumber: i + 1,
            plannedWeight: resolvedWeight,
            plannedReps: resolvedReps,
            plannedRepRange: pe.targetRepRange ?? undefined,
            plannedRpe: pe.targetRpe ?? undefined,
            plannedPercent: pe.targetPercent ?? undefined,
            actualWeight: resolvedWeight,
            actualReps: resolvedReps,
            completed: false,
            isWarmup: false,
          });
          sets.push(set);
        }
      }

      exercises.push({ ...workoutExercise, exercise, sets });
    }

    set({ session, exercises, isActive: true });
    persistActiveSession(session.id);
    useTimerStore.getState().startFrom(session.startedAt);
  },

  loadWorkout: async (db, sessionId, shouldApply = () => true) => {
    const session = await getWorkoutSession(db, sessionId);

    if (!shouldApply()) return;
    if (!session) {
      set(emptyWorkoutState);
      return;
    }

    const workoutExercises = await getWorkoutExercises(db, sessionId);
    // Single query for all session sets (fixes N+1: was called once per exercise)
    const allSets = await getSessionSets(db, sessionId);
    const exercises = await Promise.all(
      workoutExercises.map(async (workoutExercise) => {
        const exercise = await getExerciseById(db, workoutExercise.exerciseId);
        const resolvedExercise: Exercise = exercise ?? {
          id: workoutExercise.exerciseId,
          nameEn: 'Deleted Exercise',
          nameZh: '已删除动作',
          category: 'bodyweight',
          liftFamily: 'accessory',
          role: 'accessory',
          muscleGroups: [],
          isCustom: true,
        };

        return {
          ...workoutExercise,
          exercise: resolvedExercise,
          sets: allSets.filter((workoutSet) => workoutSet.workoutExerciseId === workoutExercise.id),
        };
      }),
    );

    if (!shouldApply()) return;

    if (!session.endedAt) {
      persistActiveSession(session.id);
    }
    set({ session, exercises, isActive: !session.endedAt });
  },

  patchSession: (updates) =>
    set((state) => state.session ? { session: { ...state.session, ...updates, id: state.session.id } } : state),

  addExercise: async (db, exerciseId) => {
    const { session, exercises } = get();

    if (!session) {
      throw new Error('Cannot add exercise without an active workout session.');
    }

    const exercise = await getExerciseById(db, exerciseId);

    if (!exercise) {
      throw new Error(`Exercise not found: ${exerciseId}`);
    }

    const nextOrderIndex = exercises.reduce((max, item) => Math.max(max, item.orderIndex), -1) + 1;

    const workoutExercise = await addWorkoutExercise(db, {
      workoutSessionId: session.id,
      exerciseId,
      orderIndex: nextOrderIndex,
    });
    const firstSet = await addWorkoutSet(db, {
      workoutExerciseId: workoutExercise.id,
      setNumber: 1,
      completed: false,
      isWarmup: false,
    });

    set((state) => {
      if (state.session?.id !== session.id) return state;
      return { exercises: [...state.exercises, { ...workoutExercise, exercise, sets: [firstSet] }] };
    });
  },

  removeExercise: async (db, workoutExerciseId) => {
    await deleteWorkoutExercise(db, workoutExerciseId);

    set((state) => ({
      exercises: state.exercises.filter((exercise) => exercise.id !== workoutExerciseId),
    }));
  },

  reorderExercise: (fromIndex, toIndex, db) => {
    const exercises = get().exercises;

    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= exercises.length ||
      toIndex >= exercises.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    const reordered = [...exercises];
    const [movedExercise] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, movedExercise);

    set({
      exercises: reordered.map((exercise, index) => ({
        ...exercise,
        orderIndex: index,
      })),
    });

    const orderedIds = reordered.map((ex) => ex.id);
    if (db) {
      void updateWorkoutExerciseOrder(db, orderedIds).catch(() => undefined);
    }
  },

  addSet: async (db, workoutExerciseId) => {
    if (addingSetFor.has(workoutExerciseId)) {
      return;
    }

    addingSetFor.add(workoutExerciseId);

    try {
      const workoutExercise = get().exercises.find((exercise) => exercise.id === workoutExerciseId);

      if (!workoutExercise) {
        throw new Error(`Workout exercise not found: ${workoutExerciseId}`);
      }

      const maxSetNumber = workoutExercise.sets.reduce((max, s) => Math.max(max, s.setNumber), 0);
      const setNumber = maxSetNumber + 1;

      const savedSet = await addWorkoutSet(db, {
        workoutExerciseId,
        setNumber,
        completed: false,
        isWarmup: false,
      });

      set((state) => ({
        exercises: state.exercises.map((exercise) =>
          exercise.id === workoutExerciseId ? { ...exercise, sets: [...exercise.sets, savedSet] } : exercise,
        ),
      }));
    } finally {
      addingSetFor.delete(workoutExerciseId);
    }
  },

  addWarmupSets: async (db, workoutExerciseId, specs) => {
    if (!specs.length || addingSetFor.has(workoutExerciseId)) {
      return 0;
    }

    addingSetFor.add(workoutExerciseId);
    try {
      const workoutExercise = get().exercises.find((exercise) => exercise.id === workoutExerciseId);
      if (!workoutExercise) {
        throw new Error(`Workout exercise not found: ${workoutExerciseId}`);
      }

      const existingWarmups = workoutExercise.sets.filter((s) => s.isWarmup);
      const existingWorking = workoutExercise.sets.filter((s) => !s.isWarmup);
      const insertedWarmups: WorkoutSet[] = [];

      const apply = async () => {
        // Shift existing sets up first so inserted warmup sets take numbers 1..k cleanly
        const totalWarmups = existingWarmups.length + specs.length;
        for (let i = 0; i < existingWorking.length; i += 1) {
          const targetSetNumber = totalWarmups + i + 1;
          if (existingWorking[i].setNumber !== targetSetNumber) {
            await db.runAsync('UPDATE workout_sets SET set_number = ? WHERE id = ?', [
              targetSetNumber,
              existingWorking[i].id,
            ]);
          }
        }

        for (let i = 0; i < specs.length; i += 1) {
          const spec = specs[i];
          const setNumber = existingWarmups.length + i + 1;
          const saved = await addWorkoutSet(db, {
            workoutExerciseId,
            setNumber,
            setLabel: 'Warm-up',
            plannedWeight: spec.weightKg,
            actualWeight: spec.weightKg,
            plannedReps: spec.reps,
            actualReps: spec.reps,
            completed: false,
            isWarmup: true,
          });
          insertedWarmups.push(saved);
        }
      };

      if (db.withBatchAsync) {
        await db.withBatchAsync(apply);
      } else {
        await apply();
      }

      const nextWarmups = [...existingWarmups, ...insertedWarmups].map((s, idx) => ({
        ...s,
        setNumber: idx + 1,
      }));
      const nextWorking = existingWorking.map((s, idx) => ({
        ...s,
        setNumber: nextWarmups.length + idx + 1,
      }));
      const combined = [...nextWarmups, ...nextWorking];

      set((state) => ({
        exercises: state.exercises.map((exercise) =>
          exercise.id === workoutExerciseId ? { ...exercise, sets: combined } : exercise,
        ),
      }));

      return insertedWarmups.length;
    } finally {
      addingSetFor.delete(workoutExerciseId);
    }
  },

  removeSet: async (db, workoutExerciseId, setId) => {
    await deleteWorkoutSet(db, setId);

    set((state) => ({
      exercises: state.exercises.map((exercise) =>
        exercise.id === workoutExerciseId
          ? { ...exercise, sets: exercise.sets.filter((s) => s.id !== setId) }
          : exercise,
      ),
    }));
  },

  updateSet: async (db, setId, updates) => {
    await updateWorkoutSet(db, setId, updates);

    set((state) => ({
      exercises: state.exercises.map((exercise) => ({
        ...exercise,
        sets: exercise.sets.map((workoutSet) =>
          workoutSet.id === setId ? { ...workoutSet, ...updates, id: workoutSet.id } : workoutSet,
        ),
      })),
    }));
  },

  completeSet: async (db, setId) => {
    await get().updateSet(db, setId, { completed: true });
  },

  completeWorkout: async (db) => {
    const { session } = get();

    if (!session) {
      throw new Error('Cannot complete workout without an active workout session.');
    }

    if (session.endedAt) {
      set({ isActive: false });
      persistActiveSession(null);
      useTimerStore.getState().reset();
      return session;
    }

    const endedAt = new Date().toISOString();
    const durationSeconds = getSessionDuration(session);
    const completionRate = get().getCompletionRate();
    const totalVolume = get().getTotalVolume();

    await completeWorkoutSession(db, session.id, endedAt, durationSeconds, completionRate, totalVolume);

    const completedSession: WorkoutSession = {
      ...session,
      endedAt,
      durationSeconds,
      completionRate,
      totalVolume,
    };

    set({ session: completedSession, isActive: false });
    persistActiveSession(null);
    useTimerStore.getState().reset();

    if (session.programDayId) {
      await advanceCycleDay(db);
    }

    return completedSession;
  },

  discardWorkout: async (db) => {
    const { session, exercises } = get();

    if (!session) {
      set(emptyWorkoutState);
      persistActiveSession(null);
      useTimerStore.getState().reset();
      return;
    }

    if (session.endedAt) {
      set(emptyWorkoutState);
      persistActiveSession(null);
      useTimerStore.getState().reset();
      return;
    }

    await Promise.all(exercises.map((exercise) => deleteWorkoutExercise(db, exercise.id)));
    await completeWorkoutSession(db, session.id, new Date().toISOString(), 0, 0, 0);

    set(emptyWorkoutState);
    persistActiveSession(null);
    useTimerStore.getState().reset();
  },

  clearActiveSessionIfMatches: (sessionId) => {
    const storeMatches = get().session?.id === sessionId;
    const persistedMatch = getPersistedActiveSession() === sessionId;

    if (storeMatches) {
      set(emptyWorkoutState);
    }

    if (persistedMatch) {
      persistActiveSession(null);
    }

    if (storeMatches || persistedMatch) {
      useTimerStore.getState().reset();
    }
  },

  hydrateActiveWorkout: async (db) => {
    const initialState = get();
    const { isActive, session } = initialState;
    // Navigation can finish loading another workout while these reads are pending.
    const isCurrent = () => get() === initialState;

    // 1. Store already holds an active session: verify against the database.
    if (isActive && session && !session.endedAt) {
      const existing = await getWorkoutSession(db, session.id);
      if (!isCurrent()) return null;

      if (existing && !existing.endedAt) {
        persistActiveSession(existing.id);
        if (!useTimerStore.getState().isRunning) {
          useTimerStore.getState().startFrom(existing.startedAt);
        }
        useTimerStore.getState().hydrateRest();
        return existing;
      }

      // Deleted or ended in the database: clear everything.
      set(emptyWorkoutState);
      persistActiveSession(null);
      useTimerStore.getState().reset();
      return null;
    }

    // 2. Persisted (web localStorage) session id.
    const persistedId = getPersistedActiveSession();
    if (persistedId) {
      const existing = await getWorkoutSession(db, persistedId);
      if (!isCurrent()) return null;
      if (existing && !existing.endedAt) {
        await get().loadWorkout(db, existing.id, isCurrent);
        const loaded = get().session;
        if (loaded?.id !== existing.id || loaded.endedAt) return null;
        useTimerStore.getState().startFrom(loaded.startedAt);
        useTimerStore.getState().hydrateRest();
        return loaded;
      }
      persistActiveSession(null);
    }

    // 3. Fallback: today's unfinished session (e.g. localStorage cleared / other device).
    const today = getTodayLocalDate();
    const todayActive = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM workout_sessions WHERE date = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
      [today],
    );
    if (isCurrent() && todayActive?.id) {
      await get().loadWorkout(db, todayActive.id, isCurrent);
      const loaded = get().session;
      if (loaded?.id === todayActive.id && !loaded.endedAt) {
        useTimerStore.getState().startFrom(loaded.startedAt);
        useTimerStore.getState().hydrateRest();
        return loaded;
      }
    }

    return null;
  },

  getTotalVolume: () => calculateTotalVolume(get().exercises.flatMap((exercise) => exercise.sets)),

  getCompletionRate: () => calculateCompletionRate(get().exercises.flatMap((exercise) => exercise.sets)),

  // Live progress includes warm-up sets; saved completion uses working sets.
  getSetsCompleted: () =>
    get().exercises.reduce(
      (total, exercise) => total + exercise.sets.filter((workoutSet) => workoutSet.completed).length,
      0,
    ),
  getSetsTotal: () => get().exercises.reduce((total, exercise) => total + exercise.sets.length, 0),
}));

export type { ActiveWorkoutExercise, ActiveWorkoutState };
