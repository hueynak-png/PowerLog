import React from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { PowerLogDatabase } from '@/src/db/types';
import type { NutritionEntry, Profile, SetFormAnalysisRecord } from '@/src/domain/types';
import type {
  ExercisePersonalRecord,
  MuscleRecoveryEntry,
  WeeklyMuscleGroupHardSets,
} from '@/src/repositories/analyticsRepository';

/* -------------------------------------------------------------------------- */
/* Module mocks                                                               */
/* -------------------------------------------------------------------------- */

let mockLanguage = 'zh-CN';
let mockColorScheme: 'light' | 'dark' = 'light';
let mockResponsive = {
  width: 390,
  height: 844,
  isDesktop: false,
  isTablet: false,
  isCompact: true,
};
let mockDb: PowerLogDatabase | null = { __mock: 'db' } as unknown as PowerLogDatabase;

const mockRouterPush = jest.fn();

const ZH_TRANSLATIONS: Record<string, string> = {
  'nav.analytics': '数据分析',
  'common.loadingAnalytics': '正在加载分析…',
  'common.complete': '完成',
  'analytics.strengthTrendsWorkload': '力量趋势、训练负荷与恢复状态一览。',
  'analytics.bodyweight': '体重',
  'analytics.bodyweightContext': '体重变化参考',
  'analytics.strengthBoard': '力量面板',
  'analytics.currentEstimated1RM': '三大项当前预估 1RM',
  'analytics.estimated1RMTrend': '1RM 趋势',
  'analytics.followMainLiftStrength': '追踪主项力量变化方向。',
  'analytics.squat': '深蹲',
  'analytics.bench': '卧推',
  'analytics.deadlift': '硬拉',
  'analytics.intensityBalance': '强度平衡',
  'analytics.rpeBreakdown': 'RPE 分布图',
  'analytics.recoveryRpe': '恢复 (<6)',
  'analytics.low67': '低 (6-7)',
  'analytics.med7585': '中 (7.5-8.5)',
  'analytics.high9plus': '高 (9+)',
  'analytics.weeklyHardSets': '每周肌群有效组',
  'analytics.weeklyHardSetsSub': '建议区间 {{min}}–{{max}} 组',
  'analytics.volumeLow': '偏低',
  'analytics.volumeOptimal': '理想',
  'analytics.volumeHigh': '偏高',
  'analytics.weeklyVolume': '周训练量',
  'analytics.tonnageByWeek': '每周总训练量',
  'analytics.totalVolumeKg': '总训练量（kg）',
  'analytics.whichAreasReceivedWork': '各肌群训练负荷',
  'analytics.volumeByMuscleGroup': '肌群训练量',
  'analytics.weeklyCompletionRate': '周完成率',
  'analytics.howMuchPlannedWork': '计划完成比例',
  'analytics.avgCompletionPct': '平均完成率',
  'analytics.bw7dTrend': '7 日均重趋势',
  'analytics.bw7dDelta': '近 7 日均重 {{recent}} kg（{{delta}} kg / {{pct}}%）',
  'achievements.analyticsHeaderPill': '里程碑',
  'muscleGroups.quads': '股四头肌',
  'muscleGroups.chest': '胸部',
  'chart.noData': '暂无数据',
  'chart.logFewSessions': '完成几次训练以解锁此趋势。',
  'chart.logMoreSessions': '记录更多训练以显示图表。',
  'chart.peak': '峰值 {{value}}',
  'chart.latestSample': '最新 {{label}}',
};

