import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import {
  GeminiBackdrop,
  ProgressRing,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  SegmentedSlider,
} from '@/src/components/ui';
import { NavIcon } from '@/src/components/ui/NavIcons';
import type { PowerLogDatabase } from '@/src/db/types';
import type { NutritionEntry, Profile, SetFormAnalysisRecord } from '@/src/domain/types';
import { BodyNutritionTab } from '@/src/features/analytics/components/BodyNutritionTab';
import { RecoveryVolumeTab } from '@/src/features/analytics/components/RecoveryVolumeTab';
import {
  StrengthBoardCard,
  StrengthPrTab,
  type MainLiftConfig,
  type RpeDistributionData,
} from '@/src/features/analytics/components/StrengthPrTab';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import type { AchievementEvaluationResult } from '@/src/lib/achievements';
import { computeAdaptiveTdee } from '@/src/lib/adaptiveTdee';
import { formatLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { getAthleteSex, setAthleteSex, type AthleteSex } from '@/src/lib/strengthScore';
import {
  getBodyweightTrend,
  getCurrentCycle,
  getCurrentE1rmForLift,
  getE1RMHistory,
  getEvaluatedAchievements,
  getMaxes,
  getMuscleGroupVolume,
  getProfile,
  getRecentNutrition,
  getRPEDistribution,
  getWeeklyCompletionRate,
  getWeeklyVolume,
  getWorkoutsByDateRange,
} from '@/src/repositories';
import {
  exportAnalyticsCsv,
  getMuscleRecoveryReport,
  getPersonalRecords,
  getWeeklyMuscleGroupHardSets,
  type ExercisePersonalRecord,
  type MuscleRecoveryEntry,
  type WeeklyMuscleGroupHardSets,
} from '@/src/repositories/analyticsRepository';
import {
  getMatchedFormAnalysesForAnalytics,
  getRecentSetFormAnalyses,
} from '@/src/repositories/formAnalysisRepository';
import { parseWeeklyVolumeBounds } from '@/src/services/athleteCoachContextService';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

export type DateRangeKey = '30d' | '90d' | '1y' | 'all';
export type AnalyticsTabKey = 'strength' | 'recovery' | 'body';

interface AnalyticsSnapshot {
  e1rmData: Record<string, Array<{ date: string; e1rm: number }>>;
  currentE1rm: Record<string, number | null>;
  savedMaxes: Partial<Record<'squat' | 'bench' | 'deadlift', number>>;
  weeklyVolume: Array<{ weekStart: string; totalVolume: number }>;
  rpe: RpeDistributionData;
  completionRate: Array<{ weekStart: string; rate: number }>;
  bodyweight: Array<{ date: string; bodyweight: number }>;
  muscleVolume: Array<{ muscleGroup: string; volume: number }>;
  muscleRecovery: MuscleRecoveryEntry[];
  weeklyHardSets: WeeklyMuscleGroupHardSets[];
  volumeBounds: { min: number; max: number };
  weeklySessionProgress: { completed: number; total: number };
  recentNutrition: NutritionEntry[];
  recentTrainingDates: ReadonlySet<string>;
  profile: Profile | null;
  personalRecords: ExercisePersonalRecord[];
  recentVbtRecords: SetFormAnalysisRecord[];
  matchedFormAnalyses: SetFormAnalysisRecord[];
  achievementsResult: AchievementEvaluationResult | null;
}

const EMPTY_SNAPSHOT: AnalyticsSnapshot = {
  e1rmData: {}, currentE1rm: {}, savedMaxes: {}, weeklyVolume: [],
  rpe: { recovery: 0, low: 0, medium: 0, high: 0 }, completionRate: [],
  bodyweight: [], muscleVolume: [], muscleRecovery: [], weeklyHardSets: [],
  volumeBounds: { min: 8, max: 16 }, weeklySessionProgress: { completed: 0, total: 0 },
  recentNutrition: [], recentTrainingDates: new Set(), profile: null,
  personalRecords: [], recentVbtRecords: [], matchedFormAnalyses: [], achievementsResult: null,
};

const DATE_RANGE_CONFIG: Record<
  DateRangeKey,
  { days: number; weeks: number; e1rmLimit: number; csvDays: number; labelEn: string; labelZh: string }
> = {
  '30d': { days: 30, weeks: 5, e1rmLimit: 12, csvDays: 30, labelEn: '30D', labelZh: '30天' },
  '90d': { days: 90, weeks: 13, e1rmLimit: 24, csvDays: 90, labelEn: '90D', labelZh: '90天' },
  '1y': { days: 365, weeks: 52, e1rmLimit: 60, csvDays: 365, labelEn: '1Y', labelZh: '1年' },
  all: { days: 3650, weeks: 260, e1rmLimit: 200, csvDays: 0, labelEn: 'ALL', labelZh: '全部' },
};

const BIG_THREE_FAMILIES = ['squat', 'bench', 'deadlift'] as const;

function getCurrentWeekBounds(): { weekStart: string; weekEnd: string } {
  const now = new Date();
  const mondayDelta = now.getDay() === 0 ? -6 : 1 - now.getDay();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + mondayDelta);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return { weekStart: formatLocalDate(monday), weekEnd: formatLocalDate(sunday) };
}

