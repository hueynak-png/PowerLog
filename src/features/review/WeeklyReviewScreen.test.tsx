import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { PowerLogDatabase } from '@/src/db/types';
import type {
  CurrentCycle,
  NutritionEntry,
  Profile,
  WorkoutSession,
} from '@/src/domain/types';
import type { MuscleRecoveryEntry } from '@/src/lib/muscleRecovery';
import type { RecentInterventionOutcomeSummary } from '@/src/services/planAdjustment';
import type { WeeklyReviewRequest } from '@/src/services/aiTypes';

/* -------------------------------------------------------------------------- */
/* Module mocks                                                               */
/* -------------------------------------------------------------------------- */

let mockLanguage = 'en';
let mockDb: PowerLogDatabase | null = { __mock: 'db' } as unknown as PowerLogDatabase;

const mockRouterBack = jest.fn();
const mockRouterPush = jest.fn();
const mockRouterReplace = jest.fn();

const EN_STRINGS: Record<string, string> = {
  'common.back': 'Back',
  'common.error': 'Error',
  'common.aiNotConfiguredSetup': 'Configure AI first.',
  'review.weeklyReview': 'Weekly Review',
  'review.reportHistory': 'History',
  'review.aiNotConfigured': 'AI Not Configured',
  'review.noData': 'No Data',
  'review.noReviewYetTitle': 'No Review Yet',
  'review.selectFromCalendar': 'Select from Calendar',
  'review.generateWeeklyReview': 'Generate Weekly Review',
  'review.generateReviewForPeriod': 'Generate Review ({{start}} -> {{end}})',
  'review.generateNewReview': 'Generate New Review',
  'review.backToLatest': 'Back to Latest',
  'review.analyzing': 'Analyzing...',
  'review.summary': 'Summary',
  'review.liftAnalysis': 'Lift Analysis',
  'review.volumeAndMuscleCheck': 'Volume & Muscle Check',
  'review.bodyCompAndNutrition': 'Body Comp & Nutrition',
  'review.suggestions': 'Suggestions',
  'review.deload': 'Deload',
  'review.deloadLevelNone': 'No Deload Needed',
  'review.deloadLevelLocal': 'Local Trim',
  'review.deloadLevelReactive': 'Reactive Deload',
  'review.deloadPrescription': 'Deload Prescription',
  'review.nextWeekFocus': 'Next Week Focus',
  'review.noSavedReports': 'No saved reports yet.',
  'review.viewReport': 'View',
  'review.deleteReport': 'Delete',
  'reviewExtras.aiAnalysisPeriod': 'Analysis period {{start}} -> {{end}}',
  'reviewExtras.aiPoweredAnalysis': 'AI-powered training & nutrition review',
  'reviewExtras.savedReview': 'Saved',
  'reviewExtras.noReviewGeneratedYet': 'No review generated for {{start}} -> {{end}} yet.',
  'reviewExtras.noWorkoutsInRange': 'No workouts found in range.',
  'reviewExtras.fatigueSigns': 'Fatigue Signs',
  'reviewExtras.failedToGenerate': 'Failed to generate review.',
  'nutrition.loggingCoverage': 'Logging Coverage',
  'nutrition.lowCoverageHint': 'Only {{logged}}/{{total}} days logged',
  'nutrition.fatFloorWarning': 'Fat below floor ({{floor}}g) on {{days}} day(s)',
};

const ZH_STRINGS: Record<string, string> = {
  'common.back': '返回',
  'common.error': '错误',
  'review.weeklyReview': '周报',
  'review.reportHistory': '历史',
  'review.noReviewYetTitle': '暂无周报',
  'review.selectFromCalendar': '从日历选择',
  'review.generateWeeklyReview': '生成本周周报',
  'review.generateNewReview': '重新生成周报',
  'reviewExtras.aiAnalysisPeriod': '周期 {{start}} → {{end}}',
  'reviewExtras.aiPoweredAnalysis': 'AI 训练与营养周报',
  'reviewExtras.noReviewGeneratedYet': '还没有为 {{start}} → {{end}} 生成周报。',
  'nutrition.loggingCoverage': '记录覆盖率',
};