const EN_TRANSLATIONS: Record<string, string> = {
  'nav.analytics': 'Analytics',
  'common.loadingAnalytics': 'Loading analytics...',
  'common.complete': 'Complete',
  'analytics.strengthTrendsWorkload': 'Strength trends and recovery context.',
  'analytics.bodyweight': 'Bodyweight',
  'analytics.bodyweightContext': 'Bodyweight trend context',
  'analytics.strengthBoard': 'Strength board',
  'analytics.currentEstimated1RM': 'Current estimated 1RM for the big three.',
  'analytics.estimated1RMTrend': 'Estimated 1RM Trend',
  'analytics.followMainLiftStrength': 'Follow main lift strength direction.',
  'analytics.squat': 'Squat',
  'analytics.bench': 'Bench',
  'analytics.deadlift': 'Deadlift',
  'analytics.intensityBalance': 'Intensity balance',
  'analytics.rpeBreakdown': 'RPE Breakdown',
  'analytics.recoveryRpe': 'Recovery (<6)',
  'analytics.low67': 'Low (6-7)',
  'analytics.med7585': 'Med (7.5-8.5)',
  'analytics.high9plus': 'High (9+)',
  'analytics.weeklyHardSets': 'Weekly Hard Sets',
  'analytics.weeklyHardSetsSub': 'Target {{min}}–{{max}} sets',
  'analytics.volumeLow': 'Low',
  'analytics.volumeOptimal': 'Optimal',
  'analytics.volumeHigh': 'High',
  'analytics.weeklyVolume': 'Weekly Volume',
  'analytics.tonnageByWeek': 'Tonnage by week',
  'analytics.totalVolumeKg': 'Total Volume (kg)',
  'analytics.whichAreasReceivedWork': 'Workload by muscle group',
  'analytics.volumeByMuscleGroup': 'Volume by Muscle Group',
  'analytics.weeklyCompletionRate': 'Weekly Completion Rate',
  'analytics.howMuchPlannedWork': 'Planned work completed',
  'analytics.avgCompletionPct': 'Avg Completion',
  'analytics.bw7dTrend': '7d Avg Weight',
  'analytics.bw7dDelta': '7d avg {{recent}} kg ({{delta}} kg / {{pct}}%)',
  'achievements.analyticsHeaderPill': 'Milestones',
  'muscleGroups.quads': 'Quads',
  'muscleGroups.chest': 'Chest',
  'chart.noData': 'No data',
  'chart.logFewSessions': 'Log a few sessions to unlock this trend.',
  'chart.logMoreSessions': 'Log more sessions to view chart.',
  'chart.peak': 'Peak {{value}}',
  'chart.latestSample': 'Latest {{label}}',
};

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      const dict = mockLanguage.startsWith('zh') ? ZH_TRANSLATIONS : EN_TRANSLATIONS;
      let template = dict[key] ?? (typeof params?.defaultValue === 'string' ? params.defaultValue : key);
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          if (k === 'defaultValue') continue;
          template = template.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
        }
      }
      return template;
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

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  return {
    __esModule: true,
    useRouter: () => ({ push: mockRouterPush }),
    useFocusEffect: (cb: () => void | (() => void)) => {
      ReactLib.useEffect(() => cb(), [cb]);
    },
  };
});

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

jest.mock('@/components/useColorScheme', () => ({
  __esModule: true,
  useColorScheme: () => mockColorScheme,
}));

jest.mock('@/src/hooks/useDatabase', () => ({
  __esModule: true,
  useDatabase: () => mockDb,
}));

jest.mock('@/src/hooks/useResponsiveLayout', () => ({
  __esModule: true,
  useResponsiveLayout: () => mockResponsive,
}));

jest.mock('@/src/lib/haptics', () => ({
  __esModule: true,
  triggerHapticSelection: jest.fn(),
  triggerHapticSuccess: jest.fn(),
  triggerHapticWarning: jest.fn(),
}));

const mockSetAthleteSex = jest.fn();
jest.mock('@/src/lib/strengthScore', () => {
  const actual = jest.requireActual('@/src/lib/strengthScore') as typeof import('@/src/lib/strengthScore');
  return {
    __esModule: true,
    ...actual,
    getAthleteSex: jest.fn(() => 'male'),
    setAthleteSex: (...args: unknown[]) => mockSetAthleteSex(...args),
  };
});

const mockGetWeeklyVolume = jest.fn<() => Promise<Array<{ weekStart: string; totalVolume: number }>>>();
const mockGetE1RMHistory = jest.fn<(_db: unknown, lift: string) => Promise<Array<{ date: string; e1rm: number }>>>();
const mockGetRPEDistribution = jest.fn<() => Promise<{ recovery: number; low: number; medium: number; high: number }>>();
const mockGetWeeklyCompletionRate = jest.fn<() => Promise<Array<{ weekStart: string; rate: number }>>>();
const mockGetBodyweightTrend = jest.fn<() => Promise<Array<{ date: string; bodyweight: number }>>>();
const mockGetMuscleGroupVolume = jest.fn<() => Promise<Array<{ muscleGroup: string; volume: number }>>>();
const mockGetCurrentE1rmForLift = jest.fn<(_db: unknown, lift: string) => Promise<number | null>>();
const mockGetMaxes = jest.fn<() => Promise<unknown[]>>();
const mockGetWorkoutsByDateRange = jest.fn<() => Promise<unknown[]>>();
const mockGetCurrentCycle = jest.fn<() => Promise<{ trainingDaysPerWeek?: number } | null>>();
const mockGetRecentNutrition = jest.fn<() => Promise<NutritionEntry[]>>();
const mockGetProfile = jest.fn<() => Promise<Profile | null>>();
const mockGetEvaluatedAchievements = jest.fn<() => Promise<unknown>>();

