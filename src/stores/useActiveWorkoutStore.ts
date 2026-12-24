import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import { Platform } from 'react-native';
import { create } from 'zustand';

import type { Exercise, WorkoutExercise, WorkoutSession, WorkoutSet } from '@/src/domain/types';
import { calculateSetVolume } from '@/src/lib/volume';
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
import { scopedStorageKey } from '@/src/lib/storageNamespace';
import { useTimerStore } from './useTimerStore';

type ActiveWorkoutExercise = WorkoutExercise & { exercise: Exercise; sets: WorkoutSet[] };

interface ActiveWorkoutState {
  session: WorkoutSession | null;
  exercises: ActiveWorkoutExercise[];
  isActive: boolean;
  startWorkout: (db: SQLiteDatabase, date?: string) => Promise<void>;
  startWorkoutFromProgram: (db: SQLiteDatabase, programDayId: string) => Promise<void>;
  loadWorkout: (db: SQLiteDatabase, sessionId: string) => Promise<void>;
  addExercise: (db: SQLiteDatabase, exerciseId: string) => Promise<void>;
  removeExercise: (db: SQLiteDatabase, workoutExerciseId: string) => Promise<void>;
  reorderExercise: (fromIndex: number, toIndex: number) => void;
  addSet: (db: SQLiteDatabase, workoutExerciseId: string) => Promise<void>;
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

const addingSetFor = new Set<string>();

const getTodayLocalDate = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const persistActiveSession = (sessionId: string | null) => {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      const storageKey = scopedStorageKey(ACTIVE_SESSION_KEY);
      if (sessionId) window.localStorage.setItem(storageKey, sessionId);
      else window.localStorage.removeItem(storageKey);
    } catch { /* ignore */ }
  }
};

export const getPersistedActiveSession = (): string | null => {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try { return window.localStorage.getItem(scopedStorageKey(ACTIVE_SESSION_KEY)); }
    catch { return null; }
  }
  return null;
};

export const clearPersistedActiveSession = (): void => {
  persistActiveSession(null);
};

const getSetVolume = (set: WorkoutSet): number => {
  if (!set.completed) {
    return 0;
  }

  return calculateSetVolume(set.actualWeight ?? set.plannedWeight ?? 0, set.actualReps ?? set.plannedReps ?? 0);
};

const getSessionDuration = (session: WorkoutSession): number => {
  const startMs = new Date(session.startedAt).getTime();
  if (!Number.isFinite(startMs)) {
    return 0;
  }

  return Math.max(0, Math.floor((Date.now() - startMs) / 1000));
};

