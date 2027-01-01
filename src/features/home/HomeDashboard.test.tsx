import React from 'react';
import { StyleSheet } from 'react-native';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { darkColors, lightColors } from '@/src/theme/colors';
import { HomeDashboard } from './HomeDashboard';

let mockLanguage = 'zh-CN';
let mockColorScheme: 'light' | 'dark' = 'light';
let mockResponsive = { isDesktop: false, isTablet: false, isCompact: true, width: 390, height: 844 };

const mockRouterPush = jest.fn();
const mockConfirmAction = jest.fn();
const mockGetRecentWorkouts = jest.fn<() => Promise<any[]>>();
const mockGetCurrentCycle = jest.fn<() => Promise<any>>();
const mockGetProgramDayByWeekDay = jest.fn<() => Promise<any>>();
const mockHydrateActiveWorkout = jest.fn<() => Promise<any>>();

jest.mock('expo-router', () => ({
  __esModule: true,
  useRouter: () => ({
    push: mockRouterPush,
    replace: jest.fn(),
    back: jest.fn(),
  }),
  useFocusEffect: (cb: () => void) => {
    const ReactLib = jest.requireActual('react') as typeof import('react');
    ReactLib.useEffect(() => {
      cb();
    }, [cb]);
  },
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === 'common.durationMinutes') return `${params?.minutes ?? 0} min`;
      const zhMap: Record<string, string> = {
        'common.offlineReady': '离线就绪',
        'common.loadingDashboard': '加载中…',
        'common.date': '日期',
        'common.duration': '时长',
        'common.volume': '总训练量',
        'common.noWorkouts': '还没有训练记录',
        'nav.settings': '设置',
        'home.recentWorkout': '最近训练',
        'home.latestCompletedSession': '最近一次已完成训练',
        'home.startTodaysWorkout': '开始今日训练',
        'home.jumpIntoLogging': '快速开始记录训练',
        'home.restDay': '休息日',
        'home.restDayConfirm': 'Rest day confirm',
        'chart.noData': '暂无数据',
      };
      const enMap: Record<string, string> = {
        'common.offlineReady': 'Offline ready',
        'common.loadingDashboard': 'Loading dashboard…',
        'common.date': 'Date',
        'common.duration': 'Duration',
        'common.volume': 'Volume',
        'common.noWorkouts': 'No workouts yet',
        'nav.settings': 'Settings',
        'home.recentWorkout': 'Recent Workout',
        'home.latestCompletedSession': 'Your latest completed session at a glance.',
        'home.startTodaysWorkout': "Start today's workout",
        'home.jumpIntoLogging': 'Jump into logging.',
        'home.restDay': 'Rest Day',
        'home.restDayConfirm': 'Rest day confirm',
        'chart.noData': 'No data',
      };
      return (mockLanguage.startsWith('zh') ? zhMap : enMap)[key] ?? key;
    },
    i18n: {
      get language() {
        return mockLanguage;
      },
      get resolvedLanguage() {
        return mockLanguage;
      },
      changeLanguage: () => Promise.resolve(),
    },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

jest.mock('@/components/useColorScheme', () => ({
  __esModule: true,
  useColorScheme: () => mockColorScheme,
}));

jest.mock('@/src/hooks/useResponsiveLayout', () => ({
  __esModule: true,
  useResponsiveLayout: () => mockResponsive,
}));

const mockDb = {
  getFirstAsync: jest.fn(() => Promise.resolve(null)),
  getAllAsync: jest.fn(() => Promise.resolve([])),
  runAsync: jest.fn(() => Promise.resolve({ changes: 0 })),
};

jest.mock('@/src/hooks/useDatabase', () => ({
  __esModule: true,
  useDatabase: () => mockDb,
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
    SafeAreaView: ({ children, ...rest }: any) => ReactLib.createElement(View, rest, children),
    SafeAreaInsetsContext: ReactLib.createContext(insets),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
    initialWindowMetrics: { insets, frame },
  };
});

jest.mock('@/src/lib/haptics', () => ({
  __esModule: true,
  triggerHapticSelection: jest.fn(),
  triggerHapticSuccess: jest.fn(),
  triggerHapticWarning: jest.fn(),
}));

jest.mock('@/src/lib/alert', () => ({
  __esModule: true,
  confirmAction: (...args: unknown[]) => mockConfirmAction(...args),
  showAlert: jest.fn(),
}));

jest.mock('@/src/repositories', () => ({
  __esModule: true,
  deleteWorkoutSession: jest.fn(() => Promise.resolve()),
  getCurrentE1rmForLift: jest.fn((_db: unknown, lift: string) =>
    Promise.resolve(lift === 'squat' ? 180 : lift === 'bench' ? 120 : 220),
  ),
  getE1RMHistory: jest.fn(() => Promise.resolve([])),
  getLatestBodyweight: jest.fn(() => Promise.resolve({ id: 'bw-1', date: '2026-01-10', bodyweight: 80 })),
  getMaxes: jest.fn(() => Promise.resolve([])),
  getNutritionByDate: jest.fn(() => Promise.resolve(null)),
  getProfile: jest.fn(() => Promise.resolve(null)),
  getRecentNutrition: jest.fn(() => Promise.resolve([])),
  getRecentWorkouts: () => mockGetRecentWorkouts(),
}));

jest.mock('@/src/repositories/analyticsRepository', () => ({
  __esModule: true,
  getBodyweightByDateRange: jest.fn(() => Promise.resolve([])),
}));

jest.mock('@/src/repositories/formAnalysisRepository', () => ({
  __esModule: true,
  getRecentSetFormAnalyses: jest.fn(() => Promise.resolve([])),
}));

jest.mock('@/src/repositories/programRepository', () => ({
  __esModule: true,
  getCurrentCycle: () => mockGetCurrentCycle(),
  getProgramDayByWeekDay: () => mockGetProgramDayByWeekDay(),
  getRestDayByDate: jest.fn(() => Promise.resolve(null)),
  markDateAsRestDayAndShift: jest.fn(() => Promise.resolve()),
  removeRestDay: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/src/services/cloudSnapshotRestoreService', () => ({
  __esModule: true,
  restoreLatestCloudSnapshot: jest.fn(() => Promise.resolve()),
}));

jest.mock('@/src/services/syncService', () => ({
  __esModule: true,
  getLocalSyncStatus: () => ({ state: 'idle' }),
  subscribeToSyncStatus: () => () => undefined,
}));

jest.mock('@/src/services/nutritionContextService', () => ({
  __esModule: true,
  loadWeeklyTrainingNutritionContext: jest.fn(() => Promise.resolve(null)),
}));

jest.mock('@/src/stores/useActiveWorkoutStore', () => {
  const storeState = {
    session: null,
    startWorkoutFromProgram: jest.fn(() => Promise.resolve()),
    startWorkout: jest.fn(() => Promise.resolve()),
    hydrateActiveWorkout: () => mockHydrateActiveWorkout(),
    clearActiveSessionIfMatches: jest.fn(),
  };
  const useActiveWorkoutStore = (selector: (s: typeof storeState) => unknown) =>
    selector(storeState);
  useActiveWorkoutStore.getState = () => storeState;
  return {
    __esModule: true,
    clearPersistedActiveSession: jest.fn(),
    useActiveWorkoutStore,
  };
});

jest.mock('@/src/features/home/components/TodayNutritionCard', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    TodayNutritionCard: () => ReactLib.createElement(View, { testID: 'mock-today-nutrition' }),
  };
});