jest.mock('@/src/repositories', () => ({
  __esModule: true,
  getWeeklyVolume: (...args: unknown[]) => mockGetWeeklyVolume(...(args as [])),
  getE1RMHistory: (...args: unknown[]) => mockGetE1RMHistory(...(args as [unknown, string])),
  getRPEDistribution: (...args: unknown[]) => mockGetRPEDistribution(...(args as [])),
  getWeeklyCompletionRate: (...args: unknown[]) => mockGetWeeklyCompletionRate(...(args as [])),
  getBodyweightTrend: (...args: unknown[]) => mockGetBodyweightTrend(...(args as [])),
  getMuscleGroupVolume: (...args: unknown[]) => mockGetMuscleGroupVolume(...(args as [])),
  getCurrentE1rmForLift: (...args: unknown[]) => mockGetCurrentE1rmForLift(...(args as [unknown, string])),
  getMaxes: (...args: unknown[]) => mockGetMaxes(...(args as [])),
  getWorkoutsByDateRange: (...args: unknown[]) => mockGetWorkoutsByDateRange(...(args as [])),
  getCurrentCycle: (...args: unknown[]) => mockGetCurrentCycle(...(args as [])),
  getRecentNutrition: (...args: unknown[]) => mockGetRecentNutrition(...(args as [])),
  getProfile: (...args: unknown[]) => mockGetProfile(...(args as [])),
  getEvaluatedAchievements: (...args: unknown[]) => mockGetEvaluatedAchievements(...(args as [])),
}));

const mockGetMuscleRecoveryReport = jest.fn<() => Promise<MuscleRecoveryEntry[]>>();
const mockGetPersonalRecords = jest.fn<() => Promise<ExercisePersonalRecord[]>>();
const mockGetWeeklyMuscleGroupHardSets = jest.fn<() => Promise<WeeklyMuscleGroupHardSets[]>>();
const mockExportAnalyticsCsv = jest.fn<() => Promise<string>>();

jest.mock('@/src/repositories/analyticsRepository', () => ({
  __esModule: true,
  getMuscleRecoveryReport: (...args: unknown[]) => mockGetMuscleRecoveryReport(...(args as [])),
  getPersonalRecords: (...args: unknown[]) => mockGetPersonalRecords(...(args as [])),
  getWeeklyMuscleGroupHardSets: (...args: unknown[]) => mockGetWeeklyMuscleGroupHardSets(...(args as [])),
  exportAnalyticsCsv: (...args: unknown[]) => mockExportAnalyticsCsv(...(args as [])),
  normalizeMajorMuscleGroup: (raw: string) => raw.trim().toLowerCase(),
}));

const mockGetRecentSetFormAnalyses = jest.fn<() => Promise<SetFormAnalysisRecord[]>>();
jest.mock('@/src/repositories/formAnalysisRepository', () => ({
  __esModule: true,
  getRecentSetFormAnalyses: (...args: unknown[]) => mockGetRecentSetFormAnalyses(...(args as [])),
}));

jest.mock('@/src/services/athleteCoachContextService', () => ({
  __esModule: true,
  parseWeeklyVolumeBounds: () => ({ min: 8, max: 16 }),
}));

