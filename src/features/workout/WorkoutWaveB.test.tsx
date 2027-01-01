import React from 'react';
import { Platform } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

import type { WorkoutSet } from '@/src/domain/types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockCanGoBack = jest.fn(() => true);

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: mockCanGoBack,
  }),
  useFocusEffect: (cb: () => void) => {
    const React = require('react');
    React.useEffect(() => {
      cb();
    }, [cb]);
  },
}));

jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaView: ({ children, ...rest }: Record<string, unknown>) =>
      React.createElement(View, rest, children),
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
  };
});

jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: jest.fn() },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown> | string) => {
      if (typeof opts === 'string') return opts;
      if (opts && typeof opts.defaultValue === 'string') return opts.defaultValue;
      return key;
    },
    i18n: {
      language: 'en',
      resolvedLanguage: 'en',
    },
  }),
}));

const mockDb = {
  getFirstAsync: jest.fn(async () => null),
  getAllAsync: jest.fn(async () => []),
  runAsync: jest.fn(async () => undefined),
};

jest.mock('@/src/hooks/useDatabase', () => ({
  useDatabase: () => mockDb,
}));

jest.mock('@/src/hooks/useResponsiveLayout', () => ({
  useResponsiveLayout: () => ({
    isDesktop: false,
    isTablet: false,
    isMobile: true,
    width: 390,
    height: 844,
  }),
}));

jest.mock('@/src/theme/motion', () => ({
  ...jest.requireActual('@/src/theme/motion'),
  useReducedMotion: () => true,
}));

const mockShowAlert = jest.fn();
const mockConfirmAction = jest.fn();

jest.mock('@/src/lib/alert', () => ({
  showAlert: (...args: unknown[]) => mockShowAlert(...args),
  confirmAction: (...args: unknown[]) => mockConfirmAction(...args),
}));

const mockStorageBacking = new Map<string, string>();
jest.mock('@/src/lib/storageNamespace', () => ({
  ...jest.requireActual('@/src/lib/storageNamespace'),
  getScopedLocalStorageItem: (key: string) => mockStorageBacking.get(key) ?? null,
  setScopedLocalStorageItem: (key: string, val: string) => {
    mockStorageBacking.set(key, val);
  },
  removeScopedLocalStorageItem: (key: string) => {
    mockStorageBacking.delete(key);
  },
}));

const mockUpdateWorkoutSession = jest.fn(async (..._args: unknown[]) => undefined);
const mockGetFormAnalysesForSession = jest.fn(async (..._args: unknown[]) => [] as any[]);
jest.mock('@/src/repositories', () => ({
  getCurrentCycle: jest.fn(async () => null),
  getExerciseBestBeforeSession: jest.fn(async () => ({})),
  getFormAnalysesForSession: (...args: unknown[]) => mockGetFormAnalysesForSession(...args),
  getFormAnalysesBySession: (...args: unknown[]) => mockGetFormAnalysesForSession(...args),
  getLatestAppliedPlanAdjustment: jest.fn(async () => null),
  getNewlyUnlockedAchievementsForSession: jest.fn(async () => []),
  getProgramDayContext: jest.fn(async () => null),
  getRecentExerciseHistory: jest.fn(async () => []),
  getRecentWorkouts: jest.fn(async () => []),
  getWorkoutSession: jest.fn(async () => null),
  deleteWorkoutSession: jest.fn(async () => undefined),
  updateWorkoutExercise: jest.fn(async () => undefined),
  updateWorkoutSession: (...args: unknown[]) => mockUpdateWorkoutSession(...args),
}));

jest.mock('@/src/services/aiService', () => ({
  isAIConfigured: () => false,
  requestDailyStrengthAnalysis: jest.fn(),
}));

jest.mock('@/src/components/program/PlanAdjustmentModal', () => ({
  PlanAdjustmentModal: () => null,
}));

jest.mock('@/src/components/achievements', () => ({
  AchievementMedalArt: () => null,
  MedalShowcaseModal: () => null,
  getMedalDesignSpec: () => ({}),
}));

jest.mock('./ExercisePickerModal', () => ({
  ExercisePickerModal: () => null,
}));

const mockUpdateSet = jest.fn(async (..._args: unknown[]) => undefined);
const mockCompleteSet = jest.fn(async () => undefined);
const mockDiscardWorkout = jest.fn(async () => undefined);
const mockPatchSession = jest.fn();

let mockWorkoutState: any;