jest.mock('@/src/components/workout/ProgramDayPreviewModal', () => ({
  __esModule: true,
  ProgramDayPreviewModal: () => null,
}));

jest.mock('@/src/components/workout/BarbellPlateVisualizer', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    BarbellPlateVisualizer: () => ReactLib.createElement(View, { testID: 'mock-plate-visualizer' }),
  };
});

describe('HomeDashboard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLanguage = 'zh-CN';
    mockColorScheme = 'light';
    mockResponsive = { isDesktop: false, isTablet: false, isCompact: true, width: 390, height: 844 };
    mockGetRecentWorkouts.mockResolvedValue([
      {
        id: 'w-recent-42',
        date: '2026-01-12',
        durationSeconds: 3600,
        totalVolume: 12450,
      },
    ]);
    mockGetCurrentCycle.mockResolvedValue({
      id: 'c-1',
      programId: 'p-1',
      currentWeek: 2,
      currentDay: 3,
      currentPhase: 'accumulation',
    });
    mockGetProgramDayByWeekDay.mockResolvedValue({
      id: 'pd-1',
      title: 'Upper Strength',
      mainFocus: 'Bench Press',
      estimatedDuration: 60,
    });
    mockHydrateActiveWorkout.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
  });

  it('navigates to /workout/${id} when tapping Recent Workout card and renders linear chevron', async () => {
    const { getByTestId, getByText } = render(<HomeDashboard />);

    await waitFor(() => {
      expect(getByTestId('home-recent-workout-card')).toBeTruthy();
    });

    expect(getByTestId('home-recent-workout-chevron')).toBeTruthy();
    expect(getByText('累积期')).toBeTruthy();

    fireEvent.press(getByTestId('home-recent-workout-card'));
    expect(mockRouterPush).toHaveBeenCalledWith('/workout/w-recent-42');
  });

  it('renders mobile quick access parity for /achievements, /review, and /recovery with clear backup naming', async () => {
    const { getByTestId, getByText } = render(<HomeDashboard />);

    await waitFor(() => {
      expect(getByTestId('home-quick-achievements')).toBeTruthy();
    });

    expect(getByText('力量里程碑')).toBeTruthy();
    expect(getByText('AI 周报')).toBeTruthy();
    expect(getByText('本地备份')).toBeTruthy();

    fireEvent.press(getByTestId('home-quick-achievements'));
    expect(mockRouterPush).toHaveBeenCalledWith('/achievements');

    fireEvent.press(getByTestId('home-quick-review'));
    expect(mockRouterPush).toHaveBeenCalledWith('/review');

    fireEvent.press(getByTestId('home-quick-recovery'));
    expect(mockRouterPush).toHaveBeenCalledWith('/recovery?from=home');
  });

  it('localizes quick access, phase labels, and discard confirmation cleanly in English mode', async () => {
    mockLanguage = 'en';
    mockHydrateActiveWorkout.mockResolvedValue({
      id: 'w-active-7',
      date: '2026-01-14',
    });

    const { getByTestId, getByText } = render(<HomeDashboard />);

    await waitFor(() => {
      expect(getByTestId('home-discard-session-btn')).toBeTruthy();
    });

    expect(getByText('Accumulation')).toBeTruthy();
    expect(getByText('Milestones')).toBeTruthy();
    expect(getByText('Local Backups')).toBeTruthy();

    // liveDot uses theme.primary, NOT purple theme.accent (Rule 17)
    const liveDotStyle = StyleSheet.flatten(getByTestId('home-live-dot').props.style);
    expect(liveDotStyle.backgroundColor).toBe(lightColors.primary);
    expect(liveDotStyle.backgroundColor).not.toBe(lightColors.accent);

    fireEvent.press(getByTestId('home-discard-session-btn'));
    expect(mockConfirmAction).toHaveBeenCalledTimes(1);
    const [title, message] = mockConfirmAction.mock.calls[0] as [string, string];
    expect(title).toBe('Discard Workout');
    expect(message).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('enforces >= 44px touch target on settings button and avoids heavy black shadows in dark mode', async () => {
    mockColorScheme = 'dark';
    const { getByTestId } = render(<HomeDashboard />);

    await waitFor(() => {
      expect(getByTestId('home-settings-btn')).toBeTruthy();
    });

    const settingsBtn = getByTestId('home-settings-btn');
    const settingsStyle = StyleSheet.flatten(settingsBtn.props.style);
    expect(settingsStyle.width).toBeGreaterThanOrEqual(44);
    expect(settingsStyle.height).toBeGreaterThanOrEqual(44);
    expect(settingsStyle.shadowOpacity).toBeUndefined();

    const heroCardStyle = StyleSheet.flatten(getByTestId('home-hero-card').props.style);
    expect(heroCardStyle.backgroundColor).toBe(darkColors.surfaceRaised);
    expect(heroCardStyle.shadowOpacity).toBeUndefined();
    expect(String(heroCardStyle.boxShadow ?? '')).not.toContain('rgba(0, 0, 0, 0.40)');

    fireEvent.press(settingsBtn);
    expect(mockRouterPush).toHaveBeenCalledWith('/(tabs)/settings');
  });
});