import { AnalyticsScreen } from './AnalyticsScreen';

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const SAMPLE_PRS: ExercisePersonalRecord[] = [
  { exerciseId: 'ex-1', nameZh: '杠铃深蹲', nameEn: 'Barbell Squat', liftFamily: 'squat', role: 'competition', bestWeight: 180, bestWeightReps: 3, bestWeightDate: '2026-03-01', bestE1rm: 198, bestE1rmWeight: 180, bestE1rmReps: 3, bestE1rmDate: '2026-03-01' },
  { exerciseId: 'ex-2', nameZh: '杠铃卧推', nameEn: 'Bench Press', liftFamily: 'bench', role: 'competition', bestWeight: 120, bestWeightReps: 3, bestWeightDate: '2026-03-02', bestE1rm: 132, bestE1rmWeight: 120, bestE1rmReps: 3, bestE1rmDate: '2026-03-02' },
  { exerciseId: 'ex-3', nameZh: '传统硬拉', nameEn: 'Deadlift', liftFamily: 'deadlift', role: 'competition', bestWeight: 210, bestWeightReps: 2, bestWeightDate: '2026-03-03', bestE1rm: 224, bestE1rmWeight: 210, bestE1rmReps: 2, bestE1rmDate: '2026-03-03' },
  { exerciseId: 'ex-4', nameZh: '站姿推举', nameEn: 'Overhead Press', liftFamily: 'upper', role: 'variation', bestWeight: 75, bestWeightReps: 4, bestWeightDate: '2026-03-04', bestE1rm: 85, bestE1rmWeight: 75, bestE1rmReps: 4, bestE1rmDate: '2026-03-04' },
  { exerciseId: 'ex-5', nameZh: '罗马尼亚硬拉', nameEn: 'Romanian Deadlift', liftFamily: 'deadlift', role: 'variation', bestWeight: 150, bestWeightReps: 6, bestWeightDate: '2026-03-05', bestE1rm: 180, bestE1rmWeight: 150, bestE1rmReps: 6, bestE1rmDate: '2026-03-05' },
  { exerciseId: 'ex-6', nameZh: '暂停卧推', nameEn: 'Paused Bench', liftFamily: 'bench', role: 'variation', bestWeight: 112.5, bestWeightReps: 3, bestWeightDate: '2026-03-06', bestE1rm: 124, bestE1rmWeight: 112.5, bestE1rmReps: 3, bestE1rmDate: '2026-03-06' },
];

const SAMPLE_RECOVERY: MuscleRecoveryEntry[] = [
  {
    muscleGroup: 'quads',
    recoveryPct: 62,
    status: 'recovering',
    effectiveSets7d: 10,
    hoursSinceTrained: 18,
    contributions: [
      { exerciseNameZh: '杠铃深蹲', exerciseNameEn: 'Barbell Squat', effectiveSets: 6, lastDate: '2026-03-09' },
    ],
  },
  {
    muscleGroup: 'chest',
    recoveryPct: 95,
    status: 'recovered',
    effectiveSets7d: 8,
    hoursSinceTrained: 72,
    contributions: [],
  },
];

const SAMPLE_HARD_SETS: WeeklyMuscleGroupHardSets[] = [
  { muscleGroup: 'quads', directSets: 10, indirectSets: 4, effectiveSets: 12, status: 'optimal' },
  { muscleGroup: 'chest', directSets: 6, indirectSets: 0, effectiveSets: 6, status: 'low' },
];

const SAMPLE_VBT: SetFormAnalysisRecord[] = [
  {
    id: 'vbt-1',
    workoutSetId: 'set-1',
    liftFamily: 'squat',
    exerciseNameZh: '',
    exerciseNameEn: '',
    weightKg: 160,
    repCount: 5,
    firstRepMcvMs: 0.68,
    lastRepMcvMs: 0.51,
    velocityLossPct: 25,
    suggestedRpe: 8,
    actualRpeAtSave: 8.5,
    analyzedDate: '2026-03-09',
    analyzedAt: '2026-03-09T10:00:00Z',
  } as SetFormAnalysisRecord,
];