jest.mock('@/src/stores/useActiveWorkoutStore', () => {
  const fn: any = (selector: (s: any) => unknown) => selector(mockWorkoutState);
  fn.getState = () => mockWorkoutState;
  fn.setState = jest.fn();
  return {
    useActiveWorkoutStore: fn,
    getPersistedActiveSession: () => null,
    clearPersistedActiveSession: jest.fn(),
  };
});

const mockStartRest = jest.fn();
const mockAdjustRest = jest.fn();
const mockClearRest = jest.fn();
const mockResetTimer = jest.fn();

let mockTimerState: any;

jest.mock('@/src/stores/useTimerStore', () => {
  const fn: any = (selector: (s: any) => unknown) => selector(mockTimerState);
  fn.getState = () => mockTimerState;
  return {
    useTimerStore: fn,
  };
});

import {
  WorkoutRecordingScreen,
  formatDoubleProgressionCue,
  getDefaultRestSecondsForRole,
  getSavedRestPresetForRole,
  resolveFormCheckTargetSet,
  resolveNextGuidanceTargetSet,
  saveRestPresetForRole,
} from './WorkoutRecordingScreen';
import { WorkoutStartScreen } from './WorkoutStartScreen';
import { WorkoutSummaryScreen } from './WorkoutSummaryScreen';

const makeSet = (overrides: Partial<WorkoutSet> & { id: string; setNumber: number }): WorkoutSet => ({
  id: overrides.id,
  workoutExerciseId: overrides.workoutExerciseId ?? 'we-1',
  setNumber: overrides.setNumber,
  plannedWeight: overrides.plannedWeight ?? 140,
  plannedReps: overrides.plannedReps ?? 5,
  plannedRpe: overrides.plannedRpe ?? 8,
  actualWeight: overrides.actualWeight,
  actualReps: overrides.actualReps,
  actualRpe: overrides.actualRpe,
  completed: overrides.completed ?? false,
  isWarmup: overrides.isWarmup ?? false,
  notes: overrides.notes,
});

