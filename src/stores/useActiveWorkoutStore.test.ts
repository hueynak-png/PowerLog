import type { PowerLogDatabase } from '@/src/db/types';
import type { Exercise, WorkoutExercise, WorkoutSession, WorkoutSet } from '@/src/domain/types';
import * as programRepository from '@/src/repositories/programRepository';
import * as repositories from '@/src/repositories';

import type { ActiveWorkoutExercise } from './useActiveWorkoutStore';
import { clearPersistedActiveSession, getPersistedActiveSessionId, useActiveWorkoutStore } from './useActiveWorkoutStore';
import { useTimerStore } from './useTimerStore';

jest.mock('@/src/repositories', () => ({
  addWorkoutExercise: jest.fn(),
  addWorkoutSet: jest.fn(),
  completeWorkoutSession: jest.fn(),
  createWorkoutSession: jest.fn(),
  deleteWorkoutExercise: jest.fn(),
  deleteWorkoutSet: jest.fn(),
  getExerciseById: jest.fn(),
  getSessionSets: jest.fn(),
  getWorkoutExercises: jest.fn(),
  getWorkoutSession: jest.fn(),
  updateWorkoutSet: jest.fn(),
}));

jest.mock('@/src/repositories/programRepository', () => ({
  advanceCycleDay: jest.fn(),
  getPlannedExercises: jest.fn(),
  getPlannedSets: jest.fn(),
}));

const mockedRepositories = repositories as jest.Mocked<typeof repositories>;
const mockedProgramRepository = programRepository as jest.Mocked<typeof programRepository>;

interface MockDb {
  getFirstAsync: jest.Mock;
}

const createMockDb = (): MockDb => ({
  getFirstAsync: jest.fn(),
});

const asDb = (db: MockDb): PowerLogDatabase => db as unknown as PowerLogDatabase;

const getTodayLocalDate = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

// ---- fixtures ----

const makeSession = (overrides: Partial<WorkoutSession> = {}): WorkoutSession =>
  ({
    id: 'session-1',
    programDayId: null,
    date: '2024-05-01',
    startedAt: '2024-05-01T10:00:00.000Z',
    endedAt: undefined,
    ...overrides,
  }) as unknown as WorkoutSession;

const exerciseFixture = {
  id: 'exercise-1',
  nameEn: 'Bench Press',
  nameZh: '卧推',
  category: 'barbell',
  liftFamily: 'push',
  role: 'primary',
  muscleGroups: ['chest'],
  isCustom: false,
} as unknown as Exercise;

const makeWorkoutExercise = (overrides: Record<string, unknown> = {}): WorkoutExercise =>
  ({
    id: 'we-1',
    workoutSessionId: 'session-1',
    exerciseId: 'exercise-1',
    orderIndex: 0,
    ...overrides,
  }) as unknown as WorkoutExercise;

const makeWorkoutSet = (overrides: Record<string, unknown> = {}): WorkoutSet =>
  ({
    id: 'set-1',
    workoutExerciseId: 'we-1',
    setNumber: 1,
    completed: false,
    isWarmup: false,
    ...overrides,
  }) as unknown as WorkoutSet;

const makeActiveExercise = (overrides: Record<string, unknown> = {}): ActiveWorkoutExercise =>
  ({
    ...makeWorkoutExercise(overrides),
    exercise: exerciseFixture,
    sets: [makeWorkoutSet()],
  }) as unknown as ActiveWorkoutExercise;

const plannedExerciseFixture = {
  id: 'pe-1',
  programDayId: 'day-1',
  exerciseId: 'exercise-1',
  orderIndex: 0,
  targetSets: 1,
  targetReps: 8,
  targetLoad: 60,
  targetRepRange: null,
  targetRpe: null,
  targetPercent: null,
  notes: null,
};

const storageMap = new Map<string, string>();
const originalWindow = globalThis.window;