function setupDefaultMocks() {
  mockGetWeeklyVolume.mockResolvedValue([
    { weekStart: '2026-03-02', totalVolume: 14200 },
    { weekStart: '2026-03-09', totalVolume: 16800 },
  ]);
  mockGetE1RMHistory.mockImplementation((_db, lift) => {
    const base = lift === 'squat' ? 185 : lift === 'bench' ? 125 : 215;
    return Promise.resolve([
      { date: '2026-02-20', e1rm: base - 5 },
      { date: '2026-03-09', e1rm: base },
    ]);
  });
  mockGetRPEDistribution.mockResolvedValue({ recovery: 2, low: 8, medium: 12, high: 4 });
  mockGetWeeklyCompletionRate.mockResolvedValue([
    { weekStart: '2026-03-02', rate: 0.9 },
    { weekStart: '2026-03-09', rate: 0.95 },
  ]);
  mockGetBodyweightTrend.mockResolvedValue([
    { date: '2026-03-01', bodyweight: 82.4 },
    { date: '2026-03-09', bodyweight: 81.8 },
  ]);
  mockGetMuscleGroupVolume.mockResolvedValue([
    { muscleGroup: 'quads', volume: 9500 },
    { muscleGroup: 'chest', volume: 6200 },
  ]);
  mockGetCurrentE1rmForLift.mockImplementation((_db, lift) =>
    Promise.resolve(lift === 'squat' ? 190 : lift === 'bench' ? 130 : 220),
  );
  mockGetMaxes.mockResolvedValue([]);
  mockGetWorkoutsByDateRange.mockResolvedValue([
    { id: 'w1', date: '2026-03-09', endedAt: '2026-03-09T11:00:00Z', durationSeconds: 3600 },
  ]);
  mockGetCurrentCycle.mockResolvedValue({ trainingDaysPerWeek: 4 });
  mockGetRecentNutrition.mockResolvedValue([]);
  mockGetProfile.mockResolvedValue(null);
  mockGetPersonalRecords.mockResolvedValue(SAMPLE_PRS);
  mockGetMuscleRecoveryReport.mockResolvedValue(SAMPLE_RECOVERY);
  mockGetWeeklyMuscleGroupHardSets.mockResolvedValue(SAMPLE_HARD_SETS);
  mockGetRecentSetFormAnalyses.mockResolvedValue(SAMPLE_VBT);
  mockGetEvaluatedAchievements.mockResolvedValue({
    summary: { unlockedCount: 6, totalCount: 24 },
  });
  mockExportAnalyticsCsv.mockResolvedValue('date,exercise,weight,reps\n2026-03-09,Squat,160,5');
}

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