describe('Phase 3 Wave B — Active Workout Ergonomics & Safety', () => {
  const originalPlatform = Platform.OS;

  beforeEach(() => {
    jest.clearAllMocks();
    mockStorageBacking.clear();
    mockGetFormAnalysesForSession.mockResolvedValue([]);
    mockDb.getAllAsync.mockResolvedValue([]);
    (Platform as any).OS = 'web';
    const g = globalThis as Record<string, any>;
    g.window = g.window ?? {};
    g.window.addEventListener = g.window.addEventListener ?? jest.fn();
    g.window.removeEventListener = g.window.removeEventListener ?? jest.fn();

    mockTimerState = {
      elapsedSeconds: 420,
      isRunning: true,
      restRemainingSec: null,
      restMeta: null,
      startRest: mockStartRest,
      adjustRest: mockAdjustRest,
      clearRest: mockClearRest,
      reset: mockResetTimer,
      start: jest.fn(),
    };

    const sets: WorkoutSet[] = [
      makeSet({
        id: 'set-1',
        setNumber: 1,
        plannedWeight: 150,
        plannedReps: 5,
        plannedRpe: 8,
        actualWeight: 150,
        actualReps: 5,
        actualRpe: 6,
        completed: true,
      }),
      makeSet({
        id: 'set-2',
        setNumber: 2,
        plannedWeight: 150,
        plannedReps: 5,
        plannedRpe: 8,
        completed: false,
      }),
      makeSet({
        id: 'set-3',
        setNumber: 3,
        plannedWeight: 135,
        plannedReps: 8,
        plannedRpe: 7.5,
        completed: false,
      }),
    ];

    mockWorkoutState = {
      session: {
        id: 'sess-1',
        date: '2026-12-31',
        startedAt: '2026-12-31T10:00:00.000Z',
        notes: 'Knee sleeves on',
        aiSummaryStatus: 'idle',
      },
      isActive: true,
      exercises: [
        {
          id: 'we-1',
          workoutSessionId: 'sess-1',
          exerciseId: 'squat',
          orderIndex: 0,
          exercise: {
            id: 'squat',
            nameEn: 'Competition Squat',
            nameZh: '比赛深蹲',
            liftFamily: 'squat',
            role: 'competition',
            category: 'compound',
            equipment: 'barbell',
            muscleGroups: ['quads', 'glutes'],
          },
          sets,
        },
      ],
      addSet: jest.fn(async () => undefined),
      addWarmupSets: jest.fn(async () => 0),
      removeExercise: jest.fn(async () => undefined),
      removeSet: jest.fn(async () => undefined),
      updateSet: mockUpdateSet,
      completeSet: mockCompleteSet,
      completeWorkout: jest.fn(async () => undefined),
      discardWorkout: mockDiscardWorkout,
      patchSession: mockPatchSession,
      reorderExercise: jest.fn(),
      startWorkout: jest.fn(async () => undefined),
      clearActiveSessionIfMatches: jest.fn(),
      getSetsCompleted: () => sets.filter((s) => s.completed).length,
      getSetsTotal: () => sets.length,
    };
  });

  afterAll(() => {
    (Platform as any).OS = originalPlatform;
  });

  it('resolveFormCheckTargetSet targets the most recently completed set instead of auto-advanced activeSetId', () => {
    const set1 = makeSet({ id: 'set-1', setNumber: 1, completed: true });
    const set2 = makeSet({ id: 'set-2', setNumber: 2, completed: false });
    const set3 = makeSet({ id: 'set-3', setNumber: 3, completed: false });

    // Even when activeSetId auto-advanced to set-2, VBT must target set-1 (just completed)
    expect(resolveFormCheckTargetSet([set1, set2, set3], 'set-2')?.id).toBe('set-1');

    // When set-2 also completes and activeSetId advances to set-3, VBT targets set-2
    const set2Done = { ...set2, completed: true };
    expect(resolveFormCheckTargetSet([set1, set2Done, set3], 'set-3')?.id).toBe('set-2');

    // Before any set is completed, falls back to activeSetId
    const set1Pending = { ...set1, completed: false };
    expect(resolveFormCheckTargetSet([set1Pending, set2, set3], 'set-2')?.id).toBe('set-2');
  });

  it('applies intra-workout weight guidance to next working set ONLY, protecting planned back-off sets', async () => {
    const set1Done = makeSet({ id: 'set-1', setNumber: 1, completed: true });
    const set2Top = makeSet({ id: 'set-2', setNumber: 2, completed: false, plannedWeight: 150 });
    const set3Backoff = makeSet({ id: 'set-3', setNumber: 3, completed: false, plannedWeight: 135 });
    expect(resolveNextGuidanceTargetSet([set1Done, set2Top, set3Backoff])?.id).toBe('set-2');

    const screen = render(<WorkoutRecordingScreen />);

    const applyBtn = await screen.findByTestId('apply-guidance-we-1');
    fireEvent.press(applyBtn);

    await waitFor(() => {
      expect(mockUpdateSet).toHaveBeenCalledTimes(1);
    });
    expect(mockUpdateSet).toHaveBeenCalledWith(
      mockDb,
      'set-2',
      expect.objectContaining({
        actualWeight: expect.any(Number),
      }),
    );
    // Back-off set-3 must NOT be overwritten
    expect(mockUpdateSet).not.toHaveBeenCalledWith(mockDb, 'set-3', expect.anything());
  });

  it('remembers rest timer presets (90s / 2m / 3m / 5m) independently per lift role', async () => {
    expect(getDefaultRestSecondsForRole('competition')).toBe(180);
    expect(getDefaultRestSecondsForRole('variation')).toBe(180);
    expect(getDefaultRestSecondsForRole('accessory')).toBe(120);

    saveRestPresetForRole('competition', 300);
    saveRestPresetForRole('accessory', 90);

    expect(getSavedRestPresetForRole('competition')).toBe(300);
    expect(getSavedRestPresetForRole('variation')).toBe(180);
    expect(getSavedRestPresetForRole('accessory')).toBe(90);

    const screen = render(<WorkoutRecordingScreen />);
    await act(async () => {});
    expect(screen.getByTestId('exercise-card-action-bar')).toBeTruthy();
    fireEvent.press(screen.getByTestId('rest-preset-300'));

    expect(mockStartRest).toHaveBeenCalledWith(300, expect.anything());
    expect(getSavedRestPresetForRole('competition')).toBe(300);
  });

  it('highlights inline RpeSelector without calling showAlert when tapping ✓ on a main lift missing RPE', async () => {
    (Platform as any).OS = 'ios';
    // Make set-1 incomplete and missing actualRpe
    mockWorkoutState.exercises[0].sets = [
      makeSet({
        id: 'set-1',
        setNumber: 1,
        plannedWeight: 150,
        plannedReps: 5,
        plannedRpe: 8,
        actualWeight: 150,
        actualReps: 5,
        actualRpe: undefined,
        completed: false,
      }),
    ];

    const screen = render(<WorkoutRecordingScreen />);
    await act(async () => {});

    // Tap the set completion checkbox (accessibilityRole="checkbox")
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.press(checkboxes[0]);

    await waitFor(() => {
      expect(screen.getByTestId('rpe-inline-prompt-set-1')).toBeTruthy();
    });
    expect(
      screen.getByText('Select RPE below to complete this main-lift set'),
    ).toBeTruthy();
    expect(mockShowAlert).not.toHaveBeenCalled();
  });

  it('provides top-right session ⋯ menu with Session Notes persistence and Discard Workout', async () => {
    const screen = render(<WorkoutRecordingScreen />);
    await act(async () => {});

    fireEvent.press(screen.getByTestId('workout-session-menu-btn'));
    expect(screen.getByTestId('workout-session-menu-sheet')).toBeTruthy();

    const notesInput = screen.getByTestId('workout-session-notes-input');
    fireEvent.changeText(notesInput, 'Felt fast off the chest');
    fireEvent.press(screen.getByTestId('save-session-notes-btn'));

    await waitFor(() => {
      expect(mockUpdateWorkoutSession).toHaveBeenCalledWith(mockDb, 'sess-1', {
        notes: 'Felt fast off the chest',
      });
    });
    expect(mockPatchSession).toHaveBeenCalledWith({ notes: 'Felt fast off the chest' });

    // Re-open and trigger Discard Workout
    fireEvent.press(screen.getByTestId('workout-session-menu-btn'));
    fireEvent.press(screen.getByTestId('discard-workout-btn'));
    expect(mockConfirmAction).toHaveBeenCalledTimes(1);

    // Execute confirm callback
    const confirmCallback = mockConfirmAction.mock.calls[0][2];
    await act(async () => {
      await confirmCallback();
    });

    expect(mockDiscardWorkout).toHaveBeenCalledWith(mockDb);
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)');
  });

  it('routes non-workout VBT entry from WorkoutStartScreen to /(tabs)/form-check', async () => {
    mockWorkoutState.isActive = false;
    mockWorkoutState.session = null;

    const screen = render(<WorkoutStartScreen />);
    const entryBtn = await screen.findByText('formCheck.entryButton');
    fireEvent.press(entryBtn);
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/form-check');
  });

  it('blocks premature next-set weight increase when linked VBT Form Check detects high velocity loss / shallow depth', async () => {
    // Set 1 logged at easy RPE 6 (target RPE 8), which without VBT triggers action="add" (+apply-guidance-we-1).
    // With high velocity loss (28%) + shallow_depth flag from Form Check, guidance holds/blocks load bump!
    mockGetFormAnalysesForSession.mockResolvedValue([
      {
        id: 'fa-1',
        workoutSetId: 'set-1',
        workoutSessionId: 'sess-1',
        exerciseId: 'squat',
        exerciseNameEn: 'Competition Squat',
        exerciseNameZh: '比赛深蹲',
        liftFamily: 'squat',
        analyzedAt: '2026-12-31T10:05:00.000Z',
        analyzedDate: '2026-12-31',
        source: 'video',
        weightKg: 150,
        repCount: 5,
        velocityLossPct: 28,
        calibrated: true,
        firstRepMcvMs: 0.62,
        lastRepMcvMs: 0.45,
        suggestedRpe: 8.5,
        actualRpeAtSave: 6,
        depthPassRate: 0.6,
        avgTorsoLeanDeg: 40,
        maxBarDriftNorm: 0.1,
        flagSummary: { shallow_depth: 2 },
        reps: [],
        aiFeedback: null,
        trackingMode: 'barbell',
        avgConfidence: 0.92,
        warnings: [],
      },
    ]);

    const screen = render(<WorkoutRecordingScreen />);
    await waitFor(() => {
      expect(mockGetFormAnalysesForSession).toHaveBeenCalledWith(mockDb, 'sess-1');
    });

    // Combined moderate VL (28%) + shallow_depth triggers evidence-based reduce (-5%), never aggressive upward progression
    await waitFor(() => {
      const applyBtn = screen.getByTestId('apply-guidance-we-1');
      expect(applyBtn).toBeTruthy();
      fireEvent.press(applyBtn);
    });
    const updatedWeight = (mockUpdateSet.mock.calls[0]?.[2] as { actualWeight?: number })?.actualWeight;
    expect(updatedWeight).toBeLessThan(150);
  });

  it('renders a single-line bilingual Double Progression cue for non-Big-3 / accessory exercises', async () => {
    expect(
      formatDoubleProgressionCue(
        {
          action: 'add_load',
          currentWeight: 60,
          recommendedWeight: 62.5,
          incrementKg: 2.5,
          targetRepMin: 8,
          targetRepMax: 12,
          recommendedReps: 8,
          allSetsHitTop: true,
          avgRpe: 7.5,
          rationaleZh: '',
          rationaleEn: '',
        },
        false,
      ),
    ).toBe('Double Prog · Hit 12 reps → 62.5 kg × 8 today');

    mockWorkoutState.exercises = [
      {
        id: 'we-acc',
        workoutSessionId: 'sess-1',
        exerciseId: 'lat-pulldown',
        orderIndex: 0,
        exercise: {
          id: 'lat-pulldown',
          nameEn: 'Lat Pulldown',
          nameZh: '高位下拉',
          liftFamily: 'upper',
          role: 'accessory',
          category: 'isolation',
          equipment: 'cable',
          muscleGroups: ['lats'],
        },
        sets: [
          makeSet({
            id: 'acc-1',
            workoutExerciseId: 'we-acc',
            setNumber: 1,
            plannedWeight: 60,
            plannedReps: 10,
            plannedRpe: 8,
            completed: false,
          }),
        ],
      },
    ];

    (mockDb.getAllAsync as jest.Mock).mockResolvedValue([
      {
        exercise_id: 'lat-pulldown',
        session_id: 'prev-sess',
        date: '2026-12-28',
        exercise_notes: null,
        actual_weight: 60,
        actual_reps: 12,
        actual_rpe: 7.5,
        planned_reps: 10,
        planned_rep_range: '8-12',
        completed: 1,
        is_warmup: 0,
      },
      {
        exercise_id: 'lat-pulldown',
        session_id: 'prev-sess',
        date: '2026-12-28',
        exercise_notes: null,
        actual_weight: 60,
        actual_reps: 12,
        actual_rpe: 8,
        planned_reps: 10,
        planned_rep_range: '8-12',
        completed: 1,
        is_warmup: 0,
      },
    ]);

    const screen = render(<WorkoutRecordingScreen />);
    const cueNode = await screen.findByTestId('double-progression-cue-we-acc');
    expect(cueNode).toBeTruthy();
    expect(screen.getByText(/Double Prog · Hit 12 reps/)).toBeTruthy();
  });

  it('renders VBT highlights on WorkoutSummaryScreen primary fold and folds main-lift peaks & RPE breakdown into secondary disclosure', async () => {
    mockGetFormAnalysesForSession.mockResolvedValue([
      {
        id: 'fa-sum-1',
        workoutSetId: 'set-1',
        workoutSessionId: 'sess-1',
        exerciseId: 'squat',
        exerciseNameEn: 'Competition Squat',
        exerciseNameZh: '比赛深蹲',
        liftFamily: 'squat',
        analyzedAt: '2026-12-31T10:05:00.000Z',
        analyzedDate: '2026-12-31',
        source: 'video',
        weightKg: 150,
        repCount: 5,
        velocityLossPct: 27.4,
        calibrated: true,
        firstRepMcvMs: 0.61,
        lastRepMcvMs: 0.44,
        suggestedRpe: 8.5,
        actualRpeAtSave: 6,
        depthPassRate: 0.8,
        avgTorsoLeanDeg: 38,
        maxBarDriftNorm: 0.08,
        flagSummary: {},
        reps: [],
        aiFeedback: null,
        trackingMode: 'barbell',
        avgConfidence: 0.91,
        warnings: [],
      },
    ]);

    const screen = render(<WorkoutSummaryScreen />);

    const highlightsCard = await screen.findByTestId('workout-summary-vbt-highlights');
    expect(highlightsCard).toBeTruthy();
    expect(screen.getByText('VBT & Form Highlights')).toBeTruthy();

    // Secondary disclosure starts collapsed so primary fold stays sharp
    const disclosureToggle = screen.getByTestId('workout-summary-secondary-toggle');
    expect(disclosureToggle.props.accessibilityState?.expanded).toBe(false);
    expect(screen.queryByText('workout.rpeDistribution')).toBeNull();

    // Expands on tap
    fireEvent.press(disclosureToggle);
    await waitFor(() => {
      expect(screen.getByTestId('workout-summary-secondary-toggle').props.accessibilityState?.expanded).toBe(true);
    });
  });
});