beforeEach(() => {
  jest.resetAllMocks();
  storageMap.clear();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storageMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storageMap.set(key, value);
        },
        removeItem: (key: string) => {
          storageMap.delete(key);
        },
      },
    },
  });
  clearPersistedActiveSession();
  useActiveWorkoutStore.setState({ session: null, exercises: [], isActive: false });
  useTimerStore.getState().reset();
});

afterEach(() => {
  useActiveWorkoutStore.setState({ session: null, exercises: [], isActive: false });
  useTimerStore.getState().reset();
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: originalWindow,
  });
  clearPersistedActiveSession();
});

describe('useActiveWorkoutStore - deduplication & lifecycle sync', () => {
  describe('startWorkoutFromProgram', () => {
    it('reuses and loads an existing unfinished session for the same program day instead of creating a duplicate', async () => {
      const db = createMockDb();
      db.getFirstAsync.mockResolvedValueOnce({ id: 'session-existing' });

      const existingSession = makeSession({
        id: 'session-existing',
        programDayId: 'day-1',
        endedAt: undefined,
      });
      const existingWorkoutExercise = makeWorkoutExercise({
        id: 'we-existing',
        workoutSessionId: 'session-existing',
      });
      const existingSet = makeWorkoutSet({ id: 'set-existing', workoutExerciseId: 'we-existing' });

      mockedRepositories.getWorkoutSession.mockResolvedValue(existingSession);
      mockedRepositories.getWorkoutExercises.mockResolvedValue([existingWorkoutExercise]);
      mockedRepositories.getSessionSets.mockResolvedValue([existingSet]);
      mockedRepositories.getExerciseById.mockResolvedValue(exerciseFixture);

      await useActiveWorkoutStore.getState().startWorkoutFromProgram(asDb(db), 'day-1');

      // Looked up an unfinished session for this program day.
      expect(db.getFirstAsync).toHaveBeenCalledWith(
        expect.stringContaining('program_day_id = ? AND ended_at IS NULL'),
        ['day-1'],
      );

      // No duplicate session / no re-seeding of planned exercises.
      expect(mockedRepositories.createWorkoutSession).not.toHaveBeenCalled();
      expect(mockedRepositories.addWorkoutExercise).not.toHaveBeenCalled();
      expect(mockedRepositories.addWorkoutSet).not.toHaveBeenCalled();
      expect(mockedProgramRepository.getPlannedExercises).not.toHaveBeenCalled();

      const state = useActiveWorkoutStore.getState();
      expect(state.session?.id).toBe('session-existing');
      expect(state.isActive).toBe(true);
      expect(state.exercises).toHaveLength(1);
      expect(state.exercises[0].sets).toHaveLength(1);

      // Timer started from the loaded session start time.
      expect(useTimerStore.getState().isRunning).toBe(true);
      expect(useTimerStore.getState().startTime).toBe(new Date(existingSession.startedAt).getTime());
    });

    it('creates a new session when no unfinished session exists and starts the timer', async () => {
      const db = createMockDb();
      db.getFirstAsync
        .mockResolvedValueOnce(null) // no unfinished session for this program day
        .mockResolvedValueOnce({ scheduled_date: '2024-05-02' }); // program_days scheduled date

      const createdSession = makeSession({
        id: 'session-new',
        programDayId: 'day-1',
        date: '2024-05-02',
        startedAt: '2024-05-02T09:00:00.000Z',
      });
      const createdWorkoutExercise = makeWorkoutExercise({
        id: 'we-new',
        workoutSessionId: 'session-new',
      });
      const createdSet = makeWorkoutSet({ id: 'set-new', workoutExerciseId: 'we-new' });

      mockedRepositories.createWorkoutSession.mockResolvedValue(createdSession);
      mockedProgramRepository.getPlannedExercises.mockResolvedValue([plannedExerciseFixture] as never);
      mockedProgramRepository.getPlannedSets.mockResolvedValue([] as never);
      mockedRepositories.getExerciseById.mockResolvedValue(exerciseFixture);
      mockedRepositories.addWorkoutExercise.mockResolvedValue(createdWorkoutExercise);
      mockedRepositories.addWorkoutSet.mockResolvedValue(createdSet);

      await useActiveWorkoutStore.getState().startWorkoutFromProgram(asDb(db), 'day-1');

      expect(mockedRepositories.createWorkoutSession).toHaveBeenCalledTimes(1);
      expect(mockedRepositories.createWorkoutSession).toHaveBeenCalledWith(
        db,
        expect.objectContaining({
          programDayId: 'day-1',
          date: '2024-05-02',
          startedAt: expect.any(String),
        }),
      );

      expect(mockedRepositories.addWorkoutExercise).toHaveBeenCalledTimes(1);
      expect(mockedRepositories.addWorkoutSet).toHaveBeenCalledTimes(1);

      const state = useActiveWorkoutStore.getState();
      expect(state.session?.id).toBe('session-new');
      expect(state.isActive).toBe(true);
      expect(state.exercises).toHaveLength(1);
      expect(state.exercises[0].sets).toHaveLength(1);

      expect(useTimerStore.getState().isRunning).toBe(true);
      expect(useTimerStore.getState().startTime).toBe(new Date(createdSession.startedAt).getTime());
    });
  });

  describe('clearActiveSessionIfMatches', () => {
    it('resets the active workout store and timer when the session id matches', () => {
      const activeSession = makeSession({ id: 'session-active', endedAt: undefined });
      useActiveWorkoutStore.setState({
        session: activeSession,
        exercises: [makeActiveExercise({ id: 'we-active', workoutSessionId: 'session-active' })],
        isActive: true,
      });
      useTimerStore.getState().startFrom(activeSession.startedAt);

      expect(useTimerStore.getState().isRunning).toBe(true);

      useActiveWorkoutStore.getState().clearActiveSessionIfMatches('session-active');

      const state = useActiveWorkoutStore.getState();
      expect(state.session).toBeNull();
      expect(state.isActive).toBe(false);
      expect(state.exercises).toEqual([]);

      const timer = useTimerStore.getState();
      expect(timer.isRunning).toBe(false);
      expect(timer.elapsedSeconds).toBe(0);
      expect(timer.startTime).toBeNull();
    });

    it('leaves state untouched when the session id does not match', () => {
      const activeSession = makeSession({ id: 'session-active', endedAt: undefined });
      useActiveWorkoutStore.setState({
        session: activeSession,
        exercises: [makeActiveExercise({ id: 'we-active', workoutSessionId: 'session-active' })],
        isActive: true,
      });
      useTimerStore.getState().startFrom(activeSession.startedAt);

      useActiveWorkoutStore.getState().clearActiveSessionIfMatches('some-other-session');

      const state = useActiveWorkoutStore.getState();
      expect(state.session?.id).toBe('session-active');
      expect(state.isActive).toBe(true);
      expect(state.exercises).toHaveLength(1);

      expect(useTimerStore.getState().isRunning).toBe(true);
    });
  });

  describe('hydrateActiveWorkout', () => {
    it('preserves the active session ID when loading history and restores it without a date lookup', async () => {
      const db = createMockDb();
      const active = makeSession({ id: 'session-active' });
      const historical = makeSession({ id: 'session-past', endedAt: '2024-05-01T11:00:00.000Z' });
      const { startWorkout, loadWorkout, hydrateActiveWorkout } = useActiveWorkoutStore.getState();
      mockedRepositories.createWorkoutSession.mockResolvedValue(active);
      mockedRepositories.getWorkoutSession.mockImplementation(async (_db, id) =>
        id === active.id ? active : historical,
      );
      mockedRepositories.getWorkoutExercises.mockResolvedValue([]);
      mockedRepositories.getSessionSets.mockResolvedValue([]);

      await startWorkout(asDb(db));
      await loadWorkout(asDb(db), historical.id);

      expect(useActiveWorkoutStore.getState().session?.id).toBe(historical.id);
      expect(useActiveWorkoutStore.getState().isActive).toBe(false);
      expect(getPersistedActiveSessionId()).toBe(active.id);

      await expect(hydrateActiveWorkout(asDb(db))).resolves.toEqual(active);
      expect(useActiveWorkoutStore.getState().session?.id).toBe(active.id);
      expect(useActiveWorkoutStore.getState().isActive).toBe(true);
      expect(db.getFirstAsync).not.toHaveBeenCalled();
    });

    it('does not overwrite a summary that loads while the active workout is being restored', async () => {
      const db = asDb(createMockDb());
      const active = makeSession({ id: 'session-active' });
      const firstHistory = makeSession({ id: 'session-detail', endedAt: '2024-05-01T11:00:00.000Z' });
      const secondHistory = makeSession({ id: 'session-summary', endedAt: '2024-05-02T11:00:00.000Z' });
      const { startWorkout, loadWorkout, hydrateActiveWorkout } = useActiveWorkoutStore.getState();
      mockedRepositories.createWorkoutSession.mockResolvedValue(active);
      mockedRepositories.getWorkoutSession.mockResolvedValueOnce(firstHistory);
      mockedRepositories.getWorkoutExercises.mockResolvedValue([]);
      mockedRepositories.getSessionSets.mockResolvedValue([]);
      await startWorkout(db);
      await loadWorkout(db, firstHistory.id);

      mockedRepositories.getWorkoutSession
        .mockImplementationOnce(async () => {
          await loadWorkout(db, secondHistory.id);
          return active;
        })
        .mockResolvedValueOnce(secondHistory);

      await expect(hydrateActiveWorkout(db)).resolves.toBeNull();
      expect(useActiveWorkoutStore.getState().session?.id).toBe(secondHistory.id);
      expect(getPersistedActiveSessionId()).toBe(active.id);
    });

    it("recovers today's unfinished session from SQLite when the store is empty and starts the timer", async () => {
      const db = createMockDb();
      db.getFirstAsync.mockResolvedValueOnce({ id: 'session-today' });

      const todaySession = makeSession({
        id: 'session-today',
        date: getTodayLocalDate(),
        startedAt: '2024-05-03T08:30:00.000Z',
        endedAt: undefined,
      });
      const todayWorkoutExercise = makeWorkoutExercise({
        id: 'we-today',
        workoutSessionId: 'session-today',
      });
      const todaySet = makeWorkoutSet({ id: 'set-today', workoutExerciseId: 'we-today' });

      mockedRepositories.getWorkoutSession.mockResolvedValue(todaySession);
      mockedRepositories.getWorkoutExercises.mockResolvedValue([todayWorkoutExercise]);
      mockedRepositories.getSessionSets.mockResolvedValue([todaySet]);
      mockedRepositories.getExerciseById.mockResolvedValue(exerciseFixture);

      const recovered = await useActiveWorkoutStore.getState().hydrateActiveWorkout(asDb(db));

      expect(recovered?.id).toBe('session-today');

      // Today's local date is used for the fallback lookup.
      const today = getTodayLocalDate();
      expect(db.getFirstAsync).toHaveBeenCalledWith(
        expect.stringContaining('date = ? AND ended_at IS NULL'),
        [today],
      );

      const state = useActiveWorkoutStore.getState();
      expect(state.session?.id).toBe('session-today');
      expect(state.isActive).toBe(true);
      expect(state.exercises).toHaveLength(1);

      const timer = useTimerStore.getState();
      expect(timer.isRunning).toBe(true);
      expect(timer.startTime).toBe(new Date(todaySession.startedAt).getTime());
    });

    it('clears stale store state when the active session was deleted from SQLite', async () => {
      const db = createMockDb();
      const staleSession = makeSession({ id: 'session-stale', endedAt: undefined });

      useActiveWorkoutStore.setState({
        session: staleSession,
        exercises: [makeActiveExercise({ id: 'we-stale', workoutSessionId: 'session-stale' })],
        isActive: true,
      });
      useTimerStore.getState().startFrom(staleSession.startedAt);

      mockedRepositories.getWorkoutSession.mockResolvedValue(null);

      const result = await useActiveWorkoutStore.getState().hydrateActiveWorkout(asDb(db));

      expect(result).toBeNull();
      expect(mockedRepositories.getWorkoutSession).toHaveBeenCalledWith(db, 'session-stale');

      const state = useActiveWorkoutStore.getState();
      expect(state.session).toBeNull();
      expect(state.isActive).toBe(false);
      expect(state.exercises).toEqual([]);

      expect(useTimerStore.getState().isRunning).toBe(false);
      expect(useTimerStore.getState().startTime).toBeNull();
    });

    it('clears stale store state when the active session was completed elsewhere', async () => {
      const db = createMockDb();
      const staleSession = makeSession({ id: 'session-stale', endedAt: undefined });

      useActiveWorkoutStore.setState({
        session: staleSession,
        exercises: [makeActiveExercise({ id: 'we-stale', workoutSessionId: 'session-stale' })],
        isActive: true,
      });
      useTimerStore.getState().startFrom(staleSession.startedAt);

      mockedRepositories.getWorkoutSession.mockResolvedValue(
        makeSession({ id: 'session-stale', endedAt: '2024-05-03T12:00:00.000Z' }),
      );

      const result = await useActiveWorkoutStore.getState().hydrateActiveWorkout(asDb(db));

      expect(result).toBeNull();

      const state = useActiveWorkoutStore.getState();
      expect(state.session).toBeNull();
      expect(state.isActive).toBe(false);
      expect(state.exercises).toEqual([]);

      expect(useTimerStore.getState().isRunning).toBe(false);
    });
  });

  describe('P0-4 regressions', () => {
    describe('completeWorkout', () => {
      it('saves working-set volume and completion while live progress includes warm-ups', async () => {
        const db = createMockDb();
        const session = makeSession();
        const warmup = makeWorkoutSet({ id: 'warmup', isWarmup: true, completed: true, actualWeight: 40, actualReps: 5 });
        const working = makeWorkoutSet({ id: 'working', completed: true, actualWeight: 80, actualReps: 5 });
        const incomplete = makeWorkoutSet({ id: 'incomplete', plannedWeight: 80, plannedReps: 5 });
        const exercise = makeActiveExercise();
        useActiveWorkoutStore.setState({
          session,
          exercises: [{ ...exercise, sets: [warmup] }],
          isActive: true,
        });
        const state = useActiveWorkoutStore.getState();
        expect(state.getTotalVolume()).toBe(0);
        expect(state.getCompletionRate()).toBe(0);

        useActiveWorkoutStore.setState({ exercises: [{ ...exercise, sets: [warmup, working, incomplete] }] });
        expect(state.getSetsCompleted()).toBe(2);
        expect(state.getSetsTotal()).toBe(3);
        expect(state.getTotalVolume()).toBe(400);
        expect(state.getCompletionRate()).toBe(0.5);

        await state.completeWorkout(asDb(db));
        expect(mockedRepositories.completeWorkoutSession).toHaveBeenCalledWith(
          db, session.id, expect.any(String), expect.any(Number), 0.5, 400,
        );
      });

      it('resets the timer store after completion and is idempotent on repeated calls', async () => {
        const db = createMockDb();
        const activeSession = makeSession({
          id: 'session-active',
          programDayId: 'day-1',
          endedAt: undefined,
        });

        useActiveWorkoutStore.setState({
          session: activeSession,
          exercises: [makeActiveExercise({ id: 'we-active', workoutSessionId: 'session-active' })],
          isActive: true,
        });
        useTimerStore.getState().startFrom(activeSession.startedAt);
        useTimerStore.setState({ restEndAt: Date.now() + 60000, restRemainingSec: 60 });

        await useActiveWorkoutStore.getState().completeWorkout(asDb(db));

        expect(mockedRepositories.completeWorkoutSession).toHaveBeenCalledTimes(1);
        expect(mockedRepositories.completeWorkoutSession).toHaveBeenCalledWith(
          db,
          'session-active',
          expect.any(String),
          expect.any(Number),
          expect.any(Number),
          expect.any(Number),
        );
        expect(mockedProgramRepository.advanceCycleDay).toHaveBeenCalledTimes(1);
        expect(mockedProgramRepository.advanceCycleDay).toHaveBeenCalledWith(db);

        const timerAfterFirstCall = useTimerStore.getState();
        expect(timerAfterFirstCall.isRunning).toBe(false);
        expect(timerAfterFirstCall.restEndAt).toBeNull();

        const stateAfterFirstCall = useActiveWorkoutStore.getState();
        expect(stateAfterFirstCall.session?.endedAt).toEqual(expect.any(String));
        expect(stateAfterFirstCall.isActive).toBe(false);

        await useActiveWorkoutStore.getState().completeWorkout(asDb(db));

        expect(mockedRepositories.completeWorkoutSession).toHaveBeenCalledTimes(1);
        expect(mockedProgramRepository.advanceCycleDay).toHaveBeenCalledTimes(1);

        const timerAfterSecondCall = useTimerStore.getState();
        expect(timerAfterSecondCall.isRunning).toBe(false);
        expect(timerAfterSecondCall.restEndAt).toBeNull();
      });
    });

    describe('discardWorkout', () => {
      it('only clears local state and timer when the session is already completed', async () => {
        const db = createMockDb();
        const completedSession = makeSession({
          id: 'session-completed',
          endedAt: '2024-05-01T11:00:00.000Z',
        });

        useActiveWorkoutStore.setState({
          session: completedSession,
          exercises: [makeActiveExercise({ id: 'we-completed', workoutSessionId: 'session-completed' })],
          isActive: true,
        });
        useTimerStore.getState().startFrom(completedSession.startedAt);
        useTimerStore.setState({ restEndAt: Date.now() + 60000, restRemainingSec: 60 });

        await useActiveWorkoutStore.getState().discardWorkout(asDb(db));

        expect(mockedRepositories.deleteWorkoutExercise).not.toHaveBeenCalled();
        expect(mockedRepositories.completeWorkoutSession).not.toHaveBeenCalled();

        const state = useActiveWorkoutStore.getState();
        expect(state.session).toBeNull();
        expect(state.isActive).toBe(false);
        expect(state.exercises).toEqual([]);

        const timer = useTimerStore.getState();
        expect(timer.isRunning).toBe(false);
        expect(timer.restEndAt).toBeNull();
        expect(timer.startTime).toBeNull();
      });
    });

    describe('startWorkout', () => {
      it('uses the local calendar date when no date is provided', async () => {
        const db = createMockDb();
        const today = getTodayLocalDate();
        const createdSession = makeSession({
          id: 'session-local-date',
          date: today,
          startedAt: '2024-05-04T09:00:00.000Z',
        });

        mockedRepositories.createWorkoutSession.mockResolvedValue(createdSession);

        await useActiveWorkoutStore.getState().startWorkout(asDb(db));

        expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(mockedRepositories.createWorkoutSession).toHaveBeenCalledTimes(1);
        expect(mockedRepositories.createWorkoutSession).toHaveBeenCalledWith(
          db,
          expect.objectContaining({
            date: today,
            startedAt: expect.any(String),
            aiSummaryStatus: 'not_requested',
          }),
        );

        const state = useActiveWorkoutStore.getState();
        expect(state.session?.id).toBe('session-local-date');
        expect(state.isActive).toBe(true);
        expect(state.exercises).toEqual([]);

        expect(useTimerStore.getState().isRunning).toBe(true);
        expect(useTimerStore.getState().startTime).toBe(new Date(createdSession.startedAt).getTime());
      });
    });
  });
});