const interpolate = (
  template: string,
  params?: Record<string, unknown>,
): string =>
  template.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    params && params[k] !== undefined ? String(params[k]) : `{{${k}}}`,
  );

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const table = mockLanguage.startsWith('zh') ? ZH_STRINGS : EN_STRINGS;
      const found =
        table[key] ??
        (typeof opts?.defaultValue === 'string' ? opts.defaultValue : key);
      return interpolate(found, opts);
    },
    i18n: {
      get language() {
        return mockLanguage;
      },
      get resolvedLanguage() {
        return mockLanguage;
      },
    },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({
    canGoBack: () => true,
    back: mockRouterBack,
    push: mockRouterPush,
    replace: mockRouterReplace,
  }),
}));

jest.mock('@/src/hooks/useDatabase', () => ({
  useDatabase: () => mockDb,
}));

jest.mock('@/src/hooks/useResponsiveLayout', () => ({
  useResponsiveLayout: () => ({
    width: 390,
    height: 844,
    isDesktop: false,
    isTablet: false,
    isCompact: true,
  }),
}));

jest.mock('react-native-safe-area-context', () => {
  const insets = { top: 0, bottom: 0, left: 0, right: 0 };
  const frame = { x: 0, y: 0, width: 390, height: 844 };
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    SafeAreaProvider: ({ children }: { children?: React.ReactNode }) =>
      ReactLib.createElement(ReactLib.Fragment, null, children),
    SafeAreaView: ({ children, ...rest }: Record<string, unknown>) =>
      ReactLib.createElement(View, rest, children as React.ReactNode),
    SafeAreaInsetsContext: ReactLib.createContext(insets),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
  };
});

jest.mock('@/src/components/ui/MotionPrimitives', () => {
  const actual = jest.requireActual('@/src/components/ui/MotionPrimitives') as Record<string, unknown>;
  const ReactLib = jest.requireActual('react') as typeof import('react');
  return {
    ...actual,
    useReducedMotion: () => true,
    ScreenTransition: ({ children }: { children?: React.ReactNode }) =>
      ReactLib.createElement(ReactLib.Fragment, null, children),
  };
});

jest.mock('@/src/lib/alert', () => ({
  confirmAction: jest.fn(),
  showAlert: jest.fn(),
}));

jest.mock('@/src/components/program/PlanAdjustmentModal', () => ({
  PlanAdjustmentModal: () => null,
}));

jest.mock('@/src/components/program/PlanCalibrationCard', () => ({
  PlanCalibrationCard: () => null,
}));

const mockGetAllWeeklyReviews = jest.fn<() => Promise<unknown[]>>();
const mockGetLatestWeeklyReview = jest.fn<() => Promise<unknown>>();
const mockGetCurrentCycle = jest.fn<() => Promise<CurrentCycle | null>>();
const mockGetLatestAppliedPlanAdjustment = jest.fn<() => Promise<unknown>>();
const mockGetLatestBodyweight = jest.fn<() => Promise<unknown>>();
const mockGetNutritionByDateRange = jest.fn<() => Promise<NutritionEntry[]>>();
const mockGetProfile = jest.fn<() => Promise<Profile | null>>();
const mockUpdateProfile = jest.fn<() => Promise<void>>();
const mockSaveWeeklyReview = jest.fn<() => Promise<{ generatedAt: string }>>();
const mockDeleteWeeklyReview = jest.fn<() => Promise<void>>();
const mockGetLatestNutritionTargetHistory = jest.fn<() => Promise<unknown>>();
const mockAddNutritionTargetHistory = jest.fn<() => Promise<void>>();
const mockDeleteNutritionTargetHistory = jest.fn<() => Promise<void>>();
const mockGetAllExercises = jest.fn<() => Promise<unknown[]>>();
const mockGetWorkoutExercises = jest.fn<() => Promise<unknown[]>>();
const mockGetWorkoutSets = jest.fn<() => Promise<unknown[]>>();

