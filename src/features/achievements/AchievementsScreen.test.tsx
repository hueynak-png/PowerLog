import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { PowerLogDatabase } from '@/src/db/types';
import {
  ACHIEVEMENT_BY_ID,
  type AchievementEvaluationResult,
  type AchievementLocalState,
  type EvaluatedAchievement,
} from '@/src/lib/achievements';
import { darkColors } from '@/src/theme/colors';

/* -------------------------------------------------------------------------- */
/* Module mocks                                                               */
/* -------------------------------------------------------------------------- */

let mockLanguage = 'en';
let mockColorScheme: 'light' | 'dark' = 'light';
let mockResponsive = {
  width: 390,
  height: 844,
  isDesktop: false,
  isTablet: false,
  isCompact: true,
};
let mockDb: PowerLogDatabase | null = { __mock: 'db' } as unknown as PowerLogDatabase;
let mockLocalState: AchievementLocalState = {
  initialized: true,
  seenUnlockedIds: [],
  pinnedIds: [],
};

const mockRouterPush = jest.fn();
const mockRouterBack = jest.fn();
const mockRouterReplace = jest.fn();
const mockGetEvaluatedAchievements =
  jest.fn<() => Promise<AchievementEvaluationResult>>();

jest.mock('react-i18next', () => {
  const enDict = jest.requireActual('@/src/i18n/locales/en/common.json') as Record<
    string,
    unknown
  >;
  const zhDict = jest.requireActual('@/src/i18n/locales/zh-CN/common.json') as Record<
    string,
    unknown
  >;

  const lookup = (dict: Record<string, unknown>, key: string): string | undefined => {
    let cursor: unknown = dict;
    for (const segment of key.split('.')) {
      if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) {
        return undefined;
      }
      cursor = (cursor as Record<string, unknown>)[segment];
    }
    return typeof cursor === 'string' ? cursor : undefined;
  };

  return {
    __esModule: true,
    useTranslation: () => ({
      t: (key: string, params?: Record<string, unknown>) => {
        const dict = mockLanguage.toLowerCase().startsWith('zh') ? zhDict : enDict;
        let template = lookup(dict, key) ?? key;
        if (params) {
          for (const [k, v] of Object.entries(params)) {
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
  };
});

jest.mock('expo-router', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  return {
    __esModule: true,
    useRouter: () => ({
      push: mockRouterPush,
      back: mockRouterBack,
      replace: mockRouterReplace,
      canGoBack: () => true,
    }),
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

jest.mock('@/src/theme/motion', () => {
  const actual = jest.requireActual(
    '@/src/theme/motion',
  ) as typeof import('@/src/theme/motion');
  return {
    __esModule: true,
    ...actual,
    useReducedMotion: () => true,
  };
});

jest.mock('@/src/lib/haptics', () => ({
  __esModule: true,
  triggerHapticSelection: jest.fn(),
  triggerHapticSuccess: jest.fn(),
  triggerHapticWarning: jest.fn(),
}));

jest.mock('@/src/lib/strengthScore', () => ({
  __esModule: true,
  getAthleteSex: jest.fn(() => 'male'),
}));

jest.mock('@/src/lib/achievements', () => {
  const actual = jest.requireActual(
    '@/src/lib/achievements',
  ) as typeof import('@/src/lib/achievements');
  return {
    __esModule: true,
    ...actual,
    loadAchievementLocalState: () => ({
      initialized: mockLocalState.initialized,
      seenUnlockedIds: [...mockLocalState.seenUnlockedIds],
      pinnedIds: [...mockLocalState.pinnedIds],
    }),
    markAchievementsSeen: (ids: string[]) => {
      mockLocalState = {
        ...mockLocalState,
        initialized: true,
        seenUnlockedIds: Array.from(
          new Set([...mockLocalState.seenUnlockedIds, ...ids]),
        ),
      };
      return { ...mockLocalState };
    },
    prunePinnedAchievements: (unlockedIds: ReadonlySet<string>) => {
      mockLocalState = {
        ...mockLocalState,
        pinnedIds: mockLocalState.pinnedIds.filter((id) => !unlockedIds.has(id)),
      };
      return { ...mockLocalState };
    },
    togglePinnedAchievement: (id: string) => {
      const exists = mockLocalState.pinnedIds.includes(id);
      mockLocalState = {
        ...mockLocalState,
        pinnedIds: exists
          ? mockLocalState.pinnedIds.filter((entry) => entry !== id)
          : [id, ...mockLocalState.pinnedIds].slice(0, 3),
      };
      return { ...mockLocalState };
    },
  };
});

jest.mock('@/src/repositories', () => ({
  __esModule: true,
  getEvaluatedAchievements: (...args: unknown[]) =>
    mockGetEvaluatedAchievements(...(args as [])),
}));

jest.mock('@/src/components/achievements', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    getMedalDesignSpec: (id: string) => ({ id }),
    AchievementMedalArt: ({ spec }: { spec: { id: string } }) =>
      ReactLib.createElement(View, { testID: `medal-art-${spec.id}` }),
    MedalShowcaseModal: ({
      visible,
      achievement,
    }: {
      visible: boolean;
      achievement: EvaluatedAchievement | null;
    }) =>
      visible && achievement
        ? ReactLib.createElement(View, {
            testID: `medal-showcase-${achievement.definition.id}`,
          })
        : null,
  };
});

import { AchievementsScreen } from './AchievementsScreen';

/* -------------------------------------------------------------------------- */
/* Fixture builders                                                           */
/* -------------------------------------------------------------------------- */

function makeEvaluated(
  id: string,
  overrides: Partial<Omit<EvaluatedAchievement, 'definition'>> = {},
): EvaluatedAchievement {
  const definition = ACHIEVEMENT_BY_ID.get(id);
  if (!definition) {
    throw new Error(`Unknown achievement id in fixture: ${id}`);
  }
  return {
    definition,
    unlocked: false,
    currentValue: 0,
    targetValue: definition.target,
    progress: 0,
    achievedDate: null,
    ...overrides,
  };
}

function buildActiveEvaluation(): AchievementEvaluationResult {
  const bench60 = makeEvaluated('bench_60', {
    unlocked: true,
    currentValue: 90,
    progress: 1,
    achievedDate: '2026-01-12',
  });
  const bench100 = makeEvaluated('bench_100', {
    unlocked: false,
    currentValue: 90,
    progress: 0.9,
  });
  const squat140 = makeEvaluated('squat_140', {
    unlocked: false,
    currentValue: 130,
    progress: 130 / 140,
  });
  const deadlift180 = makeEvaluated('deadlift_180', {
    unlocked: false,
    currentValue: 165,
    progress: 165 / 180,
  });
  const sessions10 = makeEvaluated('sessions_10', {
    unlocked: true,
    currentValue: 42,
    progress: 1,
    achievedDate: '2026-02-01',
  });
  const streak4 = makeEvaluated('streak_weeks_4', {
    unlocked: true,
    currentValue: 6,
    progress: 1,
    achievedDate: '2026-02-20',
  });

  const achievements = [
    bench60,
    bench100,
    squat140,
    deadlift180,
    sessions10,
    streak4,
  ];

  return {
    achievements,
    summary: {
      totalCount: 29,
      unlockedCount: 8,
      completionRatio: 8 / 29,
      byCategory: {
        strength: { unlocked: 5, total: 19 },
        discipline: { unlocked: 3, total: 10 },
      },
      currentWeeklyStreak: 6,
      bestWeeklyStreak: 12,
      totalTonnageKg: 185400,
      totalCompletedSessions: 42,
      peakSbdTotalKg: 430,
      peakDots: 312,
      nextMilestones: [squat140, deadlift180, bench100],
      recentUnlocked: [streak4, sessions10, bench60],
    },
  };
}

function buildEmptyEvaluation(): AchievementEvaluationResult {
  const bench60 = makeEvaluated('bench_60');
  const squat100 = makeEvaluated('squat_100');
  const sessions1 = makeEvaluated('sessions_1');
  const streak4 = makeEvaluated('streak_weeks_4');

  return {
    achievements: [bench60, squat100, sessions1, streak4],
    summary: {
      totalCount: 29,
      unlockedCount: 0,
      completionRatio: 0,
      byCategory: {
        strength: { unlocked: 0, total: 19 },
        discipline: { unlocked: 0, total: 10 },
      },
      currentWeeklyStreak: 0,
      bestWeeklyStreak: 0,
      totalTonnageKg: 0,
      totalCompletedSessions: 0,
      peakSbdTotalKg: 0,
      peakDots: 0,
      nextMilestones: [bench60, squat100, sessions1],
      recentUnlocked: [],
    },
  };
}

function buildAllUnlockedEvaluation(): AchievementEvaluationResult {
  const bench60 = makeEvaluated('bench_60', {
    unlocked: true,
    currentValue: 100,
    progress: 1,
    achievedDate: '2026-01-12',
  });
  const streak4 = makeEvaluated('streak_weeks_4', {
    unlocked: true,
    currentValue: 8,
    progress: 1,
    achievedDate: '2026-02-20',
  });

  return {
    achievements: [bench60, streak4],
    summary: {
      totalCount: 2,
      unlockedCount: 2,
      completionRatio: 1,
      byCategory: {
        strength: { unlocked: 1, total: 1 },
        discipline: { unlocked: 1, total: 1 },
      },
      currentWeeklyStreak: 8,
      bestWeeklyStreak: 8,
      totalTonnageKg: 520000,
      totalCompletedSessions: 120,
      peakSbdTotalKg: 620,
      peakDots: 482,
      nextMilestones: [],
      recentUnlocked: [streak4, bench60],
    },
  };
}

function collectAllRenderedText(
  nodes: Array<{ props?: { children?: unknown } }>,
): string {
  const parts: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
    }
  };
  for (const node of nodes) {
    walk(node.props?.children);
  }
  return parts.join(' ');
}

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

describe('AchievementsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLanguage = 'en';
    mockColorScheme = 'light';
    mockDb = { __mock: 'db' } as unknown as PowerLogDatabase;
    mockResponsive = {
      width: 390,
      height: 844,
      isDesktop: false,
      isTablet: false,
      isCompact: true,
    };
    mockLocalState = {
      initialized: true,
      seenUnlockedIds: ['bench_60', 'sessions_10', 'streak_weeks_4'],
      pinnedIds: ['bench_100'],
    };
    mockGetEvaluatedAchievements.mockResolvedValue(buildActiveEvaluation());
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it('elevates Weekly Consistency Streak and Pinned Next Targets inside the primary hero', async () => {
    const screen = render(<AchievementsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('achievements-hero')).toBeTruthy();
    });

    const hero = screen.getByTestId('achievements-hero');
    const streakBlock = within(hero).getByTestId('achievements-hero-streak');
    const targetsBlock = within(hero).getByTestId('achievements-hero-targets');

    // Weekly Consistency Streak is front and center
    expect(within(streakBlock).getByText('Weekly Rhythm')).toBeTruthy();
    expect(within(streakBlock).getByText('6')).toBeTruthy();
    expect(within(streakBlock).getByText('wk')).toBeTruthy();
    expect(within(streakBlock).getByText('Best 12 wk')).toBeTruthy();
    expect(within(streakBlock).getByText('Active')).toBeTruthy();

    // Pinned Next Target + closest milestones are elevated into the primary hero
    expect(within(targetsBlock).getByText('Next Targets')).toBeTruthy();
    const pinnedRow = within(targetsBlock).getByTestId('hero-target-bench_100');
    expect(within(pinnedRow).getByText('100 kg Bench Club')).toBeTruthy();
    expect(within(pinnedRow).getByText('Pinned')).toBeTruthy();
    expect(within(pinnedRow).getByText('90 kg / 100 kg')).toBeTruthy();
    expect(within(pinnedRow).getByText('10 kg to go')).toBeTruthy();

    const squatRow = within(targetsBlock).getByTestId('hero-target-squat_140');
    expect(within(squatRow).getByText('140 kg Squat')).toBeTruthy();
    expect(within(squatRow).getByText('130 kg / 140 kg')).toBeTruthy();
    expect(within(squatRow).getByText('10 kg to go')).toBeTruthy();

    // Demoted vanity metrics are NOT inside the primary hero
    expect(within(hero).queryByText('28%')).toBeNull();
    expect(within(hero).queryByText('185.4 t')).toBeNull();
    expect(within(hero).queryByText('42')).toBeNull();
    expect(within(hero).queryByText('8 / 29 Unlocked')).toBeNull();
  });

  it('demotes lifetime vanity stats into a collapsible secondary strip that expands cleanly on press', async () => {
    const screen = render(<AchievementsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('achievements-lifetime-toggle')).toBeTruthy();
    });

    const toggle = screen.getByTestId('achievements-lifetime-toggle');
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });

    const toggleStyle = StyleSheet.flatten(toggle.props.style);
    expect(toggleStyle.minHeight).toBeGreaterThanOrEqual(44);

    // Collapsed by default: vanity stats are hidden
    expect(screen.queryByTestId('achievements-lifetime-stats')).toBeNull();
    expect(screen.queryByText('28%')).toBeNull();
    expect(screen.queryByText('185.4 t')).toBeNull();
    expect(screen.queryByText('8 / 29 Unlocked')).toBeNull();

    // Expand on press
    fireEvent.press(toggle);

    expect(toggle.props.accessibilityState).toEqual({ expanded: true });
    const statsStrip = screen.getByTestId('achievements-lifetime-stats');
    expect(within(statsStrip).getByText('Completion')).toBeTruthy();
    expect(within(statsStrip).getByText('28%')).toBeTruthy();
    expect(within(statsStrip).getByText('8 / 29 Unlocked')).toBeTruthy();
    expect(within(statsStrip).getByText('Sessions')).toBeTruthy();
    expect(within(statsStrip).getByText('42')).toBeTruthy();
    expect(within(statsStrip).getByText('Working Tonnage')).toBeTruthy();
    expect(within(statsStrip).getByText('185.4 t')).toBeTruthy();
    expect(within(statsStrip).getByText('Peak SBD')).toBeTruthy();
    expect(within(statsStrip).getByText('430 kg')).toBeTruthy();
    expect(within(statsStrip).getByText('DOTS 312')).toBeTruthy();

    // Collapse cleanly on second press
    fireEvent.press(toggle);
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    await waitFor(() => {
      expect(screen.queryByTestId('achievements-lifetime-stats')).toBeNull();
    });
  });

  it('renders cleanly in English locale with zero raw Chinese characters in active state', async () => {
    mockLanguage = 'en';
    const screen = render(<AchievementsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('achievements-lifetime-toggle')).toBeTruthy();
    });

    // Expand secondary strip so every active string is mounted and audited
    fireEvent.press(screen.getByTestId('achievements-lifetime-toggle'));
    expect(screen.getByTestId('achievements-lifetime-stats')).toBeTruthy();

    const activeText = collectAllRenderedText(
      screen.UNSAFE_getAllByType(Text),
    );
    expect(activeText).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('renders cleanly in English locale with zero raw Chinese characters in empty state', async () => {
    mockLanguage = 'en';
    mockLocalState = { initialized: true, seenUnlockedIds: [], pinnedIds: [] };
    mockGetEvaluatedAchievements.mockResolvedValue(buildEmptyEvaluation());

    const screen = render(<AchievementsScreen />);
    await waitFor(() => {
      expect(screen.getByTestId('achievements-hero-empty-targets')).toBeTruthy();
    });

    fireEvent.press(screen.getByTestId('achievements-lifetime-toggle'));
    expect(screen.getByTestId('achievements-lifetime-stats')).toBeTruthy();

    const emptyText = collectAllRenderedText(
      screen.UNSAFE_getAllByType(Text),
    );
    expect(emptyText).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('renders paused-streak guidance cleanly in English with zero raw Chinese characters', async () => {
    mockLanguage = 'en';
    const pausedEval = buildActiveEvaluation();
    pausedEval.summary.currentWeeklyStreak = 0;
    pausedEval.summary.bestWeeklyStreak = 5;
    mockGetEvaluatedAchievements.mockResolvedValue(pausedEval);

    const screen = render(<AchievementsScreen />);
    await waitFor(() => {
      expect(screen.getByTestId('achievements-hero-streak')).toBeTruthy();
    });

    const streakBlock = screen.getByTestId('achievements-hero-streak');
    expect(within(streakBlock).getByText('0')).toBeTruthy();
    expect(within(streakBlock).getByText('Paused')).toBeTruthy();
    expect(within(streakBlock).getByText('Best 5 wk')).toBeTruthy();
    expect(
      within(streakBlock).getByText('Log 2 sessions this week to restart'),
    ).toBeTruthy();

    const allText = collectAllRenderedText(screen.UNSAFE_getAllByType(Text));
    expect(allText).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('localizes hero streak and collapsible lifetime strip cleanly in zh-CN mode', async () => {
    mockLanguage = 'zh-CN';
    const screen = render(<AchievementsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('achievements-hero')).toBeTruthy();
    });

    expect(screen.getByText('当前周节律')).toBeTruthy();
    expect(screen.getByText('节律保持中')).toBeTruthy();
    expect(screen.getByText('生涯累计统计')).toBeTruthy();
    expect(screen.getByText('展开')).toBeTruthy();

    fireEvent.press(screen.getByTestId('achievements-lifetime-toggle'));
    expect(screen.getByText('收起')).toBeTruthy();
    expect(screen.getByTestId('achievements-lifetime-stats')).toBeTruthy();
  });

  it('renders crisp empty states when no streak or active targets exist yet and routes Start Workout CTA', async () => {
    mockLocalState = { initialized: true, seenUnlockedIds: [], pinnedIds: [] };
    mockGetEvaluatedAchievements.mockResolvedValue(buildEmptyEvaluation());

    const screen = render(<AchievementsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('achievements-hero-empty-targets')).toBeTruthy();
    });

    const streakBlock = screen.getByTestId('achievements-hero-streak');
    expect(within(streakBlock).getByText('0')).toBeTruthy();
    expect(within(streakBlock).getByText('Not started')).toBeTruthy();
    expect(
      within(streakBlock).getByText('Complete 2+ sessions/wk to start a streak'),
    ).toBeTruthy();

    const emptyTargets = screen.getByTestId('achievements-hero-empty-targets');
    expect(within(emptyTargets).getByText('No Milestones Logged Yet')).toBeTruthy();
    expect(within(emptyTargets).getByText('Pin up to 3 locked targets')).toBeTruthy();

    fireEvent.press(within(emptyTargets).getByText('Start Workout'));
    expect(mockRouterPush).toHaveBeenCalledWith('/(tabs)/workout');
  });

  it('renders the all-unlocked state inside the hero when every milestone is earned', async () => {
    mockLocalState = {
      initialized: true,
      seenUnlockedIds: ['bench_60', 'streak_weeks_4'],
      pinnedIds: [],
    };
    mockGetEvaluatedAchievements.mockResolvedValue(buildAllUnlockedEvaluation());

    const screen = render(<AchievementsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('achievements-hero-all-unlocked')).toBeTruthy();
    });

    expect(
      screen.getByText('All Phase 1 Milestones Unlocked'),
    ).toBeTruthy();
  });

  it('supports pinning, canonical segmented filters, >= 44px touch targets, and dark-mode tablet styling', async () => {
    mockColorScheme = 'dark';
    mockResponsive = {
      width: 834,
      height: 1194,
      isDesktop: false,
      isTablet: true,
      isCompact: false,
    };

    const screen = render(<AchievementsScreen />);

    await waitFor(() => {
      expect(screen.getByTestId('achievements-hero')).toBeTruthy();
    });

    // Dark-mode hero uses surface elevation + 1px border without heavy native black shadow or purple accent
    const heroStyle = StyleSheet.flatten(
      screen.getByTestId('achievements-hero').props.style,
    );
    expect(heroStyle.backgroundColor).toBe(darkColors.surfaceRaised);
    expect(heroStyle.borderWidth).toBe(1);
    expect(heroStyle.shadowOpacity).toBeUndefined();
    expect(heroStyle.borderColor).not.toBe(darkColors.accent);

    // Pin button enforces >= 44px touch target
    const catalogPinBtn = screen.getByTestId('milestone-pin-deadlift_180');
    const pinStyle = StyleSheet.flatten(catalogPinBtn.props.style);
    expect(pinStyle.width).toBeGreaterThanOrEqual(44);
    expect(pinStyle.height).toBeGreaterThanOrEqual(44);

    // Pinning promotes deadlift_180 into pinned hero targets
    fireEvent.press(catalogPinBtn);
    const deadliftHeroRow = screen.getByTestId('hero-target-deadlift_180');
    expect(within(deadliftHeroRow).getByText('Pinned')).toBeTruthy();

    // Canonical SegmentedSlider filters work for both category and status
    fireEvent.press(screen.getByTestId('achievements-status-tabs-option-unlocked'));
    expect(screen.getByTestId('milestone-item-bench_60')).toBeTruthy();
    expect(screen.queryByTestId('milestone-item-bench_100')).toBeNull();

    fireEvent.press(screen.getByTestId('achievements-category-tabs-option-discipline'));
    expect(screen.getByTestId('milestone-item-sessions_10')).toBeTruthy();
    expect(screen.queryByTestId('milestone-item-bench_60')).toBeNull();
  });
});