function resolveSavedMaxes(
  maxes: unknown[] | null | undefined,
): Partial<Record<'squat' | 'bench' | 'deadlift', number>> {
  const resolved: Partial<Record<'squat' | 'bench' | 'deadlift', number>> = {};
  for (const row of maxes ?? []) {
    const record = row as Record<string, unknown>;
    const rawLift = record.liftType ?? record.lift_type ?? record.liftFamily ?? record.lift_family ?? '';
    const liftKey = String(rawLift).trim().toLowerCase();
    if (liftKey !== 'squat' && liftKey !== 'bench' && liftKey !== 'deadlift') continue;
    const oneRm = Number(record.oneRm ?? record.one_rm ?? record.oneRmKg ?? 0);
    if (Number.isFinite(oneRm) && oneRm > 0 && resolved[liftKey] == null) {
      resolved[liftKey] = oneRm;
    }
  }
  return resolved;
}

async function fetchAnalyticsSnapshot(
  db: PowerLogDatabase,
  dateRange: DateRangeKey,
  athleteSex: AthleteSex,
): Promise<AnalyticsSnapshot> {
  const rangeCfg = DATE_RANGE_CONFIG[dateRange];
  const { weekStart, weekEnd } = getCurrentWeekBounds();
  const todayLocalStr = formatLocalDate(new Date());
  const thirtyDaysAgoDate = new Date();
  thirtyDaysAgoDate.setDate(thirtyDaysAgoDate.getDate() - 30);
  const thirtyDaysAgoStr = formatLocalDate(thirtyDaysAgoDate);
  const volumeBounds = parseWeeklyVolumeBounds();

  const [
    weeklyVolume, sqE1rm, bnE1rm, dlE1rm, rpe, completionRate, bodyweight, muscleVolume,
    muscleRecovery, weeklyHardSets, sqCur, bnCur, dlCur, maxes, weekSessions, recent30dSessions,
    activeCycle, recentNutrition, profile, personalRecords, recentVbtRecords, matchedFormAnalyses,
    achievementsResult,
  ] = await Promise.all([
    getWeeklyVolume(db, rangeCfg.weeks),
    getE1RMHistory(db, 'squat', rangeCfg.e1rmLimit),
    getE1RMHistory(db, 'bench', rangeCfg.e1rmLimit),
    getE1RMHistory(db, 'deadlift', rangeCfg.e1rmLimit),
    getRPEDistribution(db, rangeCfg.days),
    getWeeklyCompletionRate(db, rangeCfg.weeks),
    getBodyweightTrend(db, rangeCfg.days),
    getMuscleGroupVolume(db, rangeCfg.days),
    getMuscleRecoveryReport(db, 7),
    getWeeklyMuscleGroupHardSets(db, 1, volumeBounds),
    getCurrentE1rmForLift(db, 'squat'),
    getCurrentE1rmForLift(db, 'bench'),
    getCurrentE1rmForLift(db, 'deadlift'),
    getMaxes(db),
    getWorkoutsByDateRange(db, weekStart, weekEnd),
    getWorkoutsByDateRange(db, thirtyDaysAgoStr, todayLocalStr).catch(() => []),
    getCurrentCycle(db),
    getRecentNutrition(db, 30),
    getProfile(db),
    getPersonalRecords(db, 10),
    getRecentSetFormAnalyses(db, 50).catch(() => [] as SetFormAnalysisRecord[]),
    getMatchedFormAnalysesForAnalytics(db, 50).catch(() => [] as SetFormAnalysisRecord[]),
    getEvaluatedAchievements(db, { athleteSex }).catch(() => null as AchievementEvaluationResult | null),
  ]);

  const completedThisWeek = weekSessions.filter(
    (s) => Boolean(s.endedAt) || (s.durationSeconds ?? 0) > 0 || (s.completionRate ?? 0) > 0,
  ).length;
  const targetThisWeek = activeCycle?.trainingDaysPerWeek
    ? Math.max(activeCycle.trainingDaysPerWeek, completedThisWeek)
    : weekSessions.length;

  return {
    weeklyVolume, rpe, completionRate, bodyweight, muscleVolume, muscleRecovery, weeklyHardSets,
    volumeBounds, recentNutrition, profile, personalRecords, recentVbtRecords, matchedFormAnalyses,
    achievementsResult,
    e1rmData: { squat: sqE1rm, bench: bnE1rm, deadlift: dlE1rm },
    currentE1rm: { squat: sqCur, bench: bnCur, deadlift: dlCur },
    savedMaxes: resolveSavedMaxes(maxes),
    weeklySessionProgress: { completed: completedThisWeek, total: targetThisWeek },
    recentTrainingDates: new Set(
      recent30dSessions
        .filter((s) => Boolean(s.endedAt) || (s.durationSeconds ?? 0) > 0)
        .map((s) => s.date),
    ),
  };
}