jest.mock('@/src/repositories', () => ({
  getAllWeeklyReviews: (...args: unknown[]) => mockGetAllWeeklyReviews(...(args as [])),
  getLatestWeeklyReview: (...args: unknown[]) => mockGetLatestWeeklyReview(...(args as [])),
  getCurrentCycle: (...args: unknown[]) => mockGetCurrentCycle(...(args as [])),
  getLatestAppliedPlanAdjustment: (...args: unknown[]) =>
    mockGetLatestAppliedPlanAdjustment(...(args as [])),
  getLatestBodyweight: (...args: unknown[]) => mockGetLatestBodyweight(...(args as [])),
  getNutritionByDateRange: (...args: unknown[]) => mockGetNutritionByDateRange(...(args as [])),
  getProfile: (...args: unknown[]) => mockGetProfile(...(args as [])),
  updateProfile: (...args: unknown[]) => mockUpdateProfile(...(args as [])),
  saveWeeklyReview: (...args: unknown[]) => mockSaveWeeklyReview(...(args as [])),
  deleteWeeklyReview: (...args: unknown[]) => mockDeleteWeeklyReview(...(args as [])),
  getLatestNutritionTargetHistory: (...args: unknown[]) =>
    mockGetLatestNutritionTargetHistory(...(args as [])),
  addNutritionTargetHistory: (...args: unknown[]) =>
    mockAddNutritionTargetHistory(...(args as [])),
  deleteNutritionTargetHistory: (...args: unknown[]) =>
    mockDeleteNutritionTargetHistory(...(args as [])),
  getAllExercises: (...args: unknown[]) => mockGetAllExercises(...(args as [])),
  getWorkoutExercises: (...args: unknown[]) => mockGetWorkoutExercises(...(args as [])),
  getWorkoutSets: (...args: unknown[]) => mockGetWorkoutSets(...(args as [])),
}));

const mockGetWorkoutsByDateRange = jest.fn<() => Promise<WorkoutSession[]>>();
jest.mock('@/src/repositories/workoutRepository', () => ({
  getWorkoutsByDateRange: (...args: unknown[]) =>
    mockGetWorkoutsByDateRange(...(args as [])),
}));

const mockGetBodyweightByDateRange = jest.fn<() => Promise<Array<{ date: string; bodyweight: number }>>>();
const mockGetMuscleRecoveryReport = jest.fn<() => Promise<MuscleRecoveryEntry[]>>();
jest.mock('@/src/repositories/analyticsRepository', () => ({
  getBodyweightByDateRange: (...args: unknown[]) =>
    mockGetBodyweightByDateRange(...(args as [])),
  getMuscleRecoveryReport: (...args: unknown[]) =>
    mockGetMuscleRecoveryReport(...(args as [])),
}));

const mockAggregateFormTrends = jest.fn<() => Promise<unknown[]>>();
jest.mock('@/src/repositories/formAnalysisRepository', () => ({
  aggregateFormTrendsByDateRange: (...args: unknown[]) =>
    mockAggregateFormTrends(...(args as [])),
}));

const mockIsAIConfigured = jest.fn<() => boolean>();
const mockRequestWeeklyReview = jest.fn<
  (req: WeeklyReviewRequest, opts?: unknown) => Promise<{ data: unknown }>
>();
jest.mock('@/src/services/aiService', () => ({
  isAIConfigured: () => mockIsAIConfigured(),
  requestWeeklyReview: (req: WeeklyReviewRequest, opts?: unknown) =>
    mockRequestWeeklyReview(req, opts),
}));

const mockEvaluateNextWeekAdjustment = jest.fn<() => Promise<unknown>>();
const mockGetRecentInterventionOutcomes = jest.fn<
  () => Promise<RecentInterventionOutcomeSummary[]>
>();
const mockRollbackPlanAdjustment = jest.fn<() => Promise<void>>();
jest.mock('@/src/services/planAdjustment', () => ({
  evaluateNextWeekAdjustment: (...args: unknown[]) =>
    mockEvaluateNextWeekAdjustment(...(args as [])),
  getRecentInterventionOutcomes: (...args: unknown[]) =>
    mockGetRecentInterventionOutcomes(...(args as [])),
  rollbackPlanAdjustment: (...args: unknown[]) =>
    mockRollbackPlanAdjustment(...(args as [])),
}));

import { WeeklyReviewScreen } from './WeeklyReviewScreen';
import { WeeklyNutritionSummaryCard } from './components/WeeklyNutritionSummaryCard';
import { NutritionCalibrationCard } from './components/NutritionCalibrationCard';

const CJK_RE = /[\u4e00-\u9fff]/;