describe('AnalyticsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLanguage = 'zh-CN';
    mockColorScheme = 'light';
    mockDb = { __mock: 'db' } as unknown as PowerLogDatabase;
    mockResponsive = {
      width: 390,
      height: 844,
      isDesktop: false,
      isTablet: false,
      isCompact: true,
    };
    setupDefaultMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders permanent summary, StrengthBoardCard, and StrengthPrTab by default', async () => {
    const screen = render(<AnalyticsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('analytics-strength-board')).toBeTruthy();
    });

    // Permanent summary & StrengthBoardCard (Big-3 + DOTS/IPF GL)
    expect(screen.getByText('81.8 kg')).toBeTruthy();
    expect(screen.getByText('1 / 4 练')).toBeTruthy();
    expect(screen.getByText('DOTS')).toBeTruthy();
    expect(screen.getByText('IPF GL')).toBeTruthy();

    // Default tab: Strength & PR
    expect(screen.getByTestId('analytics-tab-strength-e1rm')).toBeTruthy();
    expect(screen.getByTestId('analytics-pr-wall')).toBeTruthy();
    expect(screen.getByTestId('analytics-vbt-history')).toBeTruthy();
    expect(screen.getByTestId('analytics-rpe-distribution')).toBeTruthy();

    // Other tabs are not mounted yet
    expect(screen.queryByTestId('analytics-muscle-recovery')).toBeNull();
    expect(screen.queryByTestId('analytics-bodyweight')).toBeNull();

    // VBT linked badge uses clean text without emoji
    expect(screen.getByText('已关联')).toBeTruthy();
  });

  it('switches cleanly across Strength, Recovery & Volume, and Body & Nutrition tabs', async () => {
    const screen = render(<AnalyticsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('analytics-sub-tabs')).toBeTruthy();
    });

    // Switch to Recovery & Volume tab
    fireEvent.press(screen.getByTestId('analytics-sub-tabs-option-recovery'));
    expect(screen.queryByTestId('analytics-tab-strength-e1rm')).toBeNull();
    expect(screen.getByTestId('analytics-muscle-recovery')).toBeTruthy();
    expect(screen.getByTestId('analytics-weekly-hard-sets')).toBeTruthy();
    expect(screen.getByTestId('analytics-weekly-volume')).toBeTruthy();
    expect(screen.getByTestId('analytics-muscle-volume')).toBeTruthy();
    expect(screen.getByTestId('analytics-completion-rate')).toBeTruthy();

    // Expand & collapse muscle recovery drilldown
    fireEvent.press(screen.getByTestId('muscle-recovery-row-quads'));
    expect(screen.getByTestId('muscle-recovery-drilldown-quads')).toBeTruthy();
    expect(screen.getByText('杠铃深蹲')).toBeTruthy();

    fireEvent.press(screen.getByTestId('muscle-recovery-row-quads'));
    expect(screen.queryByTestId('muscle-recovery-drilldown-quads')).toBeNull();

    // Switch to Body & Nutrition tab
    fireEvent.press(screen.getByTestId('analytics-sub-tabs-option-body'));
    expect(screen.queryByTestId('analytics-muscle-recovery')).toBeNull();
    expect(screen.getByTestId('analytics-bodyweight')).toBeTruthy();
    expect(screen.getByTestId('analytics-nutrition')).toBeTruthy();

    // Canonical SegmentedSlider inside NutritionAnalyticsCard switches macro charts
    fireEvent.press(screen.getByTestId('nutrition-metric-option-carbs'));
    expect(screen.getByText(/每日碳水/)).toBeTruthy();

    // Switch back to Strength & PR tab
    fireEvent.press(screen.getByTestId('analytics-sub-tabs-option-strength'));
    expect(screen.getByTestId('analytics-tab-strength-e1rm')).toBeTruthy();
    expect(screen.queryByTestId('analytics-bodyweight')).toBeNull();
  });

  it('supports lift filtering, PR wall expansion, athlete sex toggle, and date range reload', async () => {
    const screen = render(<AnalyticsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('analytics-pr-toggle')).toBeTruthy();
    });

    // Only top 5 PRs shown initially; 6th PR hidden until expanded
    expect(screen.queryByText('暂停卧推')).toBeNull();
    fireEvent.press(screen.getByTestId('analytics-pr-toggle'));
    expect(screen.getByText('暂停卧推')).toBeTruthy();

    // Filter 1RM charts to Squat only
    fireEvent.press(screen.getByTestId('analytics-lift-filter-option-squat'));
    expect(screen.getByTestId('analytics-lift-filter-option-squat').props.accessibilityState.selected).toBe(true);

    // Toggle male/female strength formula
    fireEvent.press(screen.getByTestId('analytics-sex-toggle'));
    expect(mockSetAthleteSex).toHaveBeenCalledWith('female');

    // Change global date range to 30D triggers fresh data load
    const callsBefore = mockGetWeeklyVolume.mock.calls.length;
    await act(async () => {
      fireEvent.press(screen.getByTestId('analytics-date-range-option-30d'));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(mockGetWeeklyVolume.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });

  it('renders cleanly in Desktop wide layout and English locale with navigation actions', async () => {
    mockLanguage = 'en';
    mockResponsive = {
      width: 1440,
      height: 900,
      isDesktop: true,
      isTablet: false,
      isCompact: false,
    };

    const screen = render(<AnalyticsScreen />);

    await waitFor(() => {
      expect(screen.getByText('Strength & PR')).toBeTruthy();
    });

    expect(screen.getByText('Recovery & Vol')).toBeTruthy();
    expect(screen.getByText('Body & Nutrition')).toBeTruthy();
    expect(screen.getByText('PR Wall')).toBeTruthy();
    expect(screen.getByText('Linked')).toBeTruthy();

    // Milestones & VBT navigation
    fireEvent.press(screen.getByTestId('analytics-milestones-entry'));
    expect(mockRouterPush).toHaveBeenCalledWith('/achievements');

    fireEvent.press(screen.getByLabelText('Open VBT'));
    expect(mockRouterPush).toHaveBeenCalledWith('/(tabs)/form-check');
  });

  it('displays error banner on load failure and recovers when pressing Retry', async () => {
    mockGetWeeklyVolume.mockRejectedValueOnce(new Error('SQLite busy'));

    const screen = render(<AnalyticsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('analytics-error-card')).toBeTruthy();
    });
    expect(screen.getByText('SQLite busy')).toBeTruthy();

    fireEvent.press(screen.getByTestId('analytics-retry-button'));

    await waitFor(() => {
      expect(screen.queryByTestId('analytics-error-card')).toBeNull();
      expect(screen.getByTestId('analytics-strength-board')).toBeTruthy();
    });
  });

  it('renders all 3 tabs cleanly in dark mode on Tablet layout', async () => {
    mockColorScheme = 'dark';
    mockResponsive = {
      width: 834,
      height: 1194,
      isDesktop: false,
      isTablet: true,
      isCompact: false,
    };

    const screen = render(<AnalyticsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('analytics-tab-strength-e1rm')).toBeTruthy();
    });

    fireEvent.press(screen.getByTestId('analytics-sub-tabs-option-recovery'));
    expect(screen.getByTestId('analytics-muscle-recovery')).toBeTruthy();

    fireEvent.press(screen.getByTestId('analytics-sub-tabs-option-body'));
    expect(screen.getByTestId('analytics-nutrition')).toBeTruthy();
  });
});