export function AnalyticsScreen() {
  const db = useDatabase();
  const { width: viewportWidth, isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const isNarrowPhone = viewportWidth < 430;
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const isChinese = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase().startsWith('zh');

  const [scrollY, setScrollY] = useState(0);
  const [dateRange, setDateRange] = useState<DateRangeKey>('90d');
  const [activeTab, setActiveTab] = useState<AnalyticsTabKey>('strength');
  const [athleteSex, setAthleteSexState] = useState<AthleteSex>(() => getAthleteSex());
  const [snapshot, setSnapshot] = useState<AnalyticsSnapshot>(EMPTY_SNAPSHOT);
  const [isExporting, setIsExporting] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);

  const mainLifts = useMemo<ReadonlyArray<MainLiftConfig>>(
    () =>
      BIG_THREE_FAMILIES.map((liftFamily) => ({
        liftFamily,
        color:
          liftFamily === 'squat'
            ? theme.primary
            : liftFamily === 'bench'
              ? theme.success
              : theme.warning,
      })),
    [theme],
  );

  const loadAnalytics = useCallback(
    async (silent = false) => {
      if (!db) return;
      const seq = ++loadSeqRef.current;
      if (!silent) setIsLoading(true);
      setLoadError(null);
      try {
        const nextSnapshot = await fetchAnalyticsSnapshot(db, dateRange, athleteSex);
        if (seq !== loadSeqRef.current) return;
        setSnapshot(nextSnapshot);
        hasLoadedOnceRef.current = true;
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setLoadError(
            err instanceof Error ? err.message : isChinese ? '加载分析数据失败' : 'Failed to load analytics',
          );
        }
      } finally {
        if (seq === loadSeqRef.current) setIsLoading(false);
      }
    },
    [db, dateRange, athleteSex, isChinese],
  );

  useFocusEffect(
    useCallback(() => {
      void loadAnalytics(hasLoadedOnceRef.current);
    }, [loadAnalytics]),
  );

  const adaptiveTdee = useMemo(
    () =>
      computeAdaptiveTdee({
        bodyweightEntries: snapshot.bodyweight,
        nutritionEntries: snapshot.recentNutrition,
        profile: snapshot.profile,
        referenceDateStr: formatLocalDate(new Date()),
        windowDays: 14,
      }),
    [snapshot.bodyweight, snapshot.profile, snapshot.recentNutrition],
  );

  const dateRangeOptions = useMemo(
    () =>
      (['30d', '90d', '1y', 'all'] as DateRangeKey[]).map((key) => ({
        value: key,
        label: isChinese ? DATE_RANGE_CONFIG[key].labelZh : DATE_RANGE_CONFIG[key].labelEn,
      })),
    [isChinese],
  );

  const analyticsTabOptions = useMemo(
    () => [
      { value: 'strength' as AnalyticsTabKey, label: isChinese ? '力量与 PR' : 'Strength & PR' },
      { value: 'recovery' as AnalyticsTabKey, label: isChinese ? '恢复与训练量' : 'Recovery & Vol' },
      { value: 'body' as AnalyticsTabKey, label: isChinese ? '体重与营养' : 'Body & Nutrition' },
    ],
    [isChinese],
  );

  const handleSelectDateRange = useCallback((next: DateRangeKey) => {
    triggerHapticSelection();
    setDateRange(next);
  }, []);

  const handleSelectAnalyticsTab = useCallback((next: AnalyticsTabKey) => {
    triggerHapticSelection();
    setActiveTab(next);
  }, []);

  const handleOpenFormCheck = useCallback(() => {
    router.push('/(tabs)/form-check' as Href);
  }, [router]);

  const handleToggleAthleteSex = useCallback(() => {
    triggerHapticSelection();
    const next: AthleteSex = athleteSex === 'male' ? 'female' : 'male';
    setAthleteSex(next);
    setAthleteSexState(next);
  }, [athleteSex]);

  const handleExportCsv = useCallback(async () => {
    if (!db || isExporting) return;
    triggerHapticSelection();
    setIsExporting(true);
    try {
      const csv = await exportAnalyticsCsv(db, DATE_RANGE_CONFIG[dateRange].csvDays);
      const filename = `ironbase-analytics-${formatLocalDate(new Date())}.csv`;

      if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof URL !== 'undefined') {
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        URL.revokeObjectURL(url);
      } else {
        const rowCount = Math.max(0, csv.split('\n').length - 1);
        Alert.alert(
          isChinese ? 'CSV 数据已就绪' : 'CSV Export Ready',
          isChinese
            ? `已导出 ${rowCount} 条已完成正式组（${filename}）。在 Web 端可直接下载 CSV 文件。`
            : `Prepared ${rowCount} completed working sets (${filename}). Open on Web to download the CSV file directly.`,
        );
      }
    } catch (err) {
      Alert.alert(
        isChinese ? '导出失败' : 'Export Failed',
        err instanceof Error ? err.message : isChinese ? '无法生成 CSV 文件' : 'Unable to generate CSV file',
      );
    } finally {
      setIsExporting(false);
    }
  }, [db, dateRange, isChinese, isExporting]);

  const webCardShadow: ViewStyle | undefined = useMemo(
    () =>
      isWeb
        ? ({
            boxShadow: isDark
              ? 'inset 0 1px 0 rgba(255, 255, 255, 0.06)'
              : '0 4px 16px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.025)',
          } as unknown as ViewStyle)
        : undefined,
    [isDark, isWeb],
  );

  if (!db || isLoading) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <View style={styles.loading}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('common.loadingAnalytics')}</Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  const activeRangeLabel = isChinese
    ? DATE_RANGE_CONFIG[dateRange].labelZh
    : DATE_RANGE_CONFIG[dateRange].labelEn;
  const currentWeekStart = getCurrentWeekBounds().weekStart;
  const latestVolume =
    snapshot.weeklyVolume.find((w) => w.weekStart === currentWeekStart)?.totalVolume ?? 0;
  const latestCompletion =
    snapshot.completionRate.find((w) => w.weekStart === currentWeekStart)?.rate ?? 0;
  const latestCompletionPct = Math.min(
    100,
    Math.round(latestCompletion > 1 ? latestCompletion : latestCompletion * 100),
  );
  const latestBodyweight = snapshot.bodyweight.at(-1)?.bodyweight ?? null;

  const achievementsSummary = snapshot.achievementsResult?.summary;
  const achievementsCountLabel = `${achievementsSummary?.unlockedCount ?? 0}/${achievementsSummary?.totalCount ?? 0}`;
  const exportLabel = isExporting
    ? isChinese ? '导出中…' : 'Exporting…'
    : isChinese ? '导出 CSV' : 'Export CSV';
  const weeklySessionsText =
    snapshot.weeklySessionProgress.total > 0
      ? isChinese
        ? `${snapshot.weeklySessionProgress.completed} / ${snapshot.weeklySessionProgress.total} 练`
        : `${snapshot.weeklySessionProgress.completed} / ${snapshot.weeklySessionProgress.total}`
      : '—';

  const bentoSummarySection = (
    <View style={[styles.bentoRow, isWideLayout && styles.bentoRowDesktop]}>
      <View style={[styles.surfaceCard, styles.bentoLeftCard, webCardShadow]}>
        <View style={styles.bentoRingRow}>
          <ProgressRing
            progress={latestCompletionPct / 100}
            size={48}
            strokeWidth={4.5}
            color={theme.success}
            trackColor={theme.surfaceMuted}
          >
            <Text style={styles.ringPercentText}>{`${latestCompletionPct}%`}</Text>
          </ProgressRing>
          <View style={styles.bentoLeftText}>
            <Text style={styles.bentoLabel} numberOfLines={1}>
              {isChinese ? '本周训练量' : 'Weekly Volume'}
            </Text>
            <Text style={styles.bentoHeroValue} numberOfLines={1}>
              {`${Math.round(latestVolume).toLocaleString()} kg`}
            </Text>
            <Text style={styles.bentoSubReadout} numberOfLines={1}>
              {isChinese ? `完成率 ${latestCompletionPct}%` : `${latestCompletionPct}% ${t('common.complete')}`}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.bentoRightStack}>
        <View style={[styles.surfaceCard, styles.bentoSmallTile, webCardShadow]}>
          <Text style={styles.bentoLabel} numberOfLines={1}>{t('analytics.bodyweight')}</Text>
          <Text style={styles.bentoTileValue} numberOfLines={1}>
            {latestBodyweight != null ? `${latestBodyweight} kg` : '—'}
          </Text>
        </View>

        <View style={[styles.surfaceCard, styles.bentoSmallTile, webCardShadow]}>
          <Text style={styles.bentoLabel} numberOfLines={1}>
            {isChinese ? '本周训练' : 'Weekly Sessions'}
          </Text>
          <Text style={styles.bentoTileValue} numberOfLines={1}>{weeklySessionsText}</Text>
        </View>
      </View>
    </View>
  );

  const strengthBoardSection = (
    <StrengthBoardCard
      mainLifts={mainLifts}
      currentE1rm={snapshot.currentE1rm}
      savedMaxes={snapshot.savedMaxes}
      latestBodyweightKg={latestBodyweight}
      athleteSex={athleteSex}
      onToggleAthleteSex={handleToggleAthleteSex}
      isWideLayout={isWideLayout}
      isChinese={isChinese}
    />
  );

  const headerActionStyle = (pressed: boolean, extra?: ViewStyle) => [
    styles.headerActionBtn,
    extra,
    isNarrowPhone && styles.compactActionBtn,
    webCardShadow,
    pressed && styles.pressed,
  ];

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            contentContainerStyle={[
              styles.content,
              isWideLayout && styles.wideContainer,
              {
                paddingHorizontal: isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg,
                paddingBottom:
                  (isDesktop ? spacing.xxl : spacing.dockBottomInset + spacing.xl) + insets.bottom,
              },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {loadError ? (
              <View style={[styles.errorCard, webCardShadow]} testID="analytics-error-card">
                <View style={styles.errorCopy}>
                  <Text style={styles.errorTitle}>
                    {isChinese ? '加载分析数据失败' : 'Failed to load analytics'}
                  </Text>
                  <Text style={styles.errorMessage} numberOfLines={2}>{loadError}</Text>
                </View>
                <Pressable
                  onPress={() => {
                    triggerHapticSelection();
                    void loadAnalytics(false);
                  }}
                  accessibilityRole="button"
                  testID="analytics-retry-button"
                  style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                >
                  <Text style={styles.retryButtonText}>{isChinese ? '重试' : 'Retry'}</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={[styles.hero, { paddingTop: insets.top + spacing.sm }]}>
              <View style={styles.heroHeaderRow}>
                <Text style={styles.pageTitle} numberOfLines={1}>{t('nav.analytics')}</Text>
                <View style={styles.heroActions}>
                  <Pressable
                    onPress={() => void handleExportCsv()}
                    disabled={isExporting}
                    accessibilityRole="button"
                    accessibilityLabel={isChinese ? '导出 CSV' : 'Export CSV'}
                    testID="analytics-export-csv"
                    style={({ pressed }) => [
                      ...headerActionStyle(pressed),
                      isExporting && styles.disabledBtn,
                    ]}
                  >
                    <Text style={styles.actionBtnText} numberOfLines={1}>{exportLabel}</Text>
                  </Pressable>

                  {snapshot.achievementsResult ? (
                    <Pressable
                      onPress={() => {
                        triggerHapticSelection();
                        router.push('/achievements' as Href);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('achievements.analyticsHeaderPill')} ${achievementsCountLabel}`}
                      testID="analytics-milestones-entry"
                      style={({ pressed }) => headerActionStyle(pressed, styles.milestonesBtn)}
                    >
                      <NavIcon name="achievements" size={16} strokeWidth={1.75} color={theme.primary} />
                      <Text style={styles.primaryBtnText} numberOfLines={1}>
                        {isNarrowPhone
                          ? `${achievementsCountLabel} ›`
                          : `${t('achievements.analyticsHeaderPill')} ${achievementsCountLabel} ›`}
                      </Text>
                    </Pressable>
                  ) : null}

                  <Pressable
                    onPress={() => {
                      triggerHapticSelection();
                      router.push('/review' as Href);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={isChinese ? 'AI 周报' : 'AI Review'}
                    style={({ pressed }) => headerActionStyle(pressed)}
                  >
                    <Text style={styles.primaryBtnText} numberOfLines={1}>
                      {isChinese ? 'AI 周报 ›' : 'AI Review ›'}
                    </Text>
                  </Pressable>
                </View>
              </View>

              <Text style={styles.subtitle}>{t('analytics.strengthTrendsWorkload')}</Text>

              <View style={styles.dateRangeRow}>
                <SegmentedSlider
                  options={dateRangeOptions}
                  value={dateRange}
                  onChange={handleSelectDateRange}
                  testID="analytics-date-range"
                />
              </View>
            </View>

            {isWideLayout ? (
              <View style={styles.desktopTopRow}>
                <View style={styles.desktopTopLeftCol}>{bentoSummarySection}</View>
                <View style={styles.desktopTopRightCol}>{strengthBoardSection}</View>
              </View>
            ) : (
              <>
                {bentoSummarySection}
                {strengthBoardSection}
              </>
            )}

            <View style={styles.subTabRow}>
              <SegmentedSlider
                options={analyticsTabOptions}
                value={activeTab}
                onChange={handleSelectAnalyticsTab}
                testID="analytics-sub-tabs"
              />
            </View>

            {activeTab === 'strength' ? (
              <StrengthPrTab
                mainLifts={mainLifts}
                e1rmData={snapshot.e1rmData}
                personalRecords={snapshot.personalRecords}
                recentVbtRecords={snapshot.recentVbtRecords}
                matchedFormAnalyses={snapshot.matchedFormAnalyses}
                rpe={snapshot.rpe}
                activeRangeLabel={activeRangeLabel}
                isWideLayout={isWideLayout}
                isChinese={isChinese}
                onOpenFormCheck={handleOpenFormCheck}
              />
            ) : null}

            {activeTab === 'recovery' ? (
              <RecoveryVolumeTab
                dateRangeKey={dateRange}
                activeRangeLabel={activeRangeLabel}
                muscleRecovery={snapshot.muscleRecovery}
                weeklyHardSets={snapshot.weeklyHardSets}
                volumeBounds={snapshot.volumeBounds}
                weeklyVolume={snapshot.weeklyVolume}
                muscleVolume={snapshot.muscleVolume}
                completionRate={snapshot.completionRate}
                isWideLayout={isWideLayout}
                isChinese={isChinese}
              />
            ) : null}

            {activeTab === 'body' ? (
              <BodyNutritionTab
                bodyweight={snapshot.bodyweight}
                recentNutrition={snapshot.recentNutrition}
                profile={snapshot.profile}
                latestBodyweightKg={latestBodyweight}
                adaptiveTdee={adaptiveTdee}
                recentTrainingDates={snapshot.recentTrainingDates}
                activeRangeLabel={activeRangeLabel}
                isWideLayout={isWideLayout}
                isChinese={isChinese}
              />
            ) : null}
          </ScrollView>
          {!isDesktop ? <ScrollCollapseHeader title={t('nav.analytics')} scrollY={scrollY} /> : null}
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>, isDark: boolean) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: { paddingHorizontal: spacing.lg, paddingBottom: spacing.dockBottomInset + spacing.xl, gap: spacing.md },
    wideContainer: { maxWidth: 1120, width: '100%', alignSelf: 'center' },
    loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
    loadingText: { ...typography.subhead, color: theme.textSecondary },
    errorCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      backgroundColor: theme.dangerSoft,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    errorCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
    errorTitle: { ...typography.footnote, color: theme.danger, fontWeight: '600' },
    errorMessage: { ...typography.caption, fontWeight: '400', color: theme.textSecondary },
    retryButton: {
      minHeight: 44,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      paddingHorizontal: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    retryButtonText: { ...typography.caption, color: theme.danger, fontWeight: '600' },
    hero: { paddingBottom: spacing.xs, gap: spacing.sm },
    heroHeaderRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    heroActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: spacing.sm, flexShrink: 1 },
    pageTitle: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: { ...typography.subhead, fontWeight: '400', color: theme.textSecondary, lineHeight: 20 },
    dateRangeRow: { marginTop: spacing.xs },
    subTabRow: { marginTop: spacing.xs },
    headerActionBtn: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: isDark ? theme.border : theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: isDark ? 'transparent' : theme.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: isDark ? 0 : 1,
      shadowRadius: isDark ? 0 : 8,
      elevation: isDark ? 0 : 1,
    },
    compactActionBtn: { paddingHorizontal: spacing.sm },
    disabledBtn: { opacity: 0.6 },
    milestonesBtn: { flexDirection: 'row', gap: spacing.xs },
    actionBtnText: { ...typography.footnote, color: theme.textPrimary, fontWeight: '500' },
    primaryBtnText: { ...typography.footnote, color: theme.primary, fontWeight: '600', fontVariant: ['tabular-nums'] },
    desktopTopRow: { flexDirection: 'row', gap: spacing.lg, alignItems: 'stretch' },
    desktopTopLeftCol: { flex: 1, minWidth: 0 },
    desktopTopRightCol: { flex: 1.18, minWidth: 0 },
    bentoRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'stretch' },
    bentoRowDesktop: { flex: 1 },
    surfaceCard: {
      borderRadius: radius.lg,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: isDark ? theme.border : theme.borderLight,
      shadowColor: isDark ? 'transparent' : theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: isDark ? 0 : 1,
      shadowRadius: isDark ? 0 : 12,
      elevation: isDark ? 0 : 1,
    },
    bentoLeftCard: { flex: 1.28, paddingHorizontal: spacing.md, paddingVertical: spacing.md, justifyContent: 'center' },
    bentoRingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
    ringPercentText: { fontSize: 12, fontWeight: '700', color: theme.success, fontVariant: ['tabular-nums'] },
    bentoLeftText: { flex: 1, minWidth: 0, gap: spacing.xs, justifyContent: 'center' },
    bentoLabel: { ...typography.caption, color: theme.textSecondary, fontWeight: '500' },
    bentoHeroValue: { fontSize: 18, lineHeight: 23, fontWeight: '700', color: theme.textPrimary, fontVariant: ['tabular-nums'] },
    bentoSubReadout: { ...typography.caption, color: theme.success, fontWeight: '500', fontVariant: ['tabular-nums'] },
    bentoRightStack: { flex: 1, gap: spacing.sm, justifyContent: 'space-between' },
    bentoSmallTile: { flex: 1, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, justifyContent: 'center', gap: spacing.xs },
    bentoTileValue: { fontSize: 16, lineHeight: 21, fontWeight: '700', color: theme.textPrimary, fontVariant: ['tabular-nums'] },
    pressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  });