function collectAllText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(collectAllText).join(' ');
  }
  if (node && typeof node === 'object' && 'children' in node) {
    return collectAllText((node as { children?: unknown }).children);
  }
  return '';
}

const baseProfile: Profile = {
  id: 'profile-1',
  name: 'Alex',
  preferredUnit: 'kg',
  defaultSessionDuration: 60,
  preferredTrainingDaysPerWeek: 4,
  nutritionGoal: 'maintain',
  calorieTarget: 2600,
  proteinTargetGrams: 160,
  fatTargetGrams: 75,
  carbTargetGrams: 320,
};

const makeRecovery = (pct: number): MuscleRecoveryEntry[] => [
  {
    muscleGroup: 'Quads',
    recoveryPct: pct,
    status: pct >= 80 ? 'recovered' : pct >= 55 ? 'recovering' : 'fatigued',
    hoursSinceTrained: 24,
    effectiveSets7d: 10,
    contributions: [],
  },
  {
    muscleGroup: 'Chest',
    recoveryPct: pct,
    status: pct >= 80 ? 'recovered' : pct >= 55 ? 'recovering' : 'fatigued',
    hoursSinceTrained: 24,
    effectiveSets7d: 8,
    contributions: [],
  },
];

beforeEach(() => {
  jest.clearAllMocks();
  mockLanguage = 'en';
  mockDb = { __mock: 'db' } as unknown as PowerLogDatabase;

  mockGetAllWeeklyReviews.mockResolvedValue([]);
  mockGetLatestWeeklyReview.mockResolvedValue(null);
  mockGetCurrentCycle.mockResolvedValue({
    id: 'cycle-1',
    programId: 'prog-1',
    currentWeek: 3,
    currentDay: 2,
    currentPhase: 'accumulation',
    goal: 'hypertrophy',
    trainingDaysPerWeek: 4,
    isActive: true,
    startedAt: '2026-04-01',
  });
  mockGetLatestAppliedPlanAdjustment.mockResolvedValue(null);
  mockGetLatestBodyweight.mockResolvedValue({ bodyweight: 80 });
  mockGetNutritionByDateRange.mockResolvedValue([]);
  mockGetProfile.mockResolvedValue(baseProfile);
  mockGetWorkoutsByDateRange.mockResolvedValue([]);
  mockGetBodyweightByDateRange.mockResolvedValue([]);
  mockGetMuscleRecoveryReport.mockResolvedValue(makeRecovery(88));
  mockGetLatestNutritionTargetHistory.mockResolvedValue(null);
  mockGetAllExercises.mockResolvedValue([]);
  mockGetWorkoutExercises.mockResolvedValue([]);
  mockGetWorkoutSets.mockResolvedValue([]);
  mockAggregateFormTrends.mockResolvedValue([]);
  mockIsAIConfigured.mockReturnValue(true);
  mockEvaluateNextWeekAdjustment.mockResolvedValue(null);
  mockGetRecentInterventionOutcomes.mockResolvedValue([]);
  mockSaveWeeklyReview.mockResolvedValue({
    generatedAt: '2026-04-20T12:00:00.000Z',
  });
});

afterEach(() => {
  cleanup();
});

