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
import Svg, { Circle, Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import { BarChart } from '@/src/components/charts/BarChart';
import { LineChart } from '@/src/components/charts/LineChart';
import {
  GeminiBackdrop,
  ProgressRing,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  SectionHeader,
  SegmentedSlider,
} from '@/src/components/ui';
import { NavIcon } from '@/src/components/ui/NavIcons';
import type { NutritionEntry, Profile, SetFormAnalysisRecord } from '@/src/domain/types';
import { NutritionAnalyticsCard } from '@/src/features/analytics/components/NutritionAnalyticsCard';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import type { AchievementEvaluationResult } from '@/src/lib/achievements';
import { formatLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { computeAdaptiveTdee } from '@/src/lib/adaptiveTdee';
import { computeBodyweightTrend } from '@/src/lib/nutrition';
import {
  calculateStrengthScores,
  getAthleteSex,
  setAthleteSex,
  type AthleteSex,
  type StrengthTierKey,
} from '@/src/lib/strengthScore';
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
  normalizeMajorMuscleGroup,
  type ExercisePersonalRecord,
  type MuscleRecoveryEntry,
  type WeeklyMuscleGroupHardSets,
} from '@/src/repositories/analyticsRepository';
import { getRecentSetFormAnalyses } from '@/src/repositories/formAnalysisRepository';
import { parseWeeklyVolumeBounds } from '@/src/services/athleteCoachContextService';
import { useTranslation } from 'react-i18next';

import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

type LiftFilter = 'all' | 'squat' | 'bench' | 'deadlift';
type DateRangeKey = '30d' | '90d' | '1y' | 'all';
type AnalyticsTabKey = 'strength' | 'recovery' | 'body';

const DATE_RANGE_CONFIG: Record<
  DateRangeKey,
  {
    days: number;
    weeks: number;
    e1rmLimit: number;
    csvDays: number;
    labelEn: string;
    labelZh: string;
  }
> = {
  '30d': { days: 30, weeks: 5, e1rmLimit: 12, csvDays: 30, labelEn: '30D', labelZh: '30天' },
  '90d': { days: 90, weeks: 13, e1rmLimit: 24, csvDays: 90, labelEn: '90D', labelZh: '90天' },
  '1y': { days: 365, weeks: 52, e1rmLimit: 60, csvDays: 365, labelEn: '1Y', labelZh: '1年' },
  all: { days: 3650, weeks: 260, e1rmLimit: 200, csvDays: 0, labelEn: 'ALL', labelZh: '全部' },
};

const MAIN_LIFTS: Array<{ liftFamily: 'squat' | 'bench' | 'deadlift'; label: string }> = [
  { liftFamily: 'squat', label: 'Squat' },
  { liftFamily: 'bench', label: 'Bench' },
  { liftFamily: 'deadlift', label: 'Deadlift' },
];

function getCurrentWeekBounds(): { weekStart: string; weekEnd: string } {
  const now = new Date();
  const day = now.getDay();
  const mondayDelta = day === 0 ? -6 : 1 - day;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() + mondayDelta);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return {
    weekStart: formatLocalDate(monday),
    weekEnd: formatLocalDate(sunday),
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
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [scrollY, setScrollY] = useState(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);

  const mainLifts = useMemo(
    () =>
      MAIN_LIFTS.map((lift) => ({
        ...lift,
        color:
          lift.liftFamily === 'squat'
            ? theme.primary
            : lift.liftFamily === 'bench'
              ? theme.success
              : theme.warning,
      })),
    [theme],
  );

  const [dateRange, setDateRange] = useState<DateRangeKey>('90d');
  const [activeTab, setActiveTab] = useState<AnalyticsTabKey>('strength');
  const [prExpanded, setPrExpanded] = useState(false);
  const [e1rmData, setE1rmData] = useState<Record<string, { date: string; e1rm: number }[]>>({});
  const [currentE1rm, setCurrentE1rm] = useState<Record<string, number | null>>({});
  const [savedMaxes, setSavedMaxes] = useState<
    Partial<Record<'squat' | 'bench' | 'deadlift', number>>
  >({});
  const [weeklyVolume, setWeeklyVolume] = useState<{ weekStart: string; totalVolume: number }[]>([]);
  const [rpe, setRpe] = useState<{ recovery?: number; low: number; medium: number; high: number }>({
    recovery: 0,
    low: 0,
    medium: 0,
    high: 0,
  });
  const [completionRate, setCompletionRate] = useState<{ weekStart: string; rate: number }[]>([]);
  const [bodyweight, setBodyweight] = useState<{ date: string; bodyweight: number }[]>([]);
  const [muscleVolume, setMuscleVolume] = useState<{ muscleGroup: string; volume: number }[]>([]);
  const [muscleRecovery, setMuscleRecovery] = useState<MuscleRecoveryEntry[]>([]);
  const [weeklyHardSets, setWeeklyHardSets] = useState<WeeklyMuscleGroupHardSets[]>([]);
  const [volumeBounds, setVolumeBounds] = useState<{ min: number; max: number }>({ min: 8, max: 16 });
  const [weeklySessionProgress, setWeeklySessionProgress] = useState<{ completed: number; total: number }>({
    completed: 0,
    total: 0,
  });
  const [selectedLiftFilter, setSelectedLiftFilter] = useState<LiftFilter>('all');
  const [selectedMuscleGroup, setSelectedMuscleGroup] = useState<string | null>(null);
  const [selectedVolumeWeekIndex, setSelectedVolumeWeekIndex] = useState<number | null>(null);
  const [recentNutrition, setRecentNutrition] = useState<NutritionEntry[]>([]);
  const [recentTrainingDates, setRecentTrainingDates] = useState<ReadonlySet<string>>(() => new Set());
  const [profile, setProfile] = useState<Profile | null>(null);
  const [personalRecords, setPersonalRecords] = useState<ExercisePersonalRecord[]>([]);
  const [recentVbtRecords, setRecentVbtRecords] = useState<SetFormAnalysisRecord[]>([]);
  const [athleteSex, setAthleteSexState] = useState<AthleteSex>(() => getAthleteSex());
  const [achievementsResult, setAchievementsResult] =
    useState<AchievementEvaluationResult | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);

  const loadAnalytics = useCallback(
    async (silent = false) => {
      if (!db) return;

      const seq = ++loadSeqRef.current;
      if (!silent) {
        setIsLoading(true);
      }
      setLoadError(null);

      try {
        const rangeCfg = DATE_RANGE_CONFIG[dateRange];
        const { weekStart, weekEnd } = getCurrentWeekBounds();
        const todayLocalStr = formatLocalDate(new Date());
        const thirtyDaysAgoDate = new Date();
        thirtyDaysAgoDate.setDate(thirtyDaysAgoDate.getDate() - 30);
        const thirtyDaysAgoStr = formatLocalDate(thirtyDaysAgoDate);
        const nextVolumeBounds = parseWeeklyVolumeBounds();
        const [
          vol,
          sqE1rm,
          bnE1rm,
          dlE1rm,
          rpeD,
          comp,
          bw,
          mv,
          recoveryReport,
          hardSets,
          sqCur,
          bnCur,
          dlCur,
          maxes,
          weekSessions,
          recent30dSessions,
          activeCycle,
          nutritionRecent,
          profileRow,
          prRows,
          vbtRows,
          achievementEval,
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
          getWeeklyMuscleGroupHardSets(db, 1, nextVolumeBounds),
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
          getRecentSetFormAnalyses(db, 3).catch(() => [] as SetFormAnalysisRecord[]),
          getEvaluatedAchievements(db, { athleteSex }).catch(
            () => null as AchievementEvaluationResult | null,
          ),
        ]);

        if (seq !== loadSeqRef.current) return;

        // Track the first valid positive oneRm per main lift so the strength board
        // can fall back to the user's saved reference baselines.
        const resolvedMaxes: Partial<Record<'squat' | 'bench' | 'deadlift', number>> = {};
        for (const row of maxes ?? []) {
          const record = row as unknown as Record<string, unknown>;
          const rawLift =
            record.liftType ??
            record.lift_type ??
            record.liftFamily ??
            record.lift_family ??
            '';
          const liftKey = String(rawLift).trim().toLowerCase();
          if (liftKey !== 'squat' && liftKey !== 'bench' && liftKey !== 'deadlift') {
            continue;
          }
          const oneRm = Number(record.oneRm ?? record.one_rm ?? record.oneRmKg ?? 0);
          if (!Number.isFinite(oneRm) || oneRm <= 0) {
            continue;
          }
          if (resolvedMaxes[liftKey] == null) {
            resolvedMaxes[liftKey] = oneRm;
          }
        }

        const completedThisWeek = weekSessions.filter(
          (session) =>
            Boolean(session.endedAt) ||
            (session.durationSeconds != null && session.durationSeconds > 0) ||
            (session.completionRate != null && session.completionRate > 0),
        ).length;
        const targetThisWeek = activeCycle?.trainingDaysPerWeek
          ? Math.max(activeCycle.trainingDaysPerWeek, completedThisWeek)
          : weekSessions.length;

        setWeeklyVolume(vol);
        setE1rmData({ squat: sqE1rm, bench: bnE1rm, deadlift: dlE1rm });
        setCurrentE1rm({ squat: sqCur, bench: bnCur, deadlift: dlCur });
        setSavedMaxes(resolvedMaxes);
        setRpe(rpeD);
        setCompletionRate(comp);
        setBodyweight(bw);
        setMuscleVolume(mv);
        setMuscleRecovery(recoveryReport);
        setVolumeBounds(nextVolumeBounds);
        setWeeklyHardSets(hardSets);
        setWeeklySessionProgress({ completed: completedThisWeek, total: targetThisWeek });
        setRecentNutrition(nutritionRecent);
        setRecentTrainingDates(
          new Set(
            recent30dSessions
              .filter(
                (session) =>
                  Boolean(session.endedAt) ||
                  (session.durationSeconds != null && session.durationSeconds > 0),
              )
              .map((session) => session.date),
          ),
        );
        setProfile(profileRow);
        setPersonalRecords(prRows);
        setRecentVbtRecords(vbtRows);
        setAchievementsResult(achievementEval);
        hasLoadedOnceRef.current = true;
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setLoadError(err instanceof Error ? err.message : '加载分析数据失败');
        }
      } finally {
        if (seq === loadSeqRef.current) {
          setIsLoading(false);
        }
      }
    },
    [db, dateRange, athleteSex],
  );

  useFocusEffect(
    useCallback(() => {
      void loadAnalytics(hasLoadedOnceRef.current);
    }, [loadAnalytics]),
  );

  const bwTrend = useMemo(() => computeBodyweightTrend(bodyweight), [bodyweight]);

  const adaptiveTdee = useMemo(
    () =>
      computeAdaptiveTdee({
        bodyweightEntries: bodyweight,
        nutritionEntries: recentNutrition,
        profile,
        referenceDateStr: formatLocalDate(new Date()),
        windowDays: 14,
      }),
    [bodyweight, profile, recentNutrition],
  );

  const language = (i18n.resolvedLanguage ?? i18n.language ?? '').toLowerCase();
  const isChinese = language.startsWith('zh');

  const dateRangeOptions = useMemo(
    () =>
      (['30d', '90d', '1y', 'all'] as DateRangeKey[]).map((key) => ({
        value: key,
        label: isChinese ? DATE_RANGE_CONFIG[key].labelZh : DATE_RANGE_CONFIG[key].labelEn,
      })),
    [isChinese],
  );

  const handleSelectDateRange = useCallback((next: DateRangeKey) => {
    triggerHapticSelection();
    setDateRange(next);
    setSelectedVolumeWeekIndex(null);
  }, []);

  const analyticsTabOptions = useMemo(
    () => [
      { value: 'strength' as AnalyticsTabKey, label: isChinese ? '力量与 PR' : 'Strength & PR' },
      { value: 'recovery' as AnalyticsTabKey, label: isChinese ? '恢复与训练量' : 'Recovery & Vol' },
      { value: 'body' as AnalyticsTabKey, label: isChinese ? '体重与营养' : 'Body & Nutrition' },
    ],
    [isChinese],
  );

  const handleSelectAnalyticsTab = useCallback((next: AnalyticsTabKey) => {
    triggerHapticSelection();
    setActiveTab(next);
  }, []);

  const handleExportCsv = useCallback(async () => {
    if (!db || isExporting) return;
    triggerHapticSelection();
    setIsExporting(true);
    try {
      const cfg = DATE_RANGE_CONFIG[dateRange];
      const csv = await exportAnalyticsCsv(db, cfg.csvDays);
      const todayStr = formatLocalDate(new Date());
      const filename = `ironbase-analytics-${todayStr}.csv`;

      if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof URL !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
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
        err instanceof Error
          ? err.message
          : isChinese
            ? '无法生成 CSV 文件'
            : 'Unable to generate CSV file',
      );
    } finally {
      setIsExporting(false);
    }
  }, [db, dateRange, isChinese, isExporting]);

  const topMuscleVolume = useMemo(() => muscleVolume.slice(0, 7), [muscleVolume]);

  const selectedMuscleBarIndex = useMemo(() => {
    if (!selectedMuscleGroup) return null;
    const idx = topMuscleVolume.findIndex(
      (d) =>
        normalizeMajorMuscleGroup(d.muscleGroup) === selectedMuscleGroup ||
        d.muscleGroup === selectedMuscleGroup,
    );
    return idx >= 0 ? idx : null;
  }, [selectedMuscleGroup, topMuscleVolume]);

  const visibleWeeklyVolume = useMemo(
    () => (weeklyVolume.length > 14 ? weeklyVolume.slice(-14) : weeklyVolume),
    [weeklyVolume],
  );

  const activeRangeLabel = isChinese
    ? DATE_RANGE_CONFIG[dateRange].labelZh
    : DATE_RANGE_CONFIG[dateRange].labelEn;

  const liftFilterOptions = useMemo(
    () => [
      { value: 'all' as LiftFilter, label: isChinese ? '全部' : 'All' },
      { value: 'squat' as LiftFilter, label: t('analytics.squat') },
      { value: 'bench' as LiftFilter, label: t('analytics.bench') },
      { value: 'deadlift' as LiftFilter, label: t('analytics.deadlift') },
    ],
    [isChinese, t],
  );

  const handleSelectLiftFilter = useCallback((next: LiftFilter) => {
    triggerHapticSelection();
    setSelectedLiftFilter(next);
  }, []);

  const handleToggleAthleteSex = useCallback(() => {
    triggerHapticSelection();
    const next: AthleteSex = athleteSex === 'male' ? 'female' : 'male';
    setAthleteSex(next);
    setAthleteSexState(next);
  }, [athleteSex]);

  const boardSbdTotal = useMemo(() => {
    let total = 0;
    let count = 0;
    for (const family of ['squat', 'bench', 'deadlift'] as const) {
      const live = currentE1rm[family];
      const base = savedMaxes[family];
      const val = live != null && live > 0 ? live : base != null && base > 0 ? base : 0;
      if (val > 0) {
        total += val;
        count += 1;
      }
    }
    return count > 0 ? Math.round(total * 10) / 10 : null;
  }, [currentE1rm, savedMaxes]);

  const strengthScore = useMemo(() => {
    const bw = bodyweight.at(-1)?.bodyweight;
    if (!boardSbdTotal || !bw) return null;
    return calculateStrengthScores(boardSbdTotal, bw, athleteSex);
  }, [boardSbdTotal, bodyweight, athleteSex]);

  const formatTierLabel = useCallback(
    (tier: StrengthTierKey) => {
      const zhMap: Record<StrengthTierKey, string> = {
        beginner: '入门',
        novice: '进阶',
        intermediate: '中级',
        advanced: '高级',
        elite: '精英',
      };
      const enMap: Record<StrengthTierKey, string> = {
        beginner: 'Beginner',
        novice: 'Novice',
        intermediate: 'Intermediate',
        advanced: 'Advanced',
        elite: 'Elite',
      };
      return isChinese ? zhMap[tier] : enMap[tier];
    },
    [isChinese],
  );

  const webIslandShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 8px 24px rgba(0, 0, 0, 0.36)'
          : '0 6px 20px rgba(15, 23, 42, 0.055), 0 1px 4px rgba(15, 23, 42, 0.025)',
      } as unknown as ViewStyle)
    : undefined;

  const webBentoShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.055), 0 6px 20px rgba(0, 0, 0, 0.32)'
          : '0 4px 16px rgba(15, 23, 42, 0.05), 0 1px 3px rgba(15, 23, 42, 0.025)',
      } as unknown as ViewStyle)
    : undefined;

  const webSoftTileShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 4px 14px rgba(0, 0, 0, 0.28)'
          : '0 3px 12px rgba(15, 23, 42, 0.045), 0 1px 3px rgba(15, 23, 42, 0.02)',
      } as unknown as ViewStyle)
    : undefined;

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

  const rpeRecovery = rpe.recovery ?? 0;
  const hasRecoveryRpe = rpeRecovery > 0;
  const rpeTotal = rpeRecovery + rpe.low + rpe.medium + rpe.high;
  const rpeRecoveryPct = rpeTotal > 0 ? Math.round((rpeRecovery / rpeTotal) * 100) : 0;
  const rpeLowPct = rpeTotal > 0 ? Math.round((rpe.low / rpeTotal) * 100) : 0;
  const rpeMedPct = rpeTotal > 0 ? Math.round((rpe.medium / rpeTotal) * 100) : 0;
  const rpeHighPct =
    rpeTotal > 0 ? Math.max(0, 100 - rpeRecoveryPct - rpeLowPct - rpeMedPct) : 0;

  const currentWeekStart = getCurrentWeekBounds().weekStart;
  const currentWeekVolumeEntry = weeklyVolume.find((w) => w.weekStart === currentWeekStart);
  const currentWeekCompletionEntry = completionRate.find((w) => w.weekStart === currentWeekStart);
  const latestVolume = currentWeekVolumeEntry?.totalVolume ?? 0;
  const latestCompletion = currentWeekCompletionEntry?.rate ?? 0;
  const latestCompletionPct = Math.min(
    100,
    Math.round(latestCompletion > 1 ? latestCompletion : latestCompletion * 100),
  );
  const latestBodyweight = bodyweight.at(-1)?.bodyweight;

  const visibleLifts =
    selectedLiftFilter === 'all'
      ? mainLifts
      : mainLifts.filter((lift) => lift.liftFamily === selectedLiftFilter);

  const getMuscleGroupLabel = (muscleGroup: string) => {
    const normalized = muscleGroup.trim().toLowerCase().replace(/\s+/g, '_');

    if ((normalized === 'abs' || normalized === 'core') && isChinese) {
      return '腹肌';
    }

    return (
      t(`muscleGroups.${normalized}`, { defaultValue: '' }) ||
      t(`muscleGroups.${muscleGroup}`, { defaultValue: muscleGroup })
    );
  };

  const visiblePersonalRecords = prExpanded ? personalRecords : personalRecords.slice(0, 5);

  const achievementsUnlocked = achievementsResult?.summary.unlockedCount ?? 0;
  const achievementsTotal = achievementsResult?.summary.totalCount ?? 0;
  const achievementsCountLabel = `${achievementsUnlocked}/${achievementsTotal}`;
  const achievementsPillA11yLabel = `${t('achievements.analyticsHeaderPill')} ${achievementsCountLabel}`;

  const bentoSummarySection = (
    <View style={[styles.bentoRow, isWideLayout && styles.bentoRowDesktop]}>
      <View style={[styles.bentoLeftIsland, webBentoShadow]}>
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
              {isChinese
                ? `完成率 ${latestCompletionPct}%`
                : `${latestCompletionPct}% ${t('common.complete')}`}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.bentoRightStack}>
        <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
          <Text style={styles.bentoLabel} numberOfLines={1}>
            {t('analytics.bodyweight')}
          </Text>
          <Text style={styles.bentoTileValue} numberOfLines={1}>
            {latestBodyweight ? `${latestBodyweight} kg` : '—'}
          </Text>
        </View>

        <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
          <Text style={styles.bentoLabel} numberOfLines={1}>
            {isChinese ? '本周训练' : 'Weekly Sessions'}
          </Text>
          <Text style={styles.bentoTileValue} numberOfLines={1}>
            {weeklySessionProgress.total > 0
              ? isChinese
                ? `${weeklySessionProgress.completed} / ${weeklySessionProgress.total} 练`
                : `${weeklySessionProgress.completed} / ${weeklySessionProgress.total}`
              : '—'}
          </Text>
        </View>
      </View>
    </View>
  );

  const strengthBoardSection = (
    <View style={isWideLayout ? styles.desktopStretchCol : undefined}>
      <SectionHeader
        title={t('analytics.strengthBoard')}
        subtitle={
          isChinese
            ? '实测按 RPE 修正 Epley 推算，暂无实测时显示基准 1RM。'
            : t('analytics.currentEstimated1RM')
        }
      />
      <View style={[styles.island28, isWideLayout && styles.desktopStretchCard, webIslandShadow]}>
        <View style={styles.strengthBoardRow}>
          {mainLifts.map((lift, idx) => {
            const liveValue = currentE1rm[lift.liftFamily];
            const hasLive = liveValue != null && liveValue > 0;
            const baseline = savedMaxes[lift.liftFamily];
            const hasBaseline = baseline != null && baseline > 0;
            const displayValue = hasLive ? liveValue : hasBaseline ? baseline : null;
            const baseLabel = t(`analytics.${lift.liftFamily}`);
            const isBaseFallback = !hasLive && hasBaseline;
            return (
              <View
                key={lift.liftFamily}
                style={[
                  styles.strengthCell,
                  idx > 0 && styles.strengthCellDivider,
                ]}
              >
                <View style={styles.strengthLabelRow}>
                  <View style={[styles.liftDot, { backgroundColor: lift.color }]} />
                  <Text style={styles.strengthCellLabel} numberOfLines={1}>
                    {baseLabel}
                  </Text>
                </View>
                <Text
                  style={[styles.strengthCellValue, { color: lift.color }]}
                  numberOfLines={1}
                >
                  {displayValue != null ? String(Math.round(displayValue * 10) / 10) : '—'}
                  {displayValue != null ? (
                    <Text style={styles.strengthCellUnit}> kg</Text>
                  ) : null}
                </Text>
                <Text style={styles.strengthCellSub} numberOfLines={1}>
                  {isBaseFallback
                    ? isChinese
                      ? '基准 1RM'
                      : 'Baseline'
                    : hasLive
                      ? isChinese
                        ? '实测推算'
                        : 'Est. 1RM'
                      : isChinese
                        ? '未设定'
                        : 'Not set'}
                </Text>
              </View>
            );
          })}
        </View>

        {strengthScore && boardSbdTotal != null ? (
          <View style={styles.scoreSummaryBox}>
            <View style={styles.scoreSummaryHeader}>
              <Text style={styles.scoreSummaryTitle}>
                {isChinese
                  ? `三大项总计 ${boardSbdTotal} kg · ${formatTierLabel(strengthScore.tier)}`
                  : `SBD Total ${boardSbdTotal} kg · ${formatTierLabel(strengthScore.tier)}`}
              </Text>
              <Pressable
                onPress={handleToggleAthleteSex}
                style={({ pressed }) => [styles.sexPill, pressed && { opacity: 0.7 }]}
                accessibilityRole="button"
              >
                <Text style={styles.sexPillText}>
                  {athleteSex === 'male'
                    ? isChinese
                      ? '男子公式'
                      : 'Male'
                    : isChinese
                      ? '女子公式'
                      : 'Female'}
                </Text>
                <Svg width={12} height={12} viewBox="0 0 16 16" fill="none">
                  {athleteSex === 'male' ? (
                    <>
                      <Circle cx={6.6} cy={9.4} r={3.8} stroke={theme.primary} strokeWidth={1.8} />
                      <Path
                        d="M9.4 6.6L13.5 2.5M10.2 2.5H13.5V5.8"
                        stroke={theme.primary}
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </>
                  ) : (
                    <>
                      <Circle cx={8} cy={6.2} r={3.8} stroke={theme.primary} strokeWidth={1.8} />
                      <Path
                        d="M8 10V14.5M5.8 12.6H10.2"
                        stroke={theme.primary}
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </>
                  )}
                </Svg>
              </Pressable>
            </View>
            <View style={styles.scoreMetricsRow}>
              <View style={styles.scoreMetricTile}>
                <Text style={styles.scoreMetricLabel}>DOTS</Text>
                <Text style={styles.scoreMetricValue}>{strengthScore.dots.toFixed(1)}</Text>
              </View>
              <View style={styles.scoreMetricTile}>
                <Text style={styles.scoreMetricLabel}>IPF GL</Text>
                <Text style={styles.scoreMetricValue}>{strengthScore.ipfGl.toFixed(1)}</Text>
              </View>
              <View style={styles.scoreMetricTile}>
                <Text style={styles.scoreMetricLabel}>{isChinese ? '相对力量' : 'Rel. Strength'}</Text>
                <Text style={styles.scoreMetricValue}>{`${strengthScore.relativeRatio.toFixed(2)}× BW`}</Text>
              </View>
            </View>
          </View>
        ) : null}
      </View>
    </View>
  );

  const estimated1rmSection = (
    <View>
      <SectionHeader
        title={t('analytics.estimated1RMTrend')}
        subtitle={t('analytics.followMainLiftStrength')}
      />
      <View style={[styles.island28, styles.chartIslandGap, webIslandShadow]}>
        <SegmentedSlider
          options={liftFilterOptions}
          value={selectedLiftFilter}
          onChange={handleSelectLiftFilter}
          testID="analytics-lift-filter"
        />
        {visibleLifts.map((lift) => {
          const liftSeries = (e1rmData[lift.liftFamily] ?? []).map((d) => ({
            label: d.date.slice(5),
            value: d.e1rm,
          }));
          if (liftSeries.length < 2) {
            return (
              <View key={lift.liftFamily} style={styles.flatChartEmptyBox}>
                <Text style={styles.flatChartEmptyTitle}>{t(`analytics.${lift.liftFamily}`)}</Text>
                <Text style={styles.flatChartEmptyCopy}>
                  {t('chart.logFewSessions', { defaultValue: '完成几次训练以解锁此趋势。' })}
                </Text>
              </View>
            );
          }
          return (
            <View key={lift.liftFamily} style={styles.flatChartBox}>
              <LineChart
                title={t(`analytics.${lift.liftFamily}`)}
                data={liftSeries}
                color={lift.color}
                unit="kg"
              />
            </View>
          );
        })}
      </View>
    </View>
  );

  const prWallSection =
    personalRecords.length > 0 ? (
      <View>
        <SectionHeader
          title={isChinese ? 'PR 荣誉墙' : 'PR Wall'}
          subtitle={
            isChinese
              ? '历史已完成正式组最高负重与最佳预估 1RM'
              : 'All-time heaviest working sets and peak e1RM'
          }
        />
        <View style={[styles.island28, styles.prWallList, webIslandShadow]}>
          {visiblePersonalRecords.map((pr, idx) => (
            <View
              key={pr.exerciseId}
              style={[styles.prRow, idx > 0 && styles.prRowDivider]}
            >
              <View style={styles.prLeft}>
                <Text style={styles.prName} numberOfLines={1}>
                  {isChinese ? pr.nameZh : pr.nameEn}
                </Text>
                <Text style={styles.prDate}>
                  {isChinese ? `达成于 ${pr.bestE1rmDate}` : `Achieved ${pr.bestE1rmDate}`}
                </Text>
              </View>
              <View style={styles.prRight}>
                <Text style={styles.prWeight}>{`${pr.bestWeight} kg × ${pr.bestWeightReps}`}</Text>
                <Text style={styles.prE1rm}>{`e1RM ${pr.bestE1rm} kg`}</Text>
              </View>
            </View>
          ))}
          {personalRecords.length > 5 ? (
            <Pressable
              onPress={() => {
                triggerHapticSelection();
                setPrExpanded((prev) => !prev);
              }}
              accessibilityRole="button"
              accessibilityState={{ expanded: prExpanded }}
              testID="analytics-pr-toggle"
              style={({ pressed }) => [styles.prToggleBtn, pressed && styles.pressed]}
            >
              <Text style={styles.prToggleText}>
                {prExpanded
                  ? isChinese
                    ? '收起 ▲'
                    : 'Show less ▲'
                  : isChinese
                    ? `展开全部 ${personalRecords.length} 条 PR ▼`
                    : `Show all ${personalRecords.length} PRs ▼`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    ) : null;

  const vbtLiftFamilyLabels: Record<string, { zh: string; en: string }> = {
    squat: { zh: '深蹲', en: 'Squat' },
    bench: { zh: '卧推', en: 'Bench' },
    deadlift: { zh: '硬拉', en: 'Deadlift' },
    overhead: { zh: '推举', en: 'OHP' },
    other: { zh: '动作', en: 'Lift' },
  };

  const vbtRecentSection = (
    <View>
      <View style={styles.vbtSectionHeaderRow}>
        <Text style={styles.vbtSectionTitle} numberOfLines={1}>
          {isChinese ? 'VBT 测速记录' : 'VBT History'}
        </Text>
        <Pressable
          onPress={() => {
            triggerHapticSelection();
            router.push('/(tabs)/form-check' as Href);
          }}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={isChinese ? '打开动作测速' : 'Open VBT'}
          style={({ pressed }) => [styles.vbtHeaderLinkBtn, pressed && styles.pressed]}
        >
          <Text style={styles.vbtHeaderLinkText}>
            {isChinese ? '打开动作测速 ›' : 'Open VBT ›'}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.island28, styles.prWallList, webIslandShadow]}>
        {recentVbtRecords.length === 0 ? (
          <View style={styles.vbtEmptyRow}>
            <Text style={styles.vbtEmptyText}>
              {isChinese
                ? '在「测速」标签页完成杠铃视频分析后，速度衰减与 RPE 趋势将汇总在此。'
                : 'Analyze lifting videos in the VBT tab to track velocity loss and RPE trends here.'}
            </Text>
            <Pressable
              onPress={() => {
                triggerHapticSelection();
                router.push('/(tabs)/form-check' as Href);
              }}
              accessibilityRole="button"
              style={({ pressed }) => [styles.vbtEmptyCta, pressed && styles.pressed]}
            >
              <Text style={styles.vbtEmptyCtaText}>
                {isChinese ? '去测速 ›' : 'Go to VBT ›'}
              </Text>
            </Pressable>
          </View>
        ) : (
          recentVbtRecords.map((record, idx) => {
            const fallbackLift =
              vbtLiftFamilyLabels[record.liftFamily] ?? vbtLiftFamilyLabels.other;
            const rawZh = record.exerciseNameZh?.trim();
            const rawEn = record.exerciseNameEn?.trim();
            const specificZh = rawZh && rawZh !== '动作' && rawZh !== 'Lift' ? rawZh : '';
            const specificEn = rawEn && rawEn !== 'Lift' && rawEn !== '动作' ? rawEn : '';
            const liftLabel = isChinese
              ? specificZh || fallbackLift.zh || specificEn
              : specificEn || fallbackLift.en || specificZh;
            const weightLabel =
              record.weightKg != null && Number.isFinite(record.weightKg)
                ? `${Math.round(record.weightKg * 10) / 10} kg`
                : null;
            const shortDate = record.analyzedDate
              ? record.analyzedDate.slice(5)
              : record.analyzedAt.slice(5, 10);
            const firstV = record.firstRepMcvMs;
            const lastV = record.lastRepMcvMs;
            const velocityText =
              firstV != null && lastV != null
                ? `${firstV.toFixed(2)} → ${lastV.toFixed(2)} m/s`
                : firstV != null
                  ? `${firstV.toFixed(2)} m/s`
                  : lastV != null
                    ? `${lastV.toFixed(2)} m/s`
                    : `${record.repCount} ${isChinese ? '次' : 'reps'}`;
            const rpeVal = record.actualRpeAtSave ?? record.suggestedRpe;

            return (
              <Pressable
                key={record.id}
                onPress={() => {
                  triggerHapticSelection();
                  router.push('/(tabs)/form-check' as Href);
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.vbtRecordRow,
                  idx > 0 && styles.prRowDivider,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.vbtRecordLeft}>
                  <View style={styles.vbtRecordTitleRow}>
                    <Text style={styles.prName} numberOfLines={1}>
                      {liftLabel}
                    </Text>
                    {weightLabel ? (
                      <Text style={styles.vbtWeightText} numberOfLines={1}>
                        {weightLabel}
                      </Text>
                    ) : null}
                  </View>
                  <View style={styles.vbtMetaRow}>
                    <Text style={styles.prDate}>{shortDate}</Text>
                    {record.workoutSetId ? (
                      <View style={styles.vbtLinkedPill}>
                        <Text style={styles.vbtLinkedText}>
                          {isChinese ? '🔗 已关联' : '🔗 Linked'}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>

                <View style={styles.vbtRecordRight}>
                  <Text style={styles.vbtVelocityText} numberOfLines={1}>
                    {velocityText}
                  </Text>
                  <View style={styles.vbtBadgeRow}>
                    {record.velocityLossPct != null ? (
                      <View style={styles.vbtMetricPill}>
                        <Text style={styles.vbtMetricPillText}>
                          {isChinese
                            ? `掉速 ${Math.round(record.velocityLossPct)}%`
                            : `VL ${Math.round(record.velocityLossPct)}%`}
                        </Text>
                      </View>
                    ) : null}
                    {rpeVal != null ? (
                      <View style={styles.vbtRpePill}>
                        <Text style={styles.vbtRpePillText}>{`RPE ${rpeVal}`}</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              </Pressable>
            );
          })
        )}
      </View>
    </View>
  );

  const rpeSection = (
    <View>
      <SectionHeader
        title={
          isChinese
            ? `RPE 强度分布（${activeRangeLabel}）`
            : `RPE Distribution (${activeRangeLabel})`
        }
        subtitle={t('analytics.intensityBalance')}
      />
      <View style={[styles.island24, styles.rpeIsland, webBentoShadow]}>
        <View style={styles.rpeHeaderRow}>
          <Text style={styles.rpeTitle}>{t('analytics.rpeBreakdown')}</Text>
          <View style={styles.rpeTotalBadge}>
            <Text style={styles.rpeTotalBadgeText}>
              {isChinese ? `${rpeTotal} 组` : `${rpeTotal} sets`}
            </Text>
          </View>
        </View>

        <View style={styles.stackedBarTrack}>
          {rpeTotal > 0 ? (
            <>
              {hasRecoveryRpe ? (
                <View
                  style={[
                    styles.stackedBarSeg,
                    { flex: rpeRecovery, backgroundColor: theme.coach },
                  ]}
                />
              ) : null}
              {rpe.low > 0 ? (
                <View
                  style={[
                    styles.stackedBarSeg,
                    { flex: rpe.low, backgroundColor: theme.rpeLow },
                  ]}
                />
              ) : null}
              {rpe.medium > 0 ? (
                <View
                  style={[
                    styles.stackedBarSeg,
                    { flex: rpe.medium, backgroundColor: theme.rpeMedium },
                  ]}
                />
              ) : null}
              {rpe.high > 0 ? (
                <View
                  style={[
                    styles.stackedBarSeg,
                    { flex: rpe.high, backgroundColor: theme.rpeHigh },
                  ]}
                />
              ) : null}
            </>
          ) : (
            <View style={styles.stackedBarEmpty} />
          )}
        </View>

        <View style={styles.rpeReadoutRow}>
          {hasRecoveryRpe ? (
            <View style={styles.rpeReadoutItem}>
              <View style={styles.rpeReadoutLabelRow}>
                <View style={[styles.rpeDot, { backgroundColor: theme.coach }]} />
                <Text style={styles.rpeReadoutLabel}>{t('analytics.recoveryRpe')}</Text>
              </View>
              <Text
                style={[styles.rpeReadoutValue, { color: theme.coach }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                {rpeRecovery}
                <Text style={styles.rpeReadoutPct}>{` · ${rpeRecoveryPct}%`}</Text>
              </Text>
            </View>
          ) : null}

          <View style={styles.rpeReadoutItem}>
            <View style={styles.rpeReadoutLabelRow}>
              <View style={[styles.rpeDot, { backgroundColor: theme.rpeLow }]} />
              <Text style={styles.rpeReadoutLabel}>{t('analytics.low67')}</Text>
            </View>
            <Text
              style={[styles.rpeReadoutValue, { color: theme.rpeLow }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              {rpe.low}
              <Text style={styles.rpeReadoutPct}>{` · ${rpeLowPct}%`}</Text>
            </Text>
          </View>

          <View style={styles.rpeReadoutItem}>
            <View style={styles.rpeReadoutLabelRow}>
              <View style={[styles.rpeDot, { backgroundColor: theme.rpeMedium }]} />
              <Text style={styles.rpeReadoutLabel}>{t('analytics.med7585')}</Text>
            </View>
            <Text
              style={[styles.rpeReadoutValue, { color: theme.rpeMedium }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              {rpe.medium}
              <Text style={styles.rpeReadoutPct}>{` · ${rpeMedPct}%`}</Text>
            </Text>
          </View>

          <View style={styles.rpeReadoutItem}>
            <View style={styles.rpeReadoutLabelRow}>
              <View style={[styles.rpeDot, { backgroundColor: theme.rpeHigh }]} />
              <Text style={styles.rpeReadoutLabel}>{t('analytics.high9plus')}</Text>
            </View>
            <Text
              style={[styles.rpeReadoutValue, { color: theme.rpeHigh }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              {rpe.high}
              <Text style={styles.rpeReadoutPct}>{` · ${rpeHighPct}%`}</Text>
            </Text>
          </View>
        </View>
      </View>
    </View>
  );

  const muscleRecoverySection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined}>
      <SectionHeader
        title={isChinese ? '肌群恢复与疲劳模型' : 'Muscle Recovery & Fatigue'}
        subtitle={
          isChinese
            ? '基于近 7 天正式组与 RPE 指数衰减估算；点击肌群查看贡献动作'
            : 'Time-decay recovery from last 7d working sets & RPE · tap a muscle to inspect'
        }
      />
      <View style={[styles.island24, webBentoShadow]}>
        {muscleRecovery.length === 0 ? (
          <Text style={styles.hardSetEmpty}>{t('chart.logFewSessions')}</Text>
        ) : (
          <View style={styles.recoveryList}>
            {muscleRecovery.map((entry) => {
              const isActive = selectedMuscleGroup === entry.muscleGroup;
              const statusColor =
                entry.status === 'recovered'
                  ? theme.success
                  : entry.status === 'recovering'
                    ? theme.warning
                    : theme.danger;
              const statusBg =
                entry.status === 'recovered'
                  ? theme.successSoft
                  : entry.status === 'recovering'
                    ? theme.warningSoft
                    : theme.dangerSoft;
              const statusBorder =
                entry.status === 'recovered'
                  ? theme.successBorder
                  : entry.status === 'recovering'
                    ? theme.warningBorder
                    : theme.dangerBorder;
              const statusLabel =
                entry.status === 'recovered'
                  ? isChinese
                    ? '已恢复'
                    : 'Recovered'
                  : entry.status === 'recovering'
                    ? isChinese
                      ? '恢复中'
                      : 'Recovering'
                    : isChinese
                      ? '疲劳'
                      : 'Fatigued';

              const trainedAgoLabel =
                entry.hoursSinceTrained == null
                  ? isChinese
                    ? '近7天未练'
                    : 'Untrained 7d'
                  : entry.hoursSinceTrained < 24
                    ? isChinese
                      ? `${Math.max(1, Math.round(entry.hoursSinceTrained))}小时前`
                      : `${Math.max(1, Math.round(entry.hoursSinceTrained))}h ago`
                    : isChinese
                      ? `${(entry.hoursSinceTrained / 24).toFixed(1)}天前`
                      : `${(entry.hoursSinceTrained / 24).toFixed(1)}d ago`;

              return (
                <View key={entry.muscleGroup} style={styles.recoveryItemWrap}>
                  <Pressable
                    onPress={() => {
                      triggerHapticSelection();
                      setSelectedMuscleGroup((prev) =>
                        prev === entry.muscleGroup ? null : entry.muscleGroup,
                      );
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isActive, selected: isActive }}
                    testID={`muscle-recovery-row-${entry.muscleGroup}`}
                    style={({ pressed }) => [
                      styles.recoveryRow,
                      isActive && {
                        borderColor: theme.primary,
                        backgroundColor: theme.surfaceMuted,
                      },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.recoveryHeaderRow}>
                      <View style={styles.recoveryTitleCluster}>
                        <Text style={styles.recoveryGroupName} numberOfLines={1}>
                          {getMuscleGroupLabel(entry.muscleGroup)}
                        </Text>
                        <Text style={styles.recoveryTrainedAgo} numberOfLines={1}>
                          {trainedAgoLabel}
                        </Text>
                      </View>
                      <View style={styles.recoveryMetaCluster}>
                        <Text style={styles.recoveryEffectiveSets}>
                          {`${entry.effectiveSets7d} ${isChinese ? '组' : 'sets'}`}
                        </Text>
                        <View
                          style={[
                            styles.hardSetBadge,
                            {
                              backgroundColor: statusBg,
                              borderColor: statusBorder,
                            },
                          ]}
                        >
                          <Text
                            style={[styles.hardSetBadgeText, { color: statusColor }]}
                            numberOfLines={1}
                          >
                            {`${entry.recoveryPct}% · ${statusLabel}`}
                          </Text>
                        </View>
                      </View>
                    </View>

                    <View style={styles.hardSetTrack}>
                      <View
                        style={[
                          styles.hardSetFill,
                          {
                            width: `${Math.max(0, Math.min(100, entry.recoveryPct))}%`,
                            backgroundColor: statusColor,
                          },
                        ]}
                      />
                    </View>
                  </Pressable>

                  {isActive ? (
                    <View
                      style={styles.drilldownPanel}
                      testID={`muscle-recovery-drilldown-${entry.muscleGroup}`}
                    >
                      <View style={styles.drilldownHeader}>
                        <Text style={styles.drilldownTitle}>
                          {isChinese
                            ? `${getMuscleGroupLabel(entry.muscleGroup)} · 7日贡献动作`
                            : `${getMuscleGroupLabel(entry.muscleGroup)} · 7d Contributing Exercises`}
                        </Text>
                        <Text style={styles.drilldownSummary}>
                          {isChinese
                            ? `共 ${entry.effectiveSets7d} 有效组`
                            : `${entry.effectiveSets7d} eff. sets`}
                        </Text>
                      </View>
                      {entry.contributions.length === 0 ? (
                        <Text style={styles.drilldownEmpty}>
                          {isChinese
                            ? '近 7 天暂无该肌群正式组，已完全恢复。'
                            : 'No working sets logged in the last 7 days — fully recovered.'}
                        </Text>
                      ) : (
                        entry.contributions.map((contrib, idx) => (
                          <View
                            key={`${contrib.exerciseNameEn}-${idx}`}
                            style={[
                              styles.drilldownRow,
                              idx > 0 && styles.drilldownRowDivider,
                            ]}
                          >
                            <View style={styles.drilldownLeft}>
                              <Text style={styles.drilldownExercise} numberOfLines={1}>
                                {isChinese ? contrib.exerciseNameZh : contrib.exerciseNameEn}
                              </Text>
                              <Text style={styles.drilldownDate}>
                                {isChinese ? `最近 ${contrib.lastDate}` : `Last ${contrib.lastDate}`}
                              </Text>
                            </View>
                            <Text style={styles.drilldownSets}>
                              {`${contrib.effectiveSets} ${isChinese ? '有效组' : 'eff. sets'}`}
                            </Text>
                          </View>
                        ))
                      )}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );

  const weeklyHardSetsSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined}>
      <SectionHeader
        title={t('analytics.weeklyHardSets')}
        subtitle={t('analytics.weeklyHardSetsSub', {
          min: volumeBounds.min,
          max: volumeBounds.max,
        })}
      />
      <View style={[styles.island24, webBentoShadow]}>
        {weeklyHardSets.length === 0 ? (
          <Text style={styles.hardSetEmpty}>{t('chart.logFewSessions')}</Text>
        ) : (
          <View style={styles.hardSetsList}>
            {weeklyHardSets.map((item) => {
              const maxScale = Math.max(1, volumeBounds.max);
              const fillPct = Math.min(
                100,
                Math.max(0, Math.round((item.effectiveSets / maxScale) * 100)),
              );

              const statusColor =
                item.status === 'optimal'
                  ? theme.success
                  : item.status === 'high'
                    ? theme.danger
                    : theme.warning;
              const statusBg =
                item.status === 'optimal'
                  ? theme.successSoft
                  : item.status === 'high'
                    ? theme.dangerSoft
                    : theme.warningSoft;
              const statusBorder =
                item.status === 'optimal'
                  ? theme.successBorder
                  : item.status === 'high'
                    ? theme.dangerBorder
                    : theme.warningBorder;
              const statusLabel =
                item.status === 'optimal'
                  ? t('analytics.volumeOptimal')
                  : item.status === 'high'
                    ? t('analytics.volumeHigh')
                    : t('analytics.volumeLow');

              return (
                <View key={item.muscleGroup} style={styles.hardSetRow}>
                  <View style={styles.hardSetHeaderRow}>
                    <Text style={styles.hardSetGroup} numberOfLines={1}>
                      {getMuscleGroupLabel(item.muscleGroup)}
                    </Text>
                    <View style={styles.hardSetMeta}>
                      <Text style={styles.hardSetCount}>
                        {`${item.effectiveSets} ${isChinese ? '组' : 'sets'}`}
                      </Text>
                      <View
                        style={[
                          styles.hardSetBadge,
                          {
                            backgroundColor: statusBg,
                            borderColor: statusBorder,
                          },
                        ]}
                      >
                        <Text
                          style={[styles.hardSetBadgeText, { color: statusColor }]}
                          numberOfLines={1}
                        >
                          {statusLabel}
                        </Text>
                      </View>
                    </View>
                  </View>
                  <View style={styles.hardSetTrack}>
                    <View
                      style={[
                        styles.hardSetFill,
                        {
                          width: `${fillPct}%`,
                          backgroundColor: statusColor,
                        },
                      ]}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>
    </View>
  );

  const weeklyVolumeSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined}>
      <SectionHeader
        title={t('analytics.weeklyVolume')}
        subtitle={t('analytics.tonnageByWeek')}
      />
      <View style={[styles.island24, webBentoShadow]}>
        <BarChart
          title={`${t('analytics.totalVolumeKg')} (${activeRangeLabel})`}
          data={visibleWeeklyVolume.map((d) => ({
            label: d.weekStart.slice(5),
            value: Math.round(d.totalVolume),
          }))}
          unit="kg"
          selectedIndex={selectedVolumeWeekIndex}
          onSelectBar={(_item, idx) => {
            setSelectedVolumeWeekIndex((prev) => (prev === idx ? null : idx));
          }}
        />
      </View>
    </View>
  );

  const muscleVolumeSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined}>
      <SectionHeader
        title={
          isChinese
            ? `肌群训练量分布（${activeRangeLabel}）`
            : `Muscle Group Volume (${activeRangeLabel})`
        }
        subtitle={t('analytics.whichAreasReceivedWork')}
      />
      <View style={[styles.island24, webBentoShadow]}>
        <BarChart
          title={t('analytics.volumeByMuscleGroup')}
          data={topMuscleVolume.map((d) => ({
            label: getMuscleGroupLabel(d.muscleGroup),
            value: Math.round(d.volume),
          }))}
          unit="kg"
          selectedIndex={selectedMuscleBarIndex}
          onSelectBar={(_item, idx) => {
            const raw = topMuscleVolume[idx]?.muscleGroup;
            if (!raw) return;
            const normalized = normalizeMajorMuscleGroup(raw) ?? raw;
            setSelectedMuscleGroup((prev) => (prev === normalized ? null : normalized));
          }}
        />
      </View>
    </View>
  );

  const completionRateSection = (
    <View>
      <SectionHeader
        title={t('analytics.weeklyCompletionRate')}
        subtitle={t('analytics.howMuchPlannedWork')}
      />
      <View style={[styles.island24, webBentoShadow]}>
        <LineChart
          title={t('analytics.avgCompletionPct')}
          data={completionRate.map((d) => ({
            label: d.weekStart.slice(5),
            value: Math.min(100, Math.round(d.rate > 1 ? d.rate : d.rate * 100)),
          }))}
          color={theme.success}
          unit="%"
        />
      </View>
    </View>
  );

  const bodyweightSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined}>
      <SectionHeader
        title={t('analytics.bodyweight')}
        subtitle={t('analytics.bodyweightContext')}
      />
      <View style={[styles.island24, webBentoShadow]}>
        {bwTrend.recent7dAvg != null ? (
          <View
            style={[
              styles.bwTrendPill,
              {
                backgroundColor:
                  bwTrend.trend === 'losing'
                    ? theme.successSoft
                    : bwTrend.trend === 'gaining'
                      ? theme.warningSoft
                      : theme.surfaceMuted,
                borderColor:
                  bwTrend.trend === 'losing'
                    ? theme.successBorder
                    : bwTrend.trend === 'gaining'
                      ? theme.warningBorder
                      : theme.borderLight,
              },
            ]}
          >
            <Text
              style={[
                styles.bwTrendPillText,
                {
                  color:
                    bwTrend.trend === 'losing'
                      ? theme.success
                      : bwTrend.trend === 'gaining'
                        ? theme.warning
                        : theme.textSecondary,
                },
              ]}
            >
              {bwTrend.trend !== 'insufficient' &&
              bwTrend.weeklyDeltaKg != null &&
              bwTrend.weeklyDeltaPercent != null
                ? t('analytics.bw7dDelta', {
                    recent: bwTrend.recent7dAvg,
                    delta: `${bwTrend.weeklyDeltaKg > 0 ? '+' : ''}${bwTrend.weeklyDeltaKg.toFixed(1)}`,
                    pct: `${bwTrend.weeklyDeltaPercent > 0 ? '+' : ''}${bwTrend.weeklyDeltaPercent}`,
                  })
                : `${t('analytics.bw7dTrend')}: ${bwTrend.recent7dAvg} kg`}
            </Text>
          </View>
        ) : null}
        <LineChart
          title={
            isChinese
              ? `体重趋势（${activeRangeLabel}）`
              : `Bodyweight (${activeRangeLabel})`
          }
          data={bodyweight.map((d) => ({
            label: d.date.slice(5),
            value: d.bodyweight,
          }))}
          color={theme.textPrimary}
          unit="kg"
          emptyMessage={t('chart.logFewBodyweights', {
            defaultValue: '记录几次体重数据以解锁此趋势。',
          })}
        />
      </View>
    </View>
  );

  const nutritionSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined}>
      <SectionHeader
        title={isChinese ? '营养与恢复趋势' : 'Nutrition & Recovery'}
        subtitle={
          isChinese ? '蛋白质达标率、热量摄入与同期体重变化对照' : 'Protein adherence, calories, and bodyweight trend'
        }
      />
      <NutritionAnalyticsCard
        entries={recentNutrition}
        bodyweightEntries={bodyweight}
        profile={profile}
        latestBodyweightKg={latestBodyweight ?? null}
        adaptiveTdee={adaptiveTdee}
        trainingDatesSet={recentTrainingDates}
        isZh={isChinese}
        cardStyle={[styles.island24, webBentoShadow]}
      />
    </View>
  );

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            contentContainerStyle={[
              styles.content,
              isWideLayout && {
                maxWidth: 1120,
                width: '100%',
                alignSelf: 'center',
              },
              {
                paddingHorizontal: isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg,
                paddingBottom:
                  (isDesktop ? spacing.xxl : spacing.dockBottomInset + 24) + insets.bottom,
              },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {loadError && !isLoading ? (
              <View style={[styles.errorCard, webSoftTileShadow]}>
                <View style={styles.errorCopy}>
                  <Text style={styles.errorTitle}>
                    {isChinese ? '加载分析数据失败' : 'Failed to load analytics'}
                  </Text>
                  <Text style={styles.errorMessage} numberOfLines={2}>
                    {loadError}
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    triggerHapticSelection();
                    void loadAnalytics(false);
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                >
                  <Text style={styles.retryButtonText}>{isChinese ? '重试' : 'Retry'}</Text>
                </Pressable>
              </View>
            ) : null}

            {/* Open A2 Frameless Large Title Header */}
            <View style={[styles.hero, { paddingTop: insets.top + spacing.sm }]}>
              <View style={styles.heroHeaderRow}>
                <Text style={styles.pageTitle} numberOfLines={1}>
                  {t('nav.analytics')}
                </Text>

                <View style={styles.heroActions}>
                  <Pressable
                    onPress={() => {
                      void handleExportCsv();
                    }}
                    disabled={isExporting}
                    accessibilityRole="button"
                    accessibilityLabel={isChinese ? '导出 CSV' : 'Export CSV'}
                    testID="analytics-export-csv"
                    style={({ pressed }) => [
                      styles.actionPill,
                      isNarrowPhone && styles.compactActionPill,
                      webSoftTileShadow,
                      pressed && styles.pressed,
                      isExporting && { opacity: 0.6 },
                    ]}
                  >
                    <Text style={styles.actionPillText} numberOfLines={1}>
                      {isExporting
                        ? isChinese
                          ? '导出中…'
                          : 'Exporting…'
                        : isChinese
                          ? '导出 CSV'
                          : 'Export CSV'}
                    </Text>
                  </Pressable>

                  {achievementsResult ? (
                    <Pressable
                      onPress={() => {
                        triggerHapticSelection();
                        router.push('/achievements' as Href);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={achievementsPillA11yLabel}
                      testID="analytics-milestones-entry"
                      style={({ pressed }) => [
                        styles.reviewPill,
                        styles.milestonesPill,
                        isNarrowPhone && styles.compactActionPill,
                        webSoftTileShadow,
                        pressed && styles.pressed,
                      ]}
                    >
                      <NavIcon
                        name="achievements"
                        size={15}
                        strokeWidth={1.85}
                        color={theme.primary}
                      />
                      <Text style={styles.milestonesPillText} numberOfLines={1}>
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
                    style={({ pressed }) => [
                      styles.reviewPill,
                      isNarrowPhone && styles.compactActionPill,
                      webSoftTileShadow,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.reviewPillText} numberOfLines={1}>
                      {isChinese ? 'AI 周报 ›' : 'AI Review ›'}
                    </Text>
                  </Pressable>
                </View>
              </View>

              <Text style={styles.subtitle}>{t('analytics.strengthTrendsWorkload')}</Text>

              {/* Global Date-Range Selector (30D / 90D / 1Y / ALL) */}
              <View style={styles.dateRangeRow}>
                <SegmentedSlider
                  options={dateRangeOptions}
                  value={dateRange}
                  onChange={handleSelectDateRange}
                  testID="analytics-date-range"
                />
              </View>
            </View>

            {/* Permanent Top Summary: Bento Summary + Strength Board */}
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

            {/* 3-Theme Sub-Tab Switcher */}
            <View style={styles.subTabRow}>
              <SegmentedSlider
                options={analyticsTabOptions}
                value={activeTab}
                onChange={handleSelectAnalyticsTab}
                testID="analytics-sub-tabs"
              />
            </View>

            {/* Tab 1: Strength & PR */}
            {activeTab === 'strength' ? (
              <>
                {estimated1rmSection}
                {isWideLayout ? (
                  prWallSection ? (
                    <View style={styles.desktopGridRow}>
                      <View style={styles.desktopGridCol}>{prWallSection}</View>
                      <View style={[styles.desktopGridCol, styles.desktopStackedCol]}>
                        {rpeSection}
                        {vbtRecentSection}
                      </View>
                    </View>
                  ) : (
                    <View style={styles.desktopGridRow}>
                      <View style={styles.desktopGridCol}>{vbtRecentSection}</View>
                      <View style={styles.desktopGridCol}>{rpeSection}</View>
                    </View>
                  )
                ) : (
                  <>
                    {prWallSection}
                    {vbtRecentSection}
                    {rpeSection}
                  </>
                )}
              </>
            ) : null}

            {/* Tab 2: Recovery & Volume */}
            {activeTab === 'recovery' ? (
              isWideLayout ? (
                <>
                  <View style={styles.desktopGridRow}>
                    {muscleRecoverySection}
                    {weeklyHardSetsSection}
                  </View>
                  <View style={styles.desktopGridRow}>
                    {weeklyVolumeSection}
                    {muscleVolumeSection}
                  </View>
                  {completionRateSection}
                </>
              ) : (
                <>
                  {muscleRecoverySection}
                  {weeklyHardSetsSection}
                  {weeklyVolumeSection}
                  {muscleVolumeSection}
                  {completionRateSection}
                </>
              )
            ) : null}

            {/* Tab 3: Body & Nutrition */}
            {activeTab === 'body' ? (
              isWideLayout ? (
                <View style={styles.desktopGridRow}>
                  {bodyweightSection}
                  {nutritionSection}
                </View>
              ) : (
                <>
                  {bodyweightSection}
                  {nutritionSection}
                </>
              )
            ) : null}
          </ScrollView>
          {!isDesktop ? <ScrollCollapseHeader title={t('nav.analytics')} scrollY={scrollY} /> : null}
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>) =>
  StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 24,
      gap: spacing.md,
    },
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
      paddingVertical: spacing.sm + 2,
    },
    errorCopy: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    errorTitle: {
      ...typography.footnote,
      color: theme.danger,
      fontWeight: '600',
    },
    errorMessage: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    retryButton: {
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.dangerBorder,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs + 2,
    },
    retryButtonText: {
      ...typography.caption,
      color: theme.danger,
      fontWeight: '600',
    },
    hero: { paddingBottom: 2, gap: spacing.sm },
    heroHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    heroActions: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      flexWrap: 'wrap',
      gap: spacing.xs + 2,
      flexShrink: 1,
    },
    compactActionPill: {
      paddingHorizontal: spacing.sm + 2,
    },
    dateRangeRow: {
      marginTop: 2,
    },
    pageTitle: { ...typography.largeTitle, color: theme.textPrimary },
    subtitle: {
      ...typography.subhead,
      fontWeight: '400',
      color: theme.textSecondary,
      marginTop: 2,
      lineHeight: 20,
    },
    actionPill: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 1,
      shadowRadius: 8,
      elevation: 1,
    },
    actionPillText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    reviewPill: {
      minHeight: 36,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 1,
      shadowRadius: 8,
      elevation: 1,
    },
    milestonesPill: {
      flexDirection: 'row',
      gap: spacing.xs + 1,
      paddingHorizontal: spacing.sm + 2,
    },
    milestonesPillText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    reviewPillText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '600',
    },
    bentoRow: {
      flexDirection: 'row',
      gap: spacing.sm + 2,
      alignItems: 'stretch',
    },
    bentoRowDesktop: {
      flex: 1,
    },
    desktopTopRow: {
      flexDirection: 'row',
      gap: spacing.lg,
      alignItems: 'stretch',
    },
    desktopTopLeftCol: {
      flex: 1,
      minWidth: 0,
    },
    desktopTopRightCol: {
      flex: 1.18,
      minWidth: 0,
    },
    desktopStretchCol: {
      flex: 1,
    },
    desktopStretchCard: {
      flex: 1,
      justifyContent: 'center',
    },
    subTabRow: {
      marginTop: spacing.xs,
    },
    desktopGridRow: {
      flexDirection: 'row',
      gap: spacing.lg,
      alignItems: 'flex-start',
    },
    desktopGridCol: {
      flex: 1,
      minWidth: 0,
    },
    desktopStackedCol: {
      gap: spacing.lg,
    },
    bentoLeftIsland: {
      flex: 1.28,
      borderRadius: radius.lg,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 12,
      elevation: 1,
    },
    bentoRingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    ringPercentText: {
      fontSize: 12,
      fontWeight: '700',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    bentoLeftText: {
      flex: 1,
      minWidth: 0,
      gap: 2,
      justifyContent: 'center',
    },
    bentoLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    bentoHeroValue: {
      fontSize: 18,
      lineHeight: 23,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    bentoSubReadout: {
      ...typography.caption,
      color: theme.success,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      marginTop: 1,
    },
    bentoRightStack: {
      flex: 1,
      gap: spacing.sm,
      justifyContent: 'space-between',
    },
    bentoSmallTile: {
      flex: 1,
      borderRadius: radius.lg,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      justifyContent: 'center',
      gap: 2,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: 1,
      shadowRadius: 10,
      elevation: 1,
    },
    bentoTileValue: {
      fontSize: 16,
      lineHeight: 21,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    island28: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.lg,
      shadowColor: theme.shadowMedium,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 1,
      shadowRadius: 16,
      elevation: 1,
    },
    island24: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: spacing.lg,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 14,
      elevation: 1,
    },
    chartIslandGap: {
      gap: spacing.md,
    },
    flatChartBox: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      overflow: 'hidden',
    },
    flatChartEmptyBox: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      gap: spacing.xs,
    },
    flatChartEmptyTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    flatChartEmptyCopy: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    strengthBoardRow: {
      flexDirection: 'row',
      alignItems: 'stretch',
    },
    strengthCell: {
      flex: 1,
      minWidth: 0,
      paddingHorizontal: spacing.xs + 2,
      gap: spacing.xs,
    },
    strengthCellDivider: {
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderLeftColor: theme.divider,
      paddingLeft: spacing.sm + 2,
    },
    strengthLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 1,
    },
    liftDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
    },
    strengthCellLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      flexShrink: 1,
    },
    strengthCellValue: {
      fontSize: 21,
      lineHeight: 26,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      letterSpacing: -0.4,
    },
    strengthCellUnit: {
      fontSize: 12,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    strengthCellSub: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '400',
    },
    scoreSummaryBox: {
      marginTop: spacing.md,
      paddingTop: spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      gap: spacing.sm,
    },
    scoreSummaryHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    scoreSummaryTitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    sexPill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: spacing.xs + 1,
    },
    sexPillText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
      color: theme.primary,
    },
    scoreMetricsRow: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    scoreMetricTile: {
      flex: 1,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      paddingVertical: spacing.sm + 2,
      paddingHorizontal: spacing.md,
      gap: 2,
    },
    scoreMetricLabel: {
      fontSize: 12,
      fontWeight: '500',
      color: theme.textTertiary,
    },
    scoreMetricValue: {
      fontSize: 16,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    prWallList: {
      gap: 0,
      paddingVertical: spacing.sm,
    },
    prRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.sm + 2,
      gap: spacing.sm,
    },
    prRowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    prLeft: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    prName: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    prDate: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
    },
    prRight: {
      alignItems: 'flex-end',
      gap: 2,
    },
    prWeight: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    prE1rm: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    prToggleBtn: {
      marginTop: spacing.xs,
      paddingVertical: spacing.sm,
      alignItems: 'center',
      justifyContent: 'center',
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    prToggleText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '600',
    },
    vbtSectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.xs + 2,
      paddingHorizontal: 2,
    },
    vbtSectionTitle: {
      ...typography.title3,
      color: theme.textPrimary,
      fontWeight: '600',
      flex: 1,
      minWidth: 0,
    },
    vbtHeaderLinkBtn: {
      paddingVertical: spacing.xs,
      paddingHorizontal: 2,
      flexShrink: 0,
    },
    vbtHeaderLinkText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '500',
    },
    vbtEmptyRow: {
      paddingVertical: spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    vbtEmptyText: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 19,
      flex: 1,
      minWidth: 0,
    },
    vbtEmptyCta: {
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs + 3,
      flexShrink: 0,
    },
    vbtEmptyCtaText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '600',
    },
    vbtRecordRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: spacing.sm + 3,
      gap: spacing.sm,
    },
    vbtRecordLeft: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    vbtRecordTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    vbtWeightText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    vbtMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
      flexWrap: 'wrap',
    },
    vbtLinkedPill: {
      borderRadius: radius.xs,
      backgroundColor: theme.successSoft,
      borderWidth: 1,
      borderColor: theme.successBorder,
      paddingHorizontal: spacing.xs + 2,
      paddingVertical: 1,
    },
    vbtLinkedText: {
      fontSize: 11,
      lineHeight: 15,
      color: theme.success,
      fontWeight: '500',
    },
    vbtRecordRight: {
      alignItems: 'flex-end',
      gap: spacing.xs,
      flexShrink: 0,
    },
    vbtVelocityText: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    vbtBadgeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 1,
    },
    vbtMetricPill: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.xs + 3,
      paddingVertical: 2,
    },
    vbtMetricPillText: {
      fontSize: 11,
      lineHeight: 14,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    vbtRpePill: {
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.xs + 3,
      paddingVertical: 2,
    },
    vbtRpePillText: {
      fontSize: 11,
      lineHeight: 14,
      color: theme.primary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    rpeIsland: {
      gap: spacing.md,
    },
    rpeHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    rpeTitle: {
      ...typography.headline,
      fontWeight: '600',
      color: theme.textPrimary,
      flex: 1,
    },
    rpeTotalBadge: {
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: spacing.xs,
    },
    rpeTotalBadgeText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    stackedBarTrack: {
      height: 12,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      flexDirection: 'row',
      overflow: 'hidden',
      gap: 2,
    },
    stackedBarSeg: {
      height: '100%',
      borderRadius: radius.xs,
    },
    stackedBarEmpty: {
      flex: 1,
      backgroundColor: theme.surfaceMuted,
    },
    rpeReadoutRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    rpeReadoutItem: {
      flexGrow: 1,
      flexBasis: '47%',
      minWidth: 120,
      gap: 3,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    rpeReadoutLabelRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 1,
    },
    rpeDot: {
      width: 7,
      height: 7,
      borderRadius: radius.full,
    },
    rpeReadoutLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      flexShrink: 1,
    },
    rpeReadoutValue: {
      fontSize: 17,
      lineHeight: 22,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    rpeReadoutPct: {
      fontSize: 12,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    recoveryList: {
      gap: spacing.sm,
    },
    recoveryItemWrap: {
      gap: spacing.xs + 2,
    },
    recoveryRow: {
      gap: spacing.xs + 3,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: 'transparent',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.sm,
    },
    recoveryHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    recoveryTitleCluster: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: spacing.xs + 2,
    },
    recoveryGroupName: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
      flexShrink: 1,
    },
    recoveryTrainedAgo: {
      ...typography.caption,
      color: theme.textTertiary,
      fontWeight: '400',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    recoveryMetaCluster: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
      flexShrink: 0,
    },
    recoveryEffectiveSets: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    drilldownPanel: {
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      gap: spacing.xs,
    },
    drilldownHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: 2,
    },
    drilldownTitle: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '600',
      flex: 1,
    },
    drilldownSummary: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    drilldownEmpty: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    drilldownRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: spacing.xs + 2,
    },
    drilldownRowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    drilldownLeft: {
      flex: 1,
      minWidth: 0,
      gap: 1,
    },
    drilldownExercise: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    drilldownDate: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    drilldownSets: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    hardSetsList: {
      gap: spacing.sm + 2,
    },
    hardSetRow: {
      gap: spacing.xs + 2,
    },
    hardSetHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    hardSetGroup: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
      flex: 1,
      minWidth: 0,
    },
    hardSetMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
      flexShrink: 0,
    },
    hardSetCount: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    hardSetBadge: {
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
    },
    hardSetBadgeText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
    },
    hardSetTrack: {
      height: 8,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      overflow: 'hidden',
    },
    hardSetFill: {
      height: '100%',
      borderRadius: radius.xs,
    },
    hardSetEmpty: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    bwTrendPill: {
      alignSelf: 'flex-start',
      borderRadius: radius.xs,
      borderWidth: 1,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs + 2,
      marginBottom: spacing.sm,
    },
    bwTrendPillText: {
      ...typography.caption,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    pressed: { opacity: 0.82, transform: [{ scale: 0.98 }] },
  });