export const useActiveWorkoutStore = create<ActiveWorkoutState>((set, get) => ({
  ...emptyWorkoutState,

  startWorkout: async (db, date?) => {
    const now = new Date().toISOString();
    const workoutDate = date ?? now.slice(0, 10);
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
    const dayRow = await db.getFirstAsync<{ scheduled_date: string | null }>(
      'SELECT scheduled_date FROM program_days WHERE id = ?', [programDayId],
    );
    const workoutDate = dayRow?.scheduled_date ?? now.slice(0, 10);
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

      const workoutExercise = await addWorkoutExercise(db, {
        workoutSessionId: session.id,
        exerciseId: pe.exerciseId,
        plannedExerciseId: pe.id,
        orderIndex: pe.orderIndex,
        notes: pe.notes ?? undefined,
      });

      const sets: WorkoutSet[] = [];

      // Read planned_sets for per-set differentiation (Brad program)
      const plannedSets = await getPlannedSets(db, pe.id);

      if (plannedSets.length > 0) {
        for (const ps of plannedSets) {
          const noteParts = [];
          if (ps.notes) noteParts.push(ps.notes);
          if (ps.adjustmentReason) noteParts.push(`AI ${ps.adjustmentReason}`);

          const set = await addWorkoutSet(db, {
            workoutExerciseId: workoutExercise.id,
            setNumber: ps.setNumber,
            setLabel: ps.setLabel,
            plannedWeight: ps.targetLoad ?? undefined,
            plannedReps: ps.targetReps ?? undefined,
            plannedRepRange: ps.targetRepRange ?? undefined,
            plannedRpe: ps.targetRpe ?? undefined,
            plannedPercent: ps.targetPercent ?? undefined,
            actualWeight: ps.targetLoad ?? undefined,
            actualReps: ps.targetReps ?? undefined,
            completed: false,
            isWarmup: false,
            notes: noteParts.length > 0 ? noteParts.join('; ') : undefined,
          });
          sets.push(set);
        }
      } else {
        // Fallback: exercise-level uniform sets (AI-generated programs, old plans)
        const targetSets = pe.targetSets ?? 1;
        for (let i = 0; i < targetSets; i++) {
          const set = await addWorkoutSet(db, {
            workoutExerciseId: workoutExercise.id,
            setNumber: i + 1,
            plannedWeight: pe.targetLoad ?? undefined,
            plannedReps: pe.targetReps ?? undefined,
            plannedRepRange: pe.targetRepRange ?? undefined,
            plannedRpe: pe.targetRpe ?? undefined,
            plannedPercent: pe.targetPercent ?? undefined,
            actualWeight: pe.targetLoad ?? undefined,
            actualReps: pe.targetReps ?? undefined,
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

  loadWorkout: async (db, sessionId) => {
    const session = await getWorkoutSession(db, sessionId);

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

    set({ session, exercises, isActive: !session.endedAt });

    if (session && !session.endedAt) {
      persistActiveSession(session.id);
    }
  },

  addExercise: async (db, exerciseId) => {
    const { session, exercises } = get();

    if (!session) {
      throw new Error('Cannot add exercise without an active workout session.');
    }

    const exercise = await getExerciseById(db, exerciseId);

    if (!exercise) {
      throw new Error(`Exercise not found: ${exerciseId}`);
    }

    const workoutExercise = await addWorkoutExercise(db, {
      workoutSessionId: session.id,
      exerciseId,
      orderIndex: exercises.length,
    });
    const firstSet = await addWorkoutSet(db, {
      workoutExerciseId: workoutExercise.id,
      setNumber: 1,
      completed: false,
      isWarmup: false,
    });

    set((state) => ({
      exercises: [...state.exercises, { ...workoutExercise, exercise, sets: [firstSet] }],
    }));
  },

  removeExercise: async (db, workoutExerciseId) => {
    await deleteWorkoutExercise(db, workoutExerciseId);

    set((state) => ({
      exercises: state.exercises.filter((exercise) => exercise.id !== workoutExerciseId),
    }));
  },

  reorderExercise: (fromIndex, toIndex) => {
    set((state) => {
      const exercises = state.exercises;

      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= exercises.length ||
        toIndex >= exercises.length ||
        fromIndex === toIndex
      ) {
        return state;
      }

      const newExercises = [...exercises];
      const [movedExercise] = newExercises.splice(fromIndex, 1);
      newExercises.splice(toIndex, 0, movedExercise);

      return {
        exercises: newExercises.map((exercise, index) => ({
          ...exercise,
          orderIndex: index,
        })),
      };
    });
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
    const { isActive, session } = get();

    // 1. Store already holds an active session: verify against the database.
    if (isActive && session && !session.endedAt) {
      const existing = await getWorkoutSession(db, session.id);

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
      if (existing && !existing.endedAt) {
        await get().loadWorkout(db, existing.id);
        useTimerStore.getState().startFrom(existing.startedAt);
        useTimerStore.getState().hydrateRest();
        return existing;
      }
      persistActiveSession(null);
    }

    // 3. Fallback: today's unfinished session (e.g. localStorage cleared / other device).
    const today = getTodayLocalDate();
    const todayActive = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM workout_sessions WHERE date = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
      [today],
    );
    if (todayActive?.id) {
      await get().loadWorkout(db, todayActive.id);
      const loaded = get().session;
      if (loaded && !loaded.endedAt) {
        persistActiveSession(loaded.id);
        useTimerStore.getState().startFrom(loaded.startedAt);
        useTimerStore.getState().hydrateRest();
        return loaded;
      }
    }

    return null;
  },

  getTotalVolume: () =>
    get().exercises.reduce(
      (total, exercise) => total + exercise.sets.reduce((exerciseTotal, set) => exerciseTotal + getSetVolume(set), 0),
      0,
    ),

  getCompletionRate: () => {
    const total = get().getSetsTotal();

    if (total === 0) {
      return 0;
    }

    return get().getSetsCompleted() / total;
  },

  getSetsCompleted: () =>
    get().exercises.reduce(
      (total, exercise) => total + exercise.sets.filter((workoutSet) => workoutSet.completed).length,
      0,
    ),
  getSetsTotal: () => get().exercises.reduce((total, exercise) => total + exercise.sets.length, 0),
}));

export type { ActiveWorkoutExercise, ActiveWorkoutState };