describe('WeeklyReviewScreen — Unified Weekly Decision & Intervention Ledger', () => {
  it('diagnoses fueling_deficit when training-day intake lags resolved targets under strain', async () => {
    mockGetWorkoutsByDateRange.mockResolvedValue([
      {
        id: 'w-1',
        date: '2026-04-15',
        startedAt: '2026-04-15T10:00:00Z',
        endedAt: '2026-04-15T11:00:00Z',
        durationSeconds: 3600,
        totalVolume: 8500,
        completionRate: 1,
        aiSummaryStatus: 'not_requested',
      },
      {
        id: 'w-2',
        date: '2026-04-17',
        startedAt: '2026-04-17T10:00:00Z',
        endedAt: '2026-04-17T11:00:00Z',
        durationSeconds: 3500,
        totalVolume: 8200,
        completionRate: 1,
        aiSummaryStatus: 'not_requested',
      },
    ]);
    mockGetWorkoutExercises.mockResolvedValue([
      { id: 'we-1', workoutSessionId: 'w-1', exerciseId: 'squat', orderIndex: 0 },
    ]);
    mockGetWorkoutSets.mockResolvedValue([
      {
        id: 's-1',
        workoutExerciseId: 'we-1',
        setNumber: 1,
        completed: true,
        isWarmup: false,
        plannedReps: 5,
        actualReps: 5,
        plannedRpe: 7.5,
        actualRpe: 8.6,
        actualWeight: 140,
      },
    ]);
    mockGetNutritionByDateRange.mockResolvedValue([
      {
        id: 'n-1',
        date: '2026-04-15',
        statusTags: [],
        totalCalories: 1950,
        totalProtein: 110,
        totalCarbs: 210,
        totalFat: 60,
        resolvedCalorieTarget: 2800,
        resolvedProteinTarget: 165,
      },
      {
        id: 'n-2',
        date: '2026-04-17',
        statusTags: [],
        totalCalories: 1900,
        totalProtein: 105,
        totalCarbs: 200,
        totalFat: 58,
        resolvedCalorieTarget: 2800,
        resolvedProteinTarget: 165,
      },
      {
        id: 'n-3',
        date: '2026-04-18',
        statusTags: [],
        totalCalories: 1850,
        totalProtein: 112,
        totalCarbs: 190,
        totalFat: 56,
        resolvedCalorieTarget: 2400,
        resolvedProteinTarget: 165,
      },
    ]);

    const screen = render(
      <WeeklyReviewScreen
        initialPeriod={{ start: '2026-04-14', end: '2026-04-20' }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('weekly-unified-decision-card')).toBeTruthy();
      expect(screen.getByTestId('weekly-decision-cause-badge')).toHaveTextContent(
        'Fueling Deficit',
      );
    });

    // Zero raw Chinese characters in English mode
    expect(CJK_RE.test(collectAllText(screen.toJSON()))).toBe(false);
  });

  it('diagnoses fatigue when RPE spikes and reps are missed despite solid fueling', async () => {
    mockGetWorkoutsByDateRange.mockResolvedValue([
      {
        id: 'w-1',
        date: '2026-04-15',
        startedAt: '2026-04-15T10:00:00Z',
        endedAt: '2026-04-15T11:00:00Z',
        durationSeconds: 3600,
        totalVolume: 8500,
        completionRate: 0.9,
        aiSummaryStatus: 'not_requested',
      },
    ]);
    mockGetWorkoutExercises.mockResolvedValue([
      { id: 'we-1', workoutSessionId: 'w-1', exerciseId: 'squat', orderIndex: 0 },
    ]);
    mockGetWorkoutSets.mockResolvedValue([
      {
        id: 's-1',
        workoutExerciseId: 'we-1',
        setNumber: 1,
        completed: true,
        isWarmup: false,
        plannedReps: 5,
        actualReps: 3,
        plannedRpe: 8,
        actualRpe: 9.5,
        actualWeight: 150,
      },
      {
        id: 's-2',
        workoutExerciseId: 'we-1',
        setNumber: 2,
        completed: true,
        isWarmup: false,
        plannedReps: 5,
        actualReps: 4,
        plannedRpe: 8,
        actualRpe: 9.5,
        actualWeight: 150,
      },
    ]);
    mockGetMuscleRecoveryReport.mockResolvedValue(makeRecovery(48));
    mockGetNutritionByDateRange.mockResolvedValue([
      {
        id: 'n-1',
        date: '2026-04-15',
        statusTags: [],
        totalCalories: 2780,
        totalProtein: 165,
        totalCarbs: 340,
        totalFat: 75,
        resolvedCalorieTarget: 2800,
        resolvedProteinTarget: 165,
      },
      {
        id: 'n-2',
        date: '2026-04-16',
        statusTags: [],
        totalCalories: 2420,
        totalProtein: 162,
        totalCarbs: 280,
        totalFat: 74,
        resolvedCalorieTarget: 2400,
        resolvedProteinTarget: 165,
      },
    ]);

    const screen = render(
      <WeeklyReviewScreen
        initialPeriod={{ start: '2026-04-14', end: '2026-04-20' }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('weekly-decision-cause-badge')).toHaveTextContent(
        'Accumulated Fatigue',
      );
    });
  });

  it('renders intervention outcome attribution rows and passes unifiedWeeklyDecision + interventionOutcomes to requestWeeklyReview', async () => {
    mockGetWorkoutsByDateRange.mockResolvedValue([
      {
        id: 'w-1',
        date: '2026-04-16',
        startedAt: '2026-04-16T10:00:00Z',
        endedAt: '2026-04-16T11:00:00Z',
        durationSeconds: 3600,
        totalVolume: 9000,
        completionRate: 1,
        aiSummaryStatus: 'not_requested',
      },
    ]);
    mockGetAllExercises.mockResolvedValue([
      {
        id: 'squat',
        nameEn: 'Back Squat',
        nameZh: '深蹲',
        muscleGroups: ['Quads'],
        role: 'primary',
      },
    ]);
    mockGetWorkoutExercises.mockResolvedValue([
      { id: 'we-1', workoutSessionId: 'w-1', exerciseId: 'squat', orderIndex: 0 },
    ]);
    mockGetWorkoutSets.mockResolvedValue([
      {
        id: 's-1',
        workoutExerciseId: 'we-1',
        setNumber: 1,
        completed: true,
        isWarmup: false,
        plannedReps: 5,
        actualReps: 5,
        plannedRpe: 8,
        actualRpe: 8,
        actualWeight: 145,
      },
    ]);
    mockGetNutritionByDateRange.mockResolvedValue([
      {
        id: 'n-1',
        date: '2026-04-16',
        statusTags: [],
        totalCalories: 2790,
        totalProtein: 164,
        totalCarbs: 340,
        totalFat: 76,
        resolvedCalorieTarget: 2800,
        resolvedProteinTarget: 165,
      },
      {
        id: 'n-2',
        date: '2026-04-17',
        statusTags: [],
        totalCalories: 2410,
        totalProtein: 162,
        totalCarbs: 285,
        totalFat: 74,
        resolvedCalorieTarget: 2400,
        resolvedProteinTarget: 165,
      },
    ]);
    mockGetRecentInterventionOutcomes.mockResolvedValue([
      {
        historyId: 'hist-1',
        appliedAt: '2026-04-12T08:00:00.000Z',
        triggerType: 'weekly_review',
        summary: 'Squat -5% reduced RPE drift',
        rpeDeviationBefore: 1.4,
        rpeDeviationAfter: 0.2,
        verdict: 'improved',
        attributionZh: '深蹲减重 5% 后，平均 RPE 偏差从 +1.4 降至 +0.2。',
        attributionEn: 'Squat -5% lowered RPE drift from +1.4 to +0.2.',
      },
    ]);
    mockRequestWeeklyReview.mockResolvedValue({
      data: {
        weekSummary: 'Solid week with steady recovery.',
        liftAnalysis: [],
        fatigueSigns: [],
        suggestions: [],
        deloadRecommendation: {
          needed: false,
          level: 'none',
          reasoning: 'Readiness is high.',
        },
        nextWeekFocus: 'Add 2.5 kg to squat top set.',
      },
    });

    const screen = render(
      <WeeklyReviewScreen
        initialPeriod={{ start: '2026-04-14', end: '2026-04-20' }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('weekly-decision-cause-badge')).toHaveTextContent(
        'Ready to Progress',
      );
      expect(
        screen.getByTestId('weekly-intervention-outcomes-card'),
      ).toBeTruthy();
      expect(screen.getByTestId('intervention-outcome-row-hist-1')).toBeTruthy();
    });

    expect(
      screen.getByText('Squat -5% lowered RPE drift from +1.4 to +0.2.'),
    ).toBeTruthy();
    expect(screen.getByText('RPE +1.4 → +0.2')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByText('Generate Weekly Review'));
    });

    await waitFor(() => {
      expect(mockRequestWeeklyReview).toHaveBeenCalledTimes(1);
    });

    const payload = mockRequestWeeklyReview.mock.calls[0][0];
    expect(payload.unifiedWeeklyDecision).toBeDefined();
    expect(payload.unifiedWeeklyDecision?.primaryCause).toBe('ready_to_progress');
    expect(payload.unifiedWeeklyDecision?.nutritionAdherencePct).toBeGreaterThan(95);
    expect(payload.interventionOutcomes).toEqual([
      {
        appliedAt: '2026-04-12T08:00:00.000Z',
        triggerType: 'weekly_review',
        summary: 'Squat -5% lowered RPE drift from +1.4 to +0.2.',
        verdict: 'improved',
      },
    ]);
  });
});

describe('WeeklyNutritionSummaryCard — Target Adherence', () => {
  it('displays target-relative adherence using persisted resolvedCalorieTarget and skips partial logs', () => {
    const entries: NutritionEntry[] = [
      {
        id: 'n-1',
        date: '2026-04-15',
        statusTags: [],
        totalCalories: 2800,
        totalProtein: 165,
        totalCarbs: 340,
        totalFat: 75,
        resolvedCalorieTarget: 2800,
        resolvedProteinTarget: 165,
      },
      {
        id: 'n-2',
        date: '2026-04-16',
        statusTags: [],
        totalCalories: 2300,
        totalProtein: 160,
        totalCarbs: 260,
        totalFat: 72,
        resolvedCalorieTarget: 2300,
        resolvedProteinTarget: 160,
      },
      {
        id: 'n-partial',
        date: '2026-04-17',
        statusTags: [],
        totalCalories: 600,
        totalProtein: 35,
        totalCarbs: 70,
        totalFat: 18,
        resolvedCalorieTarget: 2800,
        resolvedProteinTarget: 165,
        isPartialLog: true,
      },
    ];

    const screen = render(
      <WeeklyNutritionSummaryCard
        entries={entries}
        profile={baseProfile}
        latestBodyweightKg={80}
        totalDays={7}
        isZh={false}
        trainingDatesSet={new Set(['2026-04-15', '2026-04-17'])}
      />,
    );

    const adherenceRow = screen.getByTestId('weekly-nutrition-target-adherence');
    expect(adherenceRow).toHaveTextContent(/Target Adherence/);
    expect(adherenceRow).toHaveTextContent(/100% · Protein 100%/);

    const dayTypeRow = screen.getByTestId('weekly-nutrition-daytype-adherence');
    expect(dayTypeRow).toHaveTextContent(/Train 100%/);
    expect(dayTypeRow).toHaveTextContent(/Rest 100%/);

    // Old raw training vs rest calorie avg row is replaced
    expect(screen.queryByText('Training vs Rest Avg')).toBeNull();
    expect(CJK_RE.test(collectAllText(screen.toJSON()))).toBe(false);
  });
});

describe('NutritionCalibrationCard — No-Op Suppression', () => {
  const currentTargets = {
    calorieTarget: 2600,
    proteinTarget: 160,
    fatTarget: 75,
    carbTarget: 320,
  };

  it('hides Apply CTA and shows explanation when hasMeaningfulNutritionChange is false', () => {
    const screen = render(
      <NutritionCalibrationCard
        isZh={false}
        calibration={{
          needed: true,
          confidence: 'medium',
          reasoning: 'Minor calorie drift within noise band.',
          proposedTargets: { calorieTarget: 2630 },
        }}
        currentTargets={currentTargets}
        hasMeaningfulNutritionChange={false}
        isApplying={false}
        appliedJustNow={false}
        canRollback={false}
        isRollingBack={false}
        onApply={jest.fn()}
        onRollback={jest.fn()}
      />,
    );

    expect(screen.queryByTestId('nutrition-calibration-apply-btn')).toBeNull();
    expect(screen.getByTestId('nutrition-calibration-noop-hint')).toBeTruthy();
    expect(CJK_RE.test(collectAllText(screen.toJSON()))).toBe(false);
  });

  it('shows enabled Apply CTA when hasMeaningfulNutritionChange is true and targets differ', () => {
    const onApply = jest.fn();
    const screen = render(
      <NutritionCalibrationCard
        isZh={false}
        calibration={{
          needed: true,
          confidence: 'high',
          reasoning: 'High-confidence TDEE supports +150 kcal increase.',
          proposedTargets: { calorieTarget: 2750 },
        }}
        currentTargets={currentTargets}
        hasMeaningfulNutritionChange={true}
        isApplying={false}
        appliedJustNow={false}
        canRollback={false}
        isRollingBack={false}
        onApply={onApply}
        onRollback={jest.fn()}
      />,
    );

    const btn = screen.getByTestId('nutrition-calibration-apply-btn');
    expect(btn).toBeTruthy();
    fireEvent.press(btn);
    expect(onApply).toHaveBeenCalledTimes(1);
  });
});
