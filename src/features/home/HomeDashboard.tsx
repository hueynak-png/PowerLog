import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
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
import { useFocusEffect, useRouter } from 'expo-router';
import type { Href } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import Svg, { Circle, Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import i18n from '@/src/i18n';
import { LineChart } from '@/src/components/charts/LineChart';
import {
  Button,
  Card,
  GeminiBackdrop,
  GeminiGlassCard,
  ProgressRing,
  SafeAreaView,
  ScreenTransition,
  ScrollCollapseHeader,
  SectionHeader,
  SegmentedSlider,
  SlideActionPill,
} from '@/src/components/ui';
import {
  BarbellPlateVisualizer,
  type EquipmentVisualizerMode,
} from '@/src/components/workout/BarbellPlateVisualizer';
import { ProgramDayPreviewModal } from '@/src/components/workout/ProgramDayPreviewModal';
import { TodayNutritionCard } from '@/src/features/home/components/TodayNutritionCard';
import {
  calculateStrengthScores,
  getAthleteSex,
  setAthleteSex,
  type AthleteSex,
} from '@/src/lib/strengthScore';
import type {
  BodyweightEntry,
  CurrentCycle,
  NutritionEntry,
  Profile,
  ProgramDay,
  SetFormAnalysisRecord,
  WorkoutSession,
} from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import {
  deleteWorkoutSession,
  getCurrentE1rmForLift,
  getE1RMHistory,
  getLatestBodyweight,
  getMaxes,
  getNutritionByDate,
  getProfile,
  getRecentNutrition,
  getRecentWorkouts,
} from '@/src/repositories';
import { getBodyweightByDateRange } from '@/src/repositories/analyticsRepository';
import { getRecentSetFormAnalyses } from '@/src/repositories/formAnalysisRepository';
import {
  getCurrentCycle,
  getProgramDayByWeekDay,
  getRestDayByDate,
  markDateAsRestDayAndShift,
  removeRestDay,
  type RestDayEntry,
} from '@/src/repositories/programRepository';
import { restoreLatestCloudSnapshot } from '@/src/services/cloudSnapshotRestoreService';
import {
  getLocalSyncStatus,
  subscribeToSyncStatus,
  type SyncStatusMeta,
} from '@/src/services/syncService';
import {
  clearPersistedActiveSession,
  useActiveWorkoutStore,
} from '@/src/stores/useActiveWorkoutStore';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { computeAdaptiveTdee, type AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import {
  loadWeeklyTrainingNutritionContext,
  type WeeklyTrainingNutritionContext,
} from '@/src/services/nutritionContextService';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

type BigLiftKey = 'squat' | 'bench' | 'deadlift';

interface LiftTrendPoint {
  date: string;
  e1rm: number;
}

interface BodyweightPoint {
  date: string;
  bodyweight: number;
}

interface TopPlannedLift {
  nameZh: string;
  nameEn: string;
  equipmentMode: EquipmentVisualizerMode | null;
  targetSets: number | null;
  targetReps: number | null;
  targetRepRange: string | null;
  targetLoad: number | null;
  targetRpe: number | null;
}

const PREVIEW_DEFAULTS: Record<BigLiftKey, number> = {
  squat: 100,
  bench: 80,
  deadlift: 140,
};

const LIFT_COLORS: Record<BigLiftKey, string> = {
  squat: '#C82820',
  bench: '#1A56B8',
  deadlift: '#D49B1A',
};

const LIFT_NAMES: Record<BigLiftKey, { zh: string; en: string }> = {
  squat: { zh: '深蹲', en: 'Squat' },
  bench: { zh: '卧推', en: 'Bench' },
  deadlift: { zh: '硬拉', en: 'Deadlift' },
};

/** Rolling window (days) of nutrition + bodyweight history kept in memory. */
const NUTRITION_HISTORY_DAYS = 30;
const ADAPTIVE_TDEE_WINDOW_DAYS = 14;

const GEAR_OUTLINE_PATH =
  'M9.6 4.7 9.85 2.75 Q11 2.45 12.15 2.75 L12.4 4.7 14.1 5.4 15.9 4.4 Q16.95 5.05 17.6 6.1 L16.6 7.9 17.3 9.6 19.25 9.85 Q19.55 11 19.25 12.15 L17.3 12.4 16.6 14.1 17.6 15.9 Q16.95 16.95 15.9 17.6 L14.1 16.6 12.4 17.3 12.15 19.25 Q11 19.55 9.85 19.25 L9.6 17.3 7.9 16.6 6.1 17.6 Q5.05 16.95 4.4 15.9 L5.4 14.1 4.7 12.4 2.75 12.15 Q2.45 11 2.75 9.85 L4.7 9.6 5.4 7.9 4.4 6.1 Q5.05 5.05 6.1 4.4 L7.9 5.4 Z';

const VBT_LIFT_FAMILY_LABELS: Record<string, { zh: string; en: string }> = {
  squat: { zh: '深蹲', en: 'Squat' },
  bench: { zh: '卧推', en: 'Bench' },
  deadlift: { zh: '硬拉', en: 'Deadlift' },
  overhead: { zh: '推举', en: 'OHP' },
  other: { zh: '动作', en: 'Lift' },
};

function formatKg(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const resolveEquipmentMode = (
  category: string,
  equipment: string | null,
): EquipmentVisualizerMode | null => {
  const c = category.toLowerCase();
  const e = (equipment ?? '').toLowerCase();
  if (c === 'dumbbell' || e === 'dumbbell') return 'dumbbell';
  if (c === 'barbell' || e === 'barbell') return 'barbell';
  if (c === 'bodyweight' || e === 'bodyweight') return 'bodyweight';
  return null;
};

const formatPhaseLabel = (phase: string, isZh: boolean): string => {
  if (!isZh) return phase;
  const labels: Record<string, string> = {
    entry: '适应期',
    accumulation: '累积期',
    intensification: '强化期',
    deload: '减载期',
    peak: '冲顶期',
    test: '测试期',
    maintenance: '维持期',
  };
  return labels[phase] ?? phase;
};

const formatDate = (value: string | Date) =>
  new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric', year: 'numeric' }).format(
    typeof value === 'string' ? new Date(value) : value,
  );

const formatCompactDate = (value: string | Date) => {
  const parts = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const d = parts
    ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))
    : typeof value === 'string'
      ? new Date(value)
      : value;
  if (d.getFullYear() === new Date().getFullYear()) {
    if (i18n.language.startsWith('zh')) {
      return `${d.getMonth() + 1}月${d.getDate()}日`;
    }
    return new Intl.DateTimeFormat(i18n.language, { month: 'short', day: 'numeric' }).format(d);
  }
  return `${String(d.getFullYear()).slice(-2)}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
};

const formatDuration = (seconds?: number) => {
  if (!seconds) return '—';
  const minutes = Math.round(seconds / 60);
  return i18n.t('common.durationMinutes', { minutes });
};

const formatVolume = (volume?: number) => {
  if (!volume) return '—';
  return `${Math.round(volume).toLocaleString()} kg`;
};

const shiftLocalDate = (dateStr: string, days: number): string => {
  const date = parseLocalDate(dateStr);
  date.setDate(date.getDate() + days);
  return formatLocalDate(date);
};

export function HomeDashboard() {
  const { t } = useTranslation();
  const isZh = i18n.language.startsWith('zh');
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const startWorkoutFromProgram = useActiveWorkoutStore((state) => state.startWorkoutFromProgram);
  const startWorkout = useActiveWorkoutStore((state) => state.startWorkout);

  const loadSeqRef = useRef(0);
  const nutritionContextSeqRef = useRef(0);
  const hasLoadedOnceRef = useRef(false);

  const [scrollY, setScrollY] = useState(0);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const nextY = Math.max(0, event.nativeEvent.contentOffset.y);
    setScrollY((prev) => {
      const clampedNext = nextY > 80 ? 80 : Math.round(nextY);
      return prev === clampedNext ? prev : clampedNext;
    });
  }, []);

  const [recentWorkouts, setRecentWorkouts] = useState<WorkoutSession[]>([]);
  const [latestBodyweight, setLatestBodyweight] = useState<BodyweightEntry | null>(null);
  const [athleteSex, setAthleteSexState] = useState<AthleteSex>(() => getAthleteSex());
  const [liftValues, setLiftValues] = useState<Record<BigLiftKey, number | null>>({
    squat: null,
    bench: null,
    deadlift: null,
  });
  const [liftTrends, setLiftTrends] = useState<Record<BigLiftKey, LiftTrendPoint[]>>({
    squat: [],
    bench: [],
    deadlift: [],
  });
  const [selectedLift, setSelectedLift] = useState<BigLiftKey>('bench');
  const [weightOffset, setWeightOffset] = useState(0);
  const [cycle, setCycle] = useState<CurrentCycle | null>(null);
  const [todayProgramDay, setTodayProgramDay] = useState<ProgramDay | null>(null);
  const [showTodayPreview, setShowTodayPreview] = useState(false);
  const [todayTopLift, setTodayTopLift] = useState<TopPlannedLift | null>(null);
  const [todayPlanStats, setTodayPlanStats] = useState<{ exerciseCount: number; setCount: number } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isStarting, setIsStarting] = useState(false);
  const [activeUnfinishedSession, setActiveUnfinishedSession] = useState<WorkoutSession | null>(null);
  const [todayRestDay, setTodayRestDay] = useState<RestDayEntry | null>(null);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<SyncStatusMeta>(() => getLocalSyncStatus());
  const [syncBannerDismissed, setSyncBannerDismissed] = useState(false);
  const [isPullingCloud, setIsPullingCloud] = useState(false);

  // Nutrition state
  const [todayNutrition, setTodayNutrition] = useState<NutritionEntry | null>(null);
  const [todayLocalDate, setTodayLocalDate] = useState<string>(() => formatLocalDate(new Date()));
  const [recentNutrition, setRecentNutrition] = useState<NutritionEntry[]>([]);
  const [bodyweightSeries, setBodyweightSeries] = useState<BodyweightPoint[]>([]);
  const [weeklyTrainingContext, setWeeklyTrainingContext] =
    useState<WeeklyTrainingNutritionContext | null>(null);
  const [adaptiveTdee, setAdaptiveTdee] = useState<AdaptiveTdeeResult | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [latestFormAnalysis, setLatestFormAnalysis] = useState<SetFormAnalysisRecord | null>(null);

  useEffect(() => {
    setWeightOffset(0);
  }, [selectedLift]);

  const todayLabel = useMemo(() => {
    const formatted = new Intl.DateTimeFormat(i18n.language, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    }).format(parseLocalDate(todayLocalDate));
    if (isZh) {
      return formatted.replace(/(\d+月\d+日)(星期|周)/, '$1 $2');
    }
    return formatted;
  }, [i18n.language, isZh, todayLocalDate]);

  const loadDashboard = useCallback(async (silent = false) => {
    if (!db) return;
    const seq = ++loadSeqRef.current;

    if (!silent) {
      setIsLoading(true);
    }
    try {
      const todayLocal = formatLocalDate(new Date());
      const thirtyDaysAgoStr = shiftLocalDate(todayLocal, -NUTRITION_HISTORY_DAYS);
      setTodayLocalDate(todayLocal);
      const [
        workouts,
        bodyweight,
        nutrition,
        recentNutritionEntries,
        bodyweightEntries,
        userProfile,
        sqCur,
        bnCur,
        dlCur,
        savedMaxes,
        sqHist,
        bnHist,
        dlHist,
        activeCycle,
        restDay,
        recentFormAnalyses,
      ] = await Promise.all([
        getRecentWorkouts(db, 1),
        getLatestBodyweight(db),
        getNutritionByDate(db, todayLocal),
        getRecentNutrition(db, NUTRITION_HISTORY_DAYS),
        getBodyweightByDateRange(db, thirtyDaysAgoStr, todayLocal).catch(
          () => [] as BodyweightPoint[],
        ),
        getProfile(db),
        getCurrentE1rmForLift(db, 'squat'),
        getCurrentE1rmForLift(db, 'bench'),
        getCurrentE1rmForLift(db, 'deadlift'),
        getMaxes(db),
        getE1RMHistory(db, 'squat', 8),
        getE1RMHistory(db, 'bench', 8),
        getE1RMHistory(db, 'deadlift', 8),
        getCurrentCycle(db),
        getRestDayByDate(db, todayLocal),
        getRecentSetFormAnalyses(db, 1).catch(() => [] as SetFormAnalysisRecord[]),
      ]);

      if (seq !== loadSeqRef.current) return;

      setTodayRestDay(restDay);
      setLatestFormAnalysis(recentFormAnalyses[0] ?? null);

      const maxFallback: Partial<Record<BigLiftKey, number>> = {};
      for (const max of savedMaxes) {
        if (
          (max.liftType === 'squat' || max.liftType === 'bench' || max.liftType === 'deadlift') &&
          maxFallback[max.liftType] == null &&
          Number.isFinite(max.oneRm) &&
          max.oneRm > 0
        ) {
          maxFallback[max.liftType] = max.oneRm;
        }
      }

      setRecentWorkouts(workouts);
      setLatestBodyweight(bodyweight);
      setLiftValues({
        squat: sqCur ?? maxFallback.squat ?? null,
        bench: bnCur ?? maxFallback.bench ?? null,
        deadlift: dlCur ?? maxFallback.deadlift ?? null,
      });
      setLiftTrends({
        squat: sqHist,
        bench: bnHist,
        deadlift: dlHist,
      });
      setCycle(activeCycle);

      if (activeCycle) {
        const day = await getProgramDayByWeekDay(
          db,
          activeCycle.programId,
          activeCycle.currentWeek,
          activeCycle.currentDay,
        );
        if (seq !== loadSeqRef.current) return;
        setTodayProgramDay(day);

        if (day) {
          try {
            const topRow = await db.getFirstAsync<{
              name_zh: string;
              name_en: string;
              category: string;
              equipment: string | null;
              target_sets: number | null;
              target_reps: number | null;
              target_rep_range: string | null;
              target_load: number | null;
              target_rpe: number | null;
            }>(
              `SELECT e.name_zh, e.name_en, e.category, e.equipment, pe.target_sets, pe.target_reps, pe.target_rep_range,
                      COALESCE(pe.target_load, (SELECT MAX(ps.target_load) FROM planned_sets ps WHERE ps.planned_exercise_id = pe.id)) AS target_load,
                      pe.target_rpe
               FROM planned_exercises pe
               JOIN exercises e ON e.id = pe.exercise_id
               WHERE pe.program_day_id = ?
               ORDER BY pe.order_index ASC
               LIMIT 1`,
              [day.id],
            );
            if (seq !== loadSeqRef.current) return;
            setTodayTopLift(
              topRow
                ? {
                    nameZh: topRow.name_zh,
                    nameEn: topRow.name_en,
                    equipmentMode: resolveEquipmentMode(topRow.category, topRow.equipment),
                    targetSets: topRow.target_sets,
                    targetReps: topRow.target_reps,
                    targetRepRange: topRow.target_rep_range,
                    targetLoad: topRow.target_load,
                    targetRpe: topRow.target_rpe,
                  }
                : null,
            );

            const statsRow = await db.getFirstAsync<{ exercise_count: number; set_count: number }>(
              `SELECT
                 COUNT(*) AS exercise_count,
                 COALESCE(SUM(
                   CASE
                     WHEN (SELECT COUNT(*) FROM planned_sets ps WHERE ps.planned_exercise_id = pe.id) > 0
                       THEN (SELECT COUNT(*) FROM planned_sets ps WHERE ps.planned_exercise_id = pe.id)
                     ELSE COALESCE(pe.target_sets, 0)
                   END
                 ), 0) AS set_count
               FROM planned_exercises pe
               WHERE pe.program_day_id = ?`,
              [day.id],
            );
            if (seq !== loadSeqRef.current) return;
            setTodayPlanStats(
              statsRow && statsRow.exercise_count > 0
                ? { exerciseCount: statsRow.exercise_count, setCount: statsRow.set_count }
                : null,
            );
          } catch {
            if (seq !== loadSeqRef.current) return;
            setTodayTopLift(null);
            setTodayPlanStats(null);
          }
        } else {
          setTodayTopLift(null);
          setTodayPlanStats(null);
        }
      } else {
        setTodayProgramDay(null);
        setTodayTopLift(null);
        setTodayPlanStats(null);
      }

      setTodayNutrition(nutrition);
      setRecentNutrition(recentNutritionEntries);
      setBodyweightSeries(bodyweightEntries);
      setProfile(userProfile);

      const activeSession = await useActiveWorkoutStore.getState().hydrateActiveWorkout(db);
      if (seq !== loadSeqRef.current) return;
      setActiveUnfinishedSession(activeSession);
      hasLoadedOnceRef.current = true;
    } catch (error) {
      console.warn('[HomeDashboard] loadDashboard failed:', error);
    } finally {
      if (seq === loadSeqRef.current) {
        setIsLoading(false);
      }
    }
  }, [db]);

  /**
   * Best-effort refresh of the training/nutrition context + adaptive TDEE.
   * Never throws and never blocks the main dashboard render.
   */
  const refreshNutritionContext = useCallback(
    async (
      referenceDate: string,
      nextProfile: Profile | null,
      nutritionEntries: NutritionEntry[],
      bodyweightEntries: BodyweightPoint[],
    ) => {
      if (!db) return;
      const seq = ++nutritionContextSeqRef.current;

      // Pure/cheap: adaptive TDEE from already-loaded data.
      try {
        const adaptive = computeAdaptiveTdee({
          bodyweightEntries: bodyweightEntries,
          nutritionEntries,
          profile: nextProfile,
          referenceDateStr: referenceDate,
          windowDays: ADAPTIVE_TDEE_WINDOW_DAYS,
        });
        if (seq === nutritionContextSeqRef.current) {
          setAdaptiveTdee(adaptive);
        }
      } catch (error) {
        console.warn('[HomeDashboard] adaptive TDEE failed:', error);
      }

      // Async: weekly training/nutrition classification (touches the DB).
      try {
        const weekly = await loadWeeklyTrainingNutritionContext(
          db,
          referenceDate,
          nextProfile,
          nutritionEntries,
        );
        if (seq === nutritionContextSeqRef.current) {
          setWeeklyTrainingContext(weekly);
        }
      } catch (error) {
        console.warn('[HomeDashboard] weekly training context failed:', error);
      }
    },
    [db],
  );

  // Refresh context whenever the inputs that feed it change: initial load,
  // nutrition-entry saves (dayTypeOverride / isPartialLog), profile updates,
  // rest-day toggles and returning to Home after finishing a workout.
  useEffect(() => {
    if (!db || !hasLoadedOnceRef.current) return;
    void refreshNutritionContext(
      todayLocalDate,
      profile,
      recentNutrition,
      bodyweightSeries,
    );
  }, [db, refreshNutritionContext, todayLocalDate, profile, recentNutrition, bodyweightSeries]);

  useEffect(() => subscribeToSyncStatus(() => setCloudSyncStatus(getLocalSyncStatus())), []);

  useFocusEffect(
    useCallback(() => {
      void loadDashboard(hasLoadedOnceRef.current);
    }, [loadDashboard]),
  );

  const handleNutritionSaved = useCallback((saved: NutritionEntry) => {
    setTodayNutrition(saved);
    setRecentNutrition((prev) => {
      const filtered = prev.filter((item) => item.id !== saved.id && item.date !== saved.date);
      return [saved, ...filtered].slice(0, NUTRITION_HISTORY_DAYS);
    });
  }, []);

  const handleProfileUpdated = useCallback((next: Profile | null) => {
    setProfile(next);
  }, []);

  const handleStartProgramWorkout = useCallback(async () => {
    if (!db || !todayProgramDay) return;
    setIsStarting(true);
    try {
      await startWorkoutFromProgram(db, todayProgramDay.id);
      const sessionId = useActiveWorkoutStore.getState().session?.id;
      if (sessionId) {
        router.push(`/workout/${sessionId}` as Href);
      }
    } finally {
      setIsStarting(false);
    }
  }, [db, todayProgramDay, router, startWorkoutFromProgram]);

  const handleStartFreeWorkout = useCallback(
    async (date?: string) => {
      if (!db) return;
      setIsStarting(true);
      try {
        await startWorkout(db, date);
        const sessionId = useActiveWorkoutStore.getState().session?.id;
        if (sessionId) {
          router.push(`/workout/${sessionId}` as Href);
        }
      } finally {
        setIsStarting(false);
      }
    },
    [db, router, startWorkout],
  );

  const handleStartTodayWorkout = useCallback(async () => {
    if (todayProgramDay) {
      await handleStartProgramWorkout();
      return;
    }
    await handleStartFreeWorkout();
  }, [todayProgramDay, handleStartProgramWorkout, handleStartFreeWorkout]);

  const handleAbandonSession = useCallback(() => {
    if (!db || !activeUnfinishedSession) return;
    const session = activeUnfinishedSession;
    confirmAction('放弃这次训练', '确定要放弃并删除这次训练吗？此操作无法撤销。', async () => {
      await deleteWorkoutSession(db, session.id);
      useActiveWorkoutStore.getState().clearActiveSessionIfMatches(session.id);
      clearPersistedActiveSession();
      setActiveUnfinishedSession(null);
      await loadDashboard();
    });
  }, [db, activeUnfinishedSession, loadDashboard]);

  const handleRestDay = useCallback(() => {
    if (!db) return;
    confirmAction(
      t('home.restDay'),
      isZh
        ? '将今天设为休息日，并自动把今日及后续未完成计划顺延至下一训练日？'
        : t('home.restDayConfirm'),
      async () => {
        await markDateAsRestDayAndShift(db, formatLocalDate(new Date()), {
          reason: isZh ? '今日主动设为休息日' : 'Planned rest day',
        });
        await loadDashboard();
      },
    );
  }, [db, isZh, loadDashboard, t]);

  const handleCancelRestDay = useCallback(async () => {
    if (!db) return;
    await removeRestDay(db, formatLocalDate(new Date()));
    await loadDashboard();
  }, [db, loadDashboard]);

  const handlePullCloudUpdate = useCallback(() => {
    confirmAction(
      isZh ? '拉取云端最新记录' : 'Pull latest cloud backup',
      isZh
        ? '将用云端最新快照更新本机数据（替换前会自动保留本机恢复点），是否继续？'
        : 'Replace local data with the latest cloud snapshot? A local recovery point will be saved first.',
      async () => {
        setIsPullingCloud(true);
        try {
          await restoreLatestCloudSnapshot();
          setSyncBannerDismissed(true);
          await loadDashboard();
          showAlert(
            isZh ? '同步完成' : 'Synced',
            isZh ? '已拉取云端最新训练记录。' : 'Loaded latest cloud snapshot.',
          );
        } catch (e) {
          showAlert(isZh ? '拉取失败' : 'Sync failed', e instanceof Error ? e.message : 'Unknown error');
        } finally {
          setIsPullingCloud(false);
        }
      },
    );
  }, [isZh, loadDashboard]);

  const lastWorkout = recentWorkouts[0];
  const todayPrescriptionLine = useMemo(() => {
    if (!todayTopLift) return null;
    const name = isZh ? todayTopLift.nameZh || todayTopLift.nameEn : todayTopLift.nameEn || todayTopLift.nameZh;
    const setsReps =
      todayTopLift.targetSets && (todayTopLift.targetReps || todayTopLift.targetRepRange)
        ? `${todayTopLift.targetSets}×${todayTopLift.targetReps ?? todayTopLift.targetRepRange}`
        : null;
    const loadPart = todayTopLift.targetLoad
      ? todayTopLift.equipmentMode === 'bodyweight'
        ? `@ +${todayTopLift.targetLoad}kg`
        : `@ ${todayTopLift.targetLoad}kg`
      : null;
    const rpePart = todayTopLift.targetRpe ? `RPE ${todayTopLift.targetRpe}` : null;
    return [name, setsReps, loadPart, rpePart].filter(Boolean).join(' ');
  }, [todayTopLift, isZh]);

  const sbdTotal = useMemo(() => {
    if (liftValues.squat == null || liftValues.bench == null || liftValues.deadlift == null) return null;
    return Math.round((liftValues.squat + liftValues.bench + liftValues.deadlift) * 10) / 10;
  }, [liftValues]);

  const strengthScore = useMemo(() => {
    if (!sbdTotal || !latestBodyweight?.bodyweight) return null;
    return calculateStrengthScores(sbdTotal, latestBodyweight.bodyweight, athleteSex);
  }, [sbdTotal, latestBodyweight, athleteSex]);

  const handleToggleAthleteSex = useCallback(() => {
    const next: AthleteSex = athleteSex === 'male' ? 'female' : 'male';
    setAthleteSex(next);
    setAthleteSexState(next);
  }, [athleteSex]);

  const hasAnyHeroMetric =
    sbdTotal != null || lastWorkout?.totalVolume != null || latestBodyweight != null;

  const isRestDayActive = Boolean(todayRestDay && !activeUnfinishedSession);

  const heroTitle = useMemo(() => {
    if (isRestDayActive) {
      return isZh ? '主动恢复日' : 'Active Recovery Day';
    }
    if (todayProgramDay) {
      return todayProgramDay.title;
    }
    return t('home.startTodaysWorkout');
  }, [isRestDayActive, isZh, t, todayProgramDay]);

  const heroFocusLine = useMemo(() => {
    if (activeUnfinishedSession) {
      return isZh
        ? `进行中的训练（${formatDate(activeUnfinishedSession.date)}）已本地缓存，向右滑动无缝续练。`
        : `Active session (${formatDate(activeUnfinishedSession.date)}) cached locally — slide to resume.`;
    }
    if (isRestDayActive) {
      return (
        todayRestDay?.reason ||
        (isZh
          ? '恢复同样重要，保持日常步数与蛋白摄入。'
          : 'Recovery is part of progression. Hit your protein and step targets.')
      );
    }
    if (todayProgramDay) {
      return (
        todayPrescriptionLine ||
        todayProgramDay.mainFocus ||
        (isZh ? '点击下方课量卡查看今日完整课表' : 'Tap today volume to preview the full session')
      );
    }
    if (lastWorkout) {
      const diffMs = Math.max(0, Date.now() - new Date(lastWorkout.date).getTime());
      const daysAgo = Math.floor(diffMs / 86_400_000);
      const volumeText = lastWorkout.totalVolume
        ? `${Math.round(lastWorkout.totalVolume).toLocaleString()} kg`
        : '—';
      if (isZh) {
        return daysAgo === 0
          ? `今日已完成训练，总训练量 ${volumeText}，注意补水与恢复。`
          : `距离上次训练已过 ${daysAgo} 天（上次训练量 ${volumeText}），状态正好适合开练。`;
      }
      return daysAgo === 0
        ? `Logged ${volumeText} today — prioritize recovery and protein.`
        : `${daysAgo}d since your last session (${volumeText}) — primed to lift.`;
    }
    return t('home.jumpIntoLogging');
  }, [activeUnfinishedSession, isRestDayActive, isZh, lastWorkout, t, todayPrescriptionLine, todayProgramDay, todayRestDay]);

  // Big-3 1RM island computations
  const baseWeight = liftValues[selectedLift];
  const effectiveBaseWeight = baseWeight ?? PREVIEW_DEFAULTS[selectedLift];
  const previewWeight = Math.max(20, Math.round((effectiveBaseWeight + weightOffset) * 4) / 4);
  const selectedTrend = liftTrends[selectedLift];
  const selectedLiftColor = LIFT_COLORS[selectedLift];
  const resetOffsetDisabled = weightOffset === 0;

  const trendDelta = useMemo<number | null>(() => {
    if (selectedTrend.length < 2) return null;
    const firstValue = selectedTrend[0]?.e1rm;
    const lastValue = selectedTrend[selectedTrend.length - 1]?.e1rm;
    if (
      firstValue == null ||
      lastValue == null ||
      !Number.isFinite(firstValue) ||
      !Number.isFinite(lastValue)
    ) {
      return null;
    }
    return lastValue - firstValue;
  }, [selectedTrend]);

  const selectedTrendChartData = useMemo(
    () =>
      selectedTrend.map((point) => ({
        label: point.date.length >= 10 ? point.date.slice(5) : point.date,
        value: point.e1rm,
      })),
    [selectedTrend],
  );

  const handleSelectLift = useCallback((nextLift: BigLiftKey) => {
    triggerHapticSelection();
    setSelectedLift(nextLift);
  }, []);

  const handleAdjustWeightOffset = useCallback((delta: number) => {
    triggerHapticSelection();
    setWeightOffset((current) => current + delta);
  }, []);

  const handleResetWeightOffset = useCallback(() => {
    triggerHapticSelection();
    setWeightOffset(0);
  }, []);

  const handleOpenTodayPreview = useCallback(() => {
    triggerHapticSelection();
    setShowTodayPreview(true);
  }, []);

  const liftSegmentOptions = useMemo(
    () => [
      { value: 'squat' as BigLiftKey, label: isZh ? LIFT_NAMES.squat.zh : LIFT_NAMES.squat.en },
      { value: 'bench' as BigLiftKey, label: isZh ? LIFT_NAMES.bench.zh : LIFT_NAMES.bench.en },
      { value: 'deadlift' as BigLiftKey, label: isZh ? LIFT_NAMES.deadlift.zh : LIFT_NAMES.deadlift.en },
    ],
    [isZh],
  );

  const vbtSpotlightSubtitle = useMemo(() => {
    if (!latestFormAnalysis) {
      return isZh
        ? '杠铃轨迹追踪 · 实时测速 · 关联训练组'
        : 'Barbell velocity · Bar path · Link to sets';
    }
    const fallbackLift =
      VBT_LIFT_FAMILY_LABELS[latestFormAnalysis.liftFamily] ?? VBT_LIFT_FAMILY_LABELS.other;
    const rawZh = latestFormAnalysis.exerciseNameZh?.trim();
    const rawEn = latestFormAnalysis.exerciseNameEn?.trim();
    const specificZh = rawZh && rawZh !== '动作' && rawZh !== 'Lift' ? rawZh : '';
    const specificEn = rawEn && rawEn !== 'Lift' && rawEn !== '动作' ? rawEn : '';
    const liftName = isZh
      ? specificZh || fallbackLift.zh || specificEn
      : specificEn || fallbackLift.en || specificZh;
    const weightStr =
      latestFormAnalysis.weightKg != null && Number.isFinite(latestFormAnalysis.weightKg)
        ? ` ${formatKg(latestFormAnalysis.weightKg)}kg`
        : '';
    const firstV = latestFormAnalysis.firstRepMcvMs;
    const lastV = latestFormAnalysis.lastRepMcvMs;
    const mcvStr =
      firstV != null && lastV != null
        ? `${firstV.toFixed(2)}→${lastV.toFixed(2)} m/s`
        : firstV != null
          ? `${firstV.toFixed(2)} m/s`
          : lastV != null
            ? `${lastV.toFixed(2)} m/s`
            : null;
    const vlStr =
      !mcvStr && latestFormAnalysis.velocityLossPct != null
        ? isZh
          ? `掉速 ${Math.round(latestFormAnalysis.velocityLossPct)}%`
          : `VL ${Math.round(latestFormAnalysis.velocityLossPct)}%`
        : null;
    const rpeVal = latestFormAnalysis.actualRpeAtSave ?? latestFormAnalysis.suggestedRpe;
    const rpeStr = rpeVal != null ? `RPE ${rpeVal}` : null;
    const details = [mcvStr, vlStr, rpeStr].filter(Boolean).join(' · ');
    return `${liftName}${weightStr}${details ? ` · ${details}` : ''}`;
  }, [isZh, latestFormAnalysis]);

  const offsetSubtitle =
    weightOffset !== 0
      ? `${weightOffset > 0 ? '+' : ''}${formatKg(weightOffset)}kg`
      : undefined;

  const webCardShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.065), 0 12px 32px rgba(0, 0, 0, 0.40)'
          : '0 8px 24px rgba(15, 23, 42, 0.055), 0 2px 6px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  const webSoftTileShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.055), 0 8px 22px rgba(0, 0, 0, 0.34)'
          : '0 6px 18px rgba(15, 23, 42, 0.045), 0 1px 4px rgba(15, 23, 42, 0.025)',
      } as unknown as ViewStyle)
    : undefined;

  if (!db || isLoading) {
    return (
      <GeminiBackdrop>
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <View style={styles.loadingContainer}>
            <ActivityIndicator color={theme.primary} />
            <Text style={styles.loadingText}>{t('common.loadingDashboard')}</Text>
          </View>
        </SafeAreaView>
      </GeminiBackdrop>
    );
  }

  const showSyncBanner =
    Platform.OS === 'web' &&
    !syncBannerDismissed &&
    (cloudSyncStatus.state === 'remote-update' ||
      cloudSyncStatus.state === 'conflict' ||
      cloudSyncStatus.state === 'needs-choice');

  const cloudSyncBannerNode = showSyncBanner ? (
    <View style={{ paddingTop: isDesktop ? 0 : insets.top + spacing.xs }}>
      <GeminiGlassCard padding={spacing.md} style={styles.sectionBlock}>
        <View style={styles.syncBannerRow}>
          <View style={styles.syncBannerCopy}>
            <Text style={styles.syncBannerTitle}>
              {cloudSyncStatus.state === 'remote-update'
                ? isZh
                  ? '云端有更新的训练记录'
                  : 'Newer cloud backup available'
                : isZh
                  ? '本机与云端数据存在差异'
                  : 'Cloud sync conflict'}
            </Text>
            <Text style={styles.syncBannerSubtitle}>
              {cloudSyncStatus.state === 'remote-update'
                ? isZh
                  ? '另一台设备已上传新快照，可一键同步到本机。'
                  : 'Another device uploaded a newer snapshot. Sync it to this device in one tap.'
                : isZh
                  ? '请前往设置页对比并选择保留版本。'
                  : 'Go to Settings to compare and choose which version to keep.'}
            </Text>
          </View>
          <View style={styles.syncBannerActions}>
            {cloudSyncStatus.state === 'remote-update' ? (
              <Button
                title={isZh ? '一键拉取' : 'Pull now'}
                size="sm"
                onPress={handlePullCloudUpdate}
                loading={isPullingCloud}
                disabled={isPullingCloud}
              />
            ) : (
              <Button
                title={isZh ? '前往处理' : 'Resolve'}
                size="sm"
                onPress={() => router.push('/(tabs)/settings' as Href)}
              />
            )}
            <Button
              title={isZh ? '稍后' : 'Later'}
              size="sm"
              variant="ghost"
              onPress={() => setSyncBannerDismissed(true)}
            />
          </View>
        </View>
      </GeminiGlassCard>
    </View>
  ) : null;

  const topMetaBarNode = (
    <View
      style={[
        styles.topMetaBar,
        {
          paddingTop: isDesktop
            ? 0
            : showSyncBanner
              ? spacing.xs
              : insets.top + spacing.sm,
        },
      ]}
    >
      <Text style={styles.eyebrow} numberOfLines={1}>
        {todayLabel}
      </Text>
      <View style={styles.topMetaRight}>
        <View style={styles.offlineInline}>
          <View style={styles.offlineDot} />
          <Text style={styles.offlineText}>{t('common.offlineReady')}</Text>
        </View>
        <Pressable
          onPress={() => {
            triggerHapticSelection();
            router.push('/(tabs)/settings' as Href);
          }}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={t('nav.settings')}
          testID="home-settings-btn"
          style={({ pressed }) => [
            styles.settingsIconBtn,
            webSoftTileShadow,
            pressed && styles.pressed,
          ]}
        >
          <Svg width={17} height={17} viewBox="0 0 22 22" fill="none">
            <Path
              d={GEAR_OUTLINE_PATH}
              stroke={theme.textSecondary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            <Circle
              cx={11}
              cy={11}
              r={2.8}
              stroke={theme.textSecondary}
              strokeWidth={1.85}
              fill="none"
            />
          </Svg>
        </Pressable>
      </View>
    </View>
  );

  const topLiftScheme = todayTopLift
    ? todayTopLift.targetSets && (todayTopLift.targetRepRange || todayTopLift.targetReps)
      ? `${todayTopLift.targetSets}×${todayTopLift.targetRepRange ?? todayTopLift.targetReps}`
      : todayTopLift.targetSets
        ? `${todayTopLift.targetSets}${isZh ? '组' : 's'}`
        : ''
    : '';

  const topPlateWellNode =
    !isRestDayActive &&
    todayTopLift?.equipmentMode &&
    todayTopLift.targetLoad &&
    todayTopLift.targetLoad > 0 ? (
      <BarbellPlateVisualizer
        variant="well"
        weightKg={todayTopLift.targetLoad}
        equipment={todayTopLift.equipmentMode}
        title={
          isZh
            ? `${todayTopLift.nameZh || todayTopLift.nameEn}${topLiftScheme ? ` · ${topLiftScheme}` : ''}`
            : `${todayTopLift.nameEn || todayTopLift.nameZh}${topLiftScheme ? ` · ${topLiftScheme}` : ''}`
        }
        subtitle={todayTopLift.targetRpe ? `RPE ${todayTopLift.targetRpe}` : undefined}
        accentColor={theme.primary}
        compact
        isZh={isZh}
      />
    ) : null;

  const heroStatsStripNode = isRestDayActive ? (
    <View style={styles.heroStatsStrip}>
      <Pressable
        onPress={() => {
          if (todayProgramDay) {
            handleOpenTodayPreview();
          } else {
            triggerHapticSelection();
            router.push('/(tabs)/program' as Href);
          }
        }}
        style={({ pressed }) => [styles.heroStatCell, pressed && styles.pressed]}
        accessibilityRole="button"
      >
        <Text style={styles.heroStatLabel} numberOfLines={1}>
          {isZh ? '下一训练日' : 'Next Session'}
        </Text>
        <Text style={styles.heroStatValue} numberOfLines={1}>
          {todayProgramDay?.scheduledDate
            ? todayProgramDay.scheduledDate.slice(5)
            : cycle
              ? `W${cycle.currentWeek}D${cycle.currentDay}`
              : '—'}
        </Text>
      </Pressable>
      <View style={styles.heroStatDivider} />
      <View style={styles.heroStatCell}>
        <Text style={styles.heroStatLabel} numberOfLines={1}>
          {isZh ? '三大项总计' : 'SBD Total'}
        </Text>
        <Text style={[styles.heroStatValue, { color: theme.primary }]} numberOfLines={1}>
          {sbdTotal != null ? `${sbdTotal} kg` : '—'}
        </Text>
      </View>
    </View>
  ) : todayProgramDay ? (
    <Pressable
      onPress={handleOpenTodayPreview}
      style={({ pressed }) => [styles.heroStatsStrip, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={isZh ? '查看今日课表详情' : 'Preview today plan'}
    >
      <View style={styles.heroStatCell}>
        <Text style={styles.heroStatLabel} numberOfLines={1}>
          {isZh ? '动作' : 'Exercises'}
        </Text>
        <Text style={styles.heroStatValue} numberOfLines={1}>
          {todayPlanStats
            ? isZh
              ? `${todayPlanStats.exerciseCount} 项`
              : `${todayPlanStats.exerciseCount} ex`
            : '—'}
        </Text>
      </View>
      <View style={styles.heroStatDivider} />
      <View style={styles.heroStatCell}>
        <Text style={styles.heroStatLabel} numberOfLines={1}>
          {isZh ? '总组数' : 'Total Sets'}
        </Text>
        <Text style={styles.heroStatValue} numberOfLines={1}>
          {todayPlanStats
            ? isZh
              ? `${todayPlanStats.setCount} 组`
              : `${todayPlanStats.setCount} sets`
            : '—'}
        </Text>
      </View>
      <View style={styles.heroStatDivider} />
      <View style={styles.heroStatCell}>
        <Text style={styles.heroStatLabel} numberOfLines={1}>
          {isZh ? '预计时长' : 'Duration'}
        </Text>
        <Text style={styles.heroStatValue} numberOfLines={1}>
          {todayProgramDay.estimatedDuration
            ? isZh
              ? `${todayProgramDay.estimatedDuration} 分钟`
              : `${todayProgramDay.estimatedDuration} min`
            : isZh
              ? '55 分钟'
              : '55 min'}
        </Text>
      </View>
    </Pressable>
  ) : hasAnyHeroMetric ? (
    <View style={styles.heroStatsStrip}>
      <Pressable
        onPress={() => {
          triggerHapticSelection();
          router.push('/(tabs)/settings' as Href);
        }}
        style={({ pressed }) => [styles.heroStatCell, pressed && styles.pressed]}
        accessibilityRole="button"
      >
        <Text style={styles.heroStatLabel} numberOfLines={1}>
          {isZh ? '三大项总计' : 'SBD Total'}
        </Text>
        <Text style={[styles.heroStatValue, { color: theme.primary }]} numberOfLines={1}>
          {sbdTotal != null ? `${sbdTotal} kg` : '—'}
        </Text>
      </Pressable>
      <View style={styles.heroStatDivider} />
      <View style={styles.heroStatCell}>
        <Text style={styles.heroStatLabel} numberOfLines={1}>
          {isZh ? '最近训练量' : 'Last Volume'}
        </Text>
        <Text style={styles.heroStatValue} numberOfLines={1}>
          {lastWorkout?.totalVolume ? `${Math.round(lastWorkout.totalVolume)} kg` : '—'}
        </Text>
      </View>
    </View>
  ) : (
    <Pressable
      onPress={() => router.push('/(tabs)/settings' as Href)}
      style={({ pressed }) => [styles.setupPromptInline, pressed && styles.pressed]}
      accessibilityRole="button"
    >
      <Text style={styles.setupPromptText} numberOfLines={1}>
        {isZh ? '录入三大项 1RM，解锁实时配片' : 'Set Big-3 1RMs for live plate math'}
      </Text>
      <Text style={styles.setupPromptAction}>{isZh ? '去设置 ›' : 'Setup ›'}</Text>
    </Pressable>
  );

  const heroCtaNode = isRestDayActive ? (
    <Button
      title={isZh ? '取消休息日 · 仍要开练' : 'Cancel Rest Day'}
      onPress={() => void handleCancelRestDay()}
      variant="secondary"
      fullWidth
    />
  ) : activeUnfinishedSession ? (
    <View style={styles.heroActionRow}>
      <SlideActionPill
        label={isZh ? '向右滑动继续训练 ››' : 'Slide to resume ››'}
        confirmLabel={isZh ? '正在恢复训练…' : 'Resuming workout…'}
        onConfirm={() => router.push(`/workout/${activeUnfinishedSession.id}` as Href)}
        style={styles.slideActionFlex}
      />
      <Pressable
        onPress={handleAbandonSession}
        style={({ pressed }) => [
          styles.restPillButton,
          styles.discardPillButton,
          pressed && styles.pressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel={isZh ? '放弃这次训练' : 'Discard session'}
      >
        <Text style={styles.discardPillText}>{isZh ? '放弃' : 'Discard'}</Text>
      </Pressable>
    </View>
  ) : (
    <View style={styles.heroActionRow}>
      <SlideActionPill
        label={isZh ? '向右滑动开始训练 ››' : 'Slide to start workout ››'}
        confirmLabel={isZh ? '正在进入训练…' : 'Starting workout…'}
        onConfirm={handleStartTodayWorkout}
        loading={isStarting}
        disabled={isStarting}
        style={styles.slideActionFlex}
      />
      <Pressable
        onPress={handleRestDay}
        style={({ pressed }) => [
          styles.restPillButton,
          pressed && styles.pressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel={t('home.restDay')}
      >
        <Text style={styles.restPillText}>{isZh ? '休息日' : 'Rest'}</Text>
      </Pressable>
    </View>
  );

  const todayHeroCardNode = (
    <View style={[styles.todayHeroCard, webCardShadow]}>
      <View style={styles.heroCardMetaRow}>
        <View style={styles.phaseRow}>
          <Pressable
            onPress={() => {
              triggerHapticSelection();
              if (activeUnfinishedSession) {
                router.push(`/workout/${activeUnfinishedSession.id}` as Href);
              } else {
                router.push('/(tabs)/program' as Href);
              }
            }}
            style={({ pressed }) => [styles.weekDayPill, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            {activeUnfinishedSession ? <View style={styles.liveDot} /> : null}
            <Text style={styles.weekDayPillText}>
              {activeUnfinishedSession
                ? isZh
                  ? '进行中的训练 ›'
                  : 'Active Session ›'
                : isRestDayActive
                  ? isZh
                    ? '今日休息日'
                    : 'Rest Day'
                  : cycle && todayProgramDay
                    ? `W${cycle.currentWeek}D${cycle.currentDay}`
                    : isZh
                      ? '今日训练'
                      : "Today's Session"}
            </Text>
          </Pressable>

          {cycle ? (
            <Text style={styles.phaseText} numberOfLines={1}>
              {formatPhaseLabel(cycle.currentPhase, isZh)}
            </Text>
          ) : null}
        </View>

        <Pressable
          onPress={() => {
            if (todayProgramDay) {
              handleOpenTodayPreview();
            } else {
              triggerHapticSelection();
              router.push('/(tabs)/program' as Href);
            }
          }}
          style={({ pressed }) => [styles.planActionLink, pressed && styles.pressed]}
          accessibilityRole="button"
        >
          <Text style={styles.planActionLinkText} numberOfLines={1}>
            {todayProgramDay
              ? isZh
                ? '查看课表 ›'
                : 'Preview ›'
              : isZh
                ? '选择计划 ›'
                : 'Choose Plan ›'}
          </Text>
        </Pressable>
      </View>

      <Text style={[styles.heroTitle, isWideLayout && styles.heroTitleWide]}>{heroTitle}</Text>
      {!topPlateWellNode && heroFocusLine ? (
        <Text style={styles.heroSubtitle}>{heroFocusLine}</Text>
      ) : null}

      {topPlateWellNode}

      {heroStatsStripNode}

      {heroCtaNode}
    </View>
  );

  const vbtSpotlightNode = (
    <Pressable
      onPress={() => {
        triggerHapticSelection();
        router.push('/(tabs)/form-check' as Href);
      }}
      style={({ pressed }) => [pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={isZh ? 'VBT 动作测速' : 'VBT Form Check'}
      testID="home-vbt-spotlight"
    >
      <GeminiGlassCard
        padding={spacing.md}
        style={styles.sectionBlock}
        contentStyle={styles.vbtSpotlightRow}
      >
        <View style={styles.vbtIconTile}>
          <Svg width={20} height={20} viewBox="0 0 22 22" fill="none">
            <Path
              d="M3.2 7.4V5.8a2.2 2.2 0 0 1 2.2-2.2h2.0"
              stroke={theme.primary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path
              d="M18.8 7.4V5.8a2.2 2.2 0 0 0-2.2-2.2h-2.0"
              stroke={theme.primary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path
              d="M3.2 14.6v1.6a2.2 2.2 0 0 0 2.2 2.2h2.0"
              stroke={theme.primary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path
              d="M18.8 14.6v1.6a2.2 2.2 0 0 1-2.2 2.2h-2.0"
              stroke={theme.primary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <Path
              d="M11.8 6.8 8.7 11.4h2.5l-.9 3.8 3.2-4.8h-2.4l.7-3.6Z"
              stroke={theme.primary}
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </View>

        <View style={styles.vbtCopy}>
          <View style={styles.vbtTitleRow}>
            <Text style={styles.vbtTitle} numberOfLines={1}>
              {isZh ? 'VBT 动作测速' : 'VBT Form Check'}
            </Text>
            <View style={styles.vbtBadgePill}>
              <Text style={styles.vbtBadgeText}>VBT</Text>
            </View>
          </View>
          <Text style={styles.vbtSubtitle} numberOfLines={2}>
            {vbtSpotlightSubtitle}
          </Text>
        </View>

        <View style={styles.vbtCtaPill}>
          <Text style={styles.vbtCtaText}>{isZh ? '测速 ↗' : 'Open ↗'}</Text>
        </View>
      </GeminiGlassCard>
    </Pressable>
  );

  const unifiedToolsNode = (
    <View style={styles.quickGrid}>
      <Pressable
        onPress={() => {
          triggerHapticSelection();
          router.push('/review');
        }}
        style={({ pressed }) => [styles.quickPressWrap, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={t('home.weeklyReview')}
      >
        <GeminiGlassCard
          padding={spacing.sm + 4}
          style={styles.quickCardFlex}
          contentStyle={styles.toolTileInner}
        >
          <View style={styles.quickHeaderRow}>
            <View style={[styles.toolIconBadge, { backgroundColor: theme.surfaceMuted }]}>
              <Svg width={15} height={15} viewBox="0 0 16 16" fill="none">
                <Path
                  d="M2.5 11.5L6 8L8.8 10.4L13.5 4.8"
                  stroke={theme.primary}
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <Path
                  d="M10.8 4.8H13.5V7.5"
                  stroke={theme.primary}
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </View>
            <Text style={styles.quickArrow}>↗</Text>
          </View>
          <Text
            style={styles.toolTileTitle}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.82}
          >
            {isZh ? 'AI 周报' : 'Weekly Review'}
          </Text>
          <Text style={styles.toolTileSubtitle} numberOfLines={1}>
            {isZh ? '周期趋势与恢复建议' : 'Weekly trends & recovery'}
          </Text>
        </GeminiGlassCard>
      </Pressable>

      <Pressable
        onPress={() => {
          triggerHapticSelection();
          router.push('/recovery?from=home' as Href);
        }}
        style={({ pressed }) => [styles.quickPressWrap, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={isZh ? '本地备份恢复' : 'Local Backups'}
      >
        <GeminiGlassCard
          padding={spacing.sm + 4}
          style={styles.quickCardFlex}
          contentStyle={styles.toolTileInner}
        >
          <View style={styles.quickHeaderRow}>
            <View style={[styles.toolIconBadge, { backgroundColor: theme.surfaceMuted }]}>
              <View style={[styles.recoveryPulseDot, { backgroundColor: theme.success }]} />
            </View>
            <Text style={styles.quickArrow}>↗</Text>
          </View>
          <Text
            style={styles.toolTileTitle}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.82}
          >
            {isZh ? '本地备份恢复' : 'Local Backups'}
          </Text>
          <Text style={styles.toolTileSubtitle} numberOfLines={1}>
            {isZh ? '恢复前自动留底' : 'Auto safety snapshots'}
          </Text>
        </GeminiGlassCard>
      </Pressable>
    </View>
  );

  const big3StrengthCardNode = (
    <GeminiGlassCard padding={18} style={styles.sectionBlock} contentStyle={styles.strengthContent}>
      <View style={styles.strengthHeaderRow}>
        <View style={styles.strengthHeaderLeft}>
          <Text style={styles.strengthLabel} numberOfLines={1}>
            {isZh
              ? `${LIFT_NAMES[selectedLift].zh}预估 1RM`
              : `${LIFT_NAMES[selectedLift].en} Est. 1RM`}
          </Text>
          <View style={styles.strengthValueRow}>
            <Text
              style={[
                styles.strengthHeroValue,
                baseWeight == null && styles.strengthHeroValueEmpty,
                { color: baseWeight == null ? theme.textSecondary : theme.textPrimary },
              ]}
              numberOfLines={1}
            >
              {baseWeight == null
                ? isZh
                  ? '未设定 1RM'
                  : '1RM Not Set'
                : `${formatKg(baseWeight)} kg`}
            </Text>

            {trendDelta != null ? (
              <View
                style={[
                  styles.trendPill,
                  trendDelta > 0
                    ? { backgroundColor: theme.successSoft }
                    : { backgroundColor: theme.surfaceMuted },
                ]}
              >
                <Text
                  style={[
                    styles.trendText,
                    { color: trendDelta > 0 ? theme.success : theme.textSecondary },
                  ]}
                >
                  {`${trendDelta > 0 ? '+' : ''}${trendDelta.toFixed(1)} kg`}
                </Text>
              </View>
            ) : baseWeight != null ? (
              <View
                style={[
                  styles.trendPill,
                  { backgroundColor: theme.primarySoft },
                ]}
              >
                <Text style={[styles.trendText, { color: theme.primary }]}>
                  {isZh ? '当前基准' : 'Baseline'}
                </Text>
              </View>
            ) : (
              <View
                style={[
                  styles.trendPill,
                  { backgroundColor: theme.surfaceMuted },
                ]}
              >
                <Text style={[styles.trendText, { color: theme.textSecondary }]}>
                  {isZh ? '试算示例' : 'Preview'}
                </Text>
              </View>
            )}
          </View>
        </View>

        {sbdTotal != null ? (
          <View style={styles.sbdTotalPill}>
            <Text style={styles.sbdTotalText} numberOfLines={1}>
              {isZh ? '总计 ' : 'Total '}
              <Text style={styles.sbdTotalValue}>{`${formatKg(sbdTotal)} kg`}</Text>
            </Text>
          </View>
        ) : (
          <Pressable
            onPress={() => router.push('/(tabs)/settings' as Href)}
            style={({ pressed }) => [styles.configureMaxPill, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Text style={styles.configureMaxText}>
              {isZh ? '录入 1RM ›' : 'Set 1RM ›'}
            </Text>
          </Pressable>
        )}
      </View>

      {strengthScore ? (
        <View style={styles.strengthScoreStrip}>
          <View style={styles.scoreBadge}>
            <Text style={styles.scoreBadgeLabel}>DOTS</Text>
            <Text style={styles.scoreBadgeValue}>{strengthScore.dots.toFixed(1)}</Text>
          </View>
          <View style={styles.scoreBadge}>
            <Text style={styles.scoreBadgeLabel}>IPF GL</Text>
            <Text style={styles.scoreBadgeValue}>{strengthScore.ipfGl.toFixed(1)}</Text>
          </View>
          <View style={styles.scoreBadge}>
            <Text style={styles.scoreBadgeLabel}>{isZh ? '体重比' : 'Rel'}</Text>
            <Text style={styles.scoreBadgeValue}>{`${strengthScore.relativeRatio.toFixed(2)}×`}</Text>
          </View>
          <Pressable
            onPress={handleToggleAthleteSex}
            style={({ pressed }) => [styles.sexTogglePill, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '切换 DOTS/IPF 性别公式' : 'Toggle DOTS/IPF sex formula'}
          >
            <Text style={styles.sexToggleText}>
              {athleteSex === 'male' ? (isZh ? '男' : 'M') : (isZh ? '女' : 'F')}
            </Text>
            <Svg width={11} height={11} viewBox="0 0 16 16" fill="none">
              {athleteSex === 'male' ? (
                <>
                  <Circle cx={6.6} cy={9.4} r={3.8} stroke={theme.primary} strokeWidth={1.85} />
                  <Path
                    d="M9.4 6.6L13.5 2.5M10.2 2.5H13.5V5.8"
                    stroke={theme.primary}
                    strokeWidth={1.85}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              ) : (
                <>
                  <Circle cx={8} cy={6.2} r={3.8} stroke={theme.primary} strokeWidth={1.85} />
                  <Path
                    d="M8 10V14.5M5.8 12.6H10.2"
                    stroke={theme.primary}
                    strokeWidth={1.85}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              )}
            </Svg>
          </Pressable>
        </View>
      ) : null}

      {/* Interactive Bezier 1RM trend LineChart or borderless tonal placeholder */}
      {selectedTrendChartData.length === 0 ? (
        <View style={styles.trendEmptyBox}>
          <View style={styles.trendEmptyHeader}>
            <Text style={styles.trendEmptyTitle} numberOfLines={1}>
              {isZh
                ? `${LIFT_NAMES[selectedLift].zh} 1RM 走势`
                : `${LIFT_NAMES[selectedLift].en} 1RM Trend`}
            </Text>
            <View style={styles.noDataBadge}>
              <Text style={styles.noDataBadgeText} numberOfLines={1}>
                {t('chart.noData')}
              </Text>
            </View>
          </View>
          <Text style={styles.trendEmptyMessage}>
            {isZh
              ? '完成含主项 RPE 的训练组后，自动绘制 1RM 走势曲线。'
              : 'Log main-lift sets with RPE to plot your 1RM trend.'}
          </Text>
        </View>
      ) : (
        <View style={styles.sparklineWrap}>
          <LineChart
            title={
              isZh
                ? `${LIFT_NAMES[selectedLift].zh} 1RM 走势`
                : `${LIFT_NAMES[selectedLift].en} 1RM Trend`
            }
            data={selectedTrendChartData}
            color={selectedLiftColor}
            height={128}
            unit="kg"
          />
        </View>
      )}

      {/* Sliding full-pill SegmentedSlider for Squat / Bench / Deadlift */}
      <SegmentedSlider
        options={liftSegmentOptions}
        value={selectedLift}
        onChange={handleSelectLift}
        testID="big3-lift-slider"
      />

      {/* Recessed Plate Well + quick +/-2.5kg controls */}
      <View style={styles.plateSection}>
        <BarbellPlateVisualizer
          variant="well"
          weightKg={previewWeight}
          title={isZh ? '实时 IPF 杠铃配片' : 'Live IPF Plate Load'}
          subtitle={offsetSubtitle}
          accentColor={selectedLiftColor}
          compact
          isZh={isZh}
        />

        <View style={styles.offsetRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isZh ? '减少 2.5 kg' : 'Decrease by 2.5 kg'}
            onPress={() => handleAdjustWeightOffset(-2.5)}
            style={({ pressed }) => [styles.offsetButton, pressed && styles.pressed]}
          >
            <Text style={styles.offsetText}>-2.5 kg</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: resetOffsetDisabled }}
            accessibilityLabel={isZh ? '重置重量偏移' : 'Reset weight offset'}
            disabled={resetOffsetDisabled}
            onPress={handleResetWeightOffset}
            style={({ pressed }) => [
              styles.offsetButton,
              resetOffsetDisabled ? styles.offsetButtonDisabled : styles.offsetButtonPrimary,
              pressed && !resetOffsetDisabled && styles.pressed,
            ]}
          >
            <Text
              style={[
                styles.offsetText,
                { color: resetOffsetDisabled ? theme.disabledText : theme.primary },
              ]}
            >
              {isZh ? '重置' : 'Reset'}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isZh ? '增加 2.5 kg' : 'Increase by 2.5 kg'}
            onPress={() => handleAdjustWeightOffset(2.5)}
            style={({ pressed }) => [styles.offsetButton, pressed && styles.pressed]}
          >
            <Text style={styles.offsetText}>+2.5 kg</Text>
          </Pressable>
        </View>
      </View>
    </GeminiGlassCard>
  );

  const recentWorkoutNode = (
    <>
      <SectionHeader title={t('home.recentWorkout')} subtitle={t('home.latestCompletedSession')} />
      <Card style={styles.card} variant="glass">
        {lastWorkout ? (
          <View style={styles.summaryGrid}>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryLabel} numberOfLines={1}>
                {t('common.date')}
              </Text>
              <Text
                style={styles.summaryValue}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.78}
              >
                {formatCompactDate(lastWorkout.date)}
              </Text>
            </View>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryLabel} numberOfLines={1}>
                {t('common.duration')}
              </Text>
              <Text
                style={styles.summaryValue}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.78}
              >
                {formatDuration(lastWorkout.durationSeconds)}
              </Text>
            </View>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryLabel} numberOfLines={1}>
                {t('common.volume')}
              </Text>
              <Text
                style={styles.summaryValue}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.78}
              >
                {formatVolume(lastWorkout.totalVolume)}
              </Text>
            </View>
          </View>
        ) : (
          <Text style={styles.emptyText}>{t('common.noWorkouts')}</Text>
        )}
      </Card>
    </>
  );

  const todayNutritionNode = (
    <TodayNutritionCard
      db={db}
      todayDate={todayLocalDate}
      initialEntry={todayNutrition}
      recentEntries={recentNutrition}
      profile={profile}
      latestBodyweightKg={latestBodyweight?.bodyweight ?? null}
      weeklyTrainingContext={weeklyTrainingContext}
      adaptiveTdee={adaptiveTdee}
      isZh={isZh}
      onEntrySaved={handleNutritionSaved}
      onProfileUpdated={handleProfileUpdated}
    />
  );

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={[
              styles.content,
              {
                paddingHorizontal: isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg,
                paddingBottom:
                  (isDesktop ? spacing.xxxl : spacing.dockBottomInset + 28) + insets.bottom,
              },
              isWideLayout && styles.desktopContent,
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {isWideLayout ? (
              <View style={styles.desktopContainer}>
                <View style={styles.desktopGrid}>
                  <View style={styles.desktopLeftCol}>
                    {cloudSyncBannerNode}
                    {topMetaBarNode}
                    {todayHeroCardNode}
                    {todayNutritionNode}
                    {vbtSpotlightNode}
                    {recentWorkoutNode}
                  </View>
                  <View style={styles.desktopRightCol}>
                    {big3StrengthCardNode}
                    {isTablet ? unifiedToolsNode : null}
                  </View>
                </View>
              </View>
            ) : (
              <>
                {cloudSyncBannerNode}
                {topMetaBarNode}
                {todayHeroCardNode}
                {todayNutritionNode}
                {vbtSpotlightNode}
                {big3StrengthCardNode}
                {recentWorkoutNode}
                {unifiedToolsNode}
              </>
            )}
          </ScrollView>
          {!isDesktop ? (
            <ScrollCollapseHeader title={isZh ? '今日训练' : 'Today'} scrollY={scrollY} />
          ) : null}
        </SafeAreaView>
      </ScreenTransition>

      <ProgramDayPreviewModal
        visible={showTodayPreview}
        db={db}
        programDayId={todayProgramDay?.id ?? null}
        weekNumber={cycle?.currentWeek ?? null}
        dayNumber={cycle?.currentDay ?? null}
        dayTitle={todayProgramDay?.title ?? null}
        scheduledDate={todayProgramDay?.scheduledDate ?? null}
        onClose={() => setShowTodayPreview(false)}
        onStartWorkout={() => void handleStartProgramWorkout()}
      />
    </GeminiBackdrop>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>, isDark: boolean) =>
  StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: 'transparent',
    },
    scrollView: {
      flex: 1,
      backgroundColor: 'transparent',
    },
    content: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 28,
      gap: spacing.md,
    },
    desktopContent: {
      paddingTop: spacing.md,
    },
    desktopContainer: {
      maxWidth: 1200,
      width: '100%',
      alignSelf: 'center',
    },
    desktopGrid: {
      flexDirection: 'row',
      gap: spacing.lg,
      alignItems: 'flex-start',
    },
    desktopLeftCol: {
      flex: 1.05,
      minWidth: 0,
      gap: spacing.md,
    },
    desktopRightCol: {
      flex: 0.95,
      minWidth: 0,
      gap: spacing.md,
    },
    loadingContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
    },
    loadingText: {
      ...typography.subhead,
      color: theme.textSecondary,
    },
    topMetaBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: 2,
      marginBottom: -4,
    },
    eyebrow: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textSecondary,
      flexShrink: 1,
      minWidth: 0,
    },
    offlineInline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    topMetaRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      flexShrink: 0,
    },
    settingsIconBtn: {
      width: 34,
      height: 34,
      borderRadius: radius.full,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 3 },
      shadowOpacity: 1,
      shadowRadius: 8,
      elevation: 1,
    },
    offlineDot: {
      width: 7,
      height: 7,
      borderRadius: radius.full,
      backgroundColor: theme.success,
    },
    offlineText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    vbtSpotlightRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    vbtIconTile: {
      width: 38,
      height: 38,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    vbtCopy: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    vbtTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    vbtTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
      flexShrink: 1,
    },
    vbtBadgePill: {
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: 6,
      paddingVertical: 1,
      flexShrink: 0,
    },
    vbtBadgeText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      color: theme.primary,
      letterSpacing: 0.3,
    },
    vbtSubtitle: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '400',
      fontVariant: ['tabular-nums'],
    },
    vbtCtaPill: {
      borderRadius: radius.sm,
      backgroundColor: theme.primary,
      paddingHorizontal: 12,
      paddingVertical: 7,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    vbtCtaText: {
      ...typography.caption,
      color: theme.primaryText,
      fontWeight: '600',
    },
    todayHeroCard: {
      borderRadius: radius.xl,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md + 2,
      paddingVertical: spacing.md + 2,
      gap: 12,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 1,
      shadowRadius: 24,
      elevation: 2,
    },
    heroCardMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    phaseRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flexShrink: 1,
      minWidth: 0,
    },
    weekDayPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 3.5,
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    liveDot: {
      width: 7,
      height: 7,
      borderRadius: radius.full,
      backgroundColor: theme.accent,
    },
    weekDayPillText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '500',
      letterSpacing: 0.2,
    },
    phaseText: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '400',
    },
    planActionLink: {
      paddingVertical: 4,
      paddingHorizontal: 2,
      flexShrink: 0,
    },
    planActionLinkText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '600',
    },
    heroTitle: {
      fontSize: 20,
      lineHeight: 27,
      fontWeight: '700',
      letterSpacing: -0.35,
      color: theme.textPrimary,
    },
    heroTitleWide: {
      fontSize: 22,
      lineHeight: 29,
    },
    heroSubtitle: {
      ...typography.subhead,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 20,
      marginTop: -4,
    },
    heroStatsStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 4,
    },
    heroStatCell: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
      minWidth: 0,
    },
    heroStatDivider: {
      width: StyleSheet.hairlineWidth,
      height: 26,
      backgroundColor: theme.borderLight,
    },
    heroStatLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '400',
    },
    heroStatValue: {
      fontSize: 15,
      lineHeight: 20,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    setupPromptInline: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
    },
    heroActionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 2,
    },
    slideActionFlex: {
      flex: 1,
    },
    restPillButton: {
      height: 54,
      minHeight: 54,
      paddingVertical: 0,
      paddingHorizontal: 16,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
    },
    restPillText: {
      ...typography.subhead,
      fontSize: 14,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    discardPillButton: {
      backgroundColor: theme.dangerSoft,
      borderColor: theme.dangerBorder,
    },
    discardPillText: {
      ...typography.subhead,
      fontSize: 14,
      color: theme.danger,
      fontWeight: '500',
    },
    sectionBlock: {
      marginBottom: 0,
    },
    syncBannerRow: {
      gap: spacing.sm,
    },
    syncBannerCopy: {
      gap: 2,
    },
    syncBannerTitle: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    syncBannerSubtitle: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    syncBannerActions: {
      flexDirection: 'row',
      gap: spacing.sm,
      justifyContent: 'flex-end',
    },
    strengthContent: {
      gap: spacing.sm + 2,
    },
    strengthHeaderRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    strengthHeaderLeft: {
      flex: 1,
      minWidth: 0,
    },
    strengthLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '500',
      letterSpacing: 0.2,
    },
    strengthValueRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 2,
    },
    strengthHeroValue: {
      fontSize: 30,
      lineHeight: 36,
      fontWeight: '700',
      letterSpacing: -0.8,
      fontVariant: ['tabular-nums'],
    },
    strengthHeroValueEmpty: {
      fontSize: 18,
      lineHeight: 24,
      fontWeight: '600',
      letterSpacing: -0.2,
    },
    trendPill: {
      borderRadius: radius.xs,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    trendText: {
      fontSize: 12,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    sbdTotalPill: {
      alignSelf: 'flex-start',
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    sbdTotalText: {
      fontSize: 12,
      color: theme.textSecondary,
      fontWeight: '400',
      fontVariant: ['tabular-nums'],
    },
    sbdTotalValue: {
      color: theme.textPrimary,
      fontWeight: '600',
    },
    strengthScoreStrip: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: 6,
      marginTop: -2,
    },
    scoreBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: 9,
      paddingVertical: 4,
    },
    scoreBadgeLabel: {
      fontSize: 11,
      fontWeight: '500',
      color: theme.textTertiary,
    },
    scoreBadgeValue: {
      fontSize: 12,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    sexTogglePill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 3,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: 9,
      paddingVertical: 4,
    },
    sexToggleText: {
      fontSize: 11,
      lineHeight: 14,
      fontWeight: '500',
      color: theme.primary,
    },
    configureMaxPill: {
      alignSelf: 'flex-start',
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    configureMaxText: {
      fontSize: 12,
      color: theme.primary,
      fontWeight: '600',
    },
    sparklineWrap: {
      marginBottom: -spacing.xs,
    },
    trendEmptyBox: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.md,
      padding: spacing.md,
      gap: spacing.xs,
    },
    trendEmptyHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    trendEmptyTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
      flex: 1,
      minWidth: 0,
    },
    noDataBadge: {
      borderRadius: radius.xs,
      backgroundColor: theme.surface,
      paddingHorizontal: 8,
      paddingVertical: 3,
      flexShrink: 0,
    },
    noDataBadgeText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    trendEmptyMessage: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    plateSection: {
      gap: spacing.xs + 2,
    },
    offsetRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    offsetButton: {
      flex: 1,
      minHeight: 36,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.borderLight,
      backgroundColor: theme.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 8,
    },
    offsetButtonPrimary: {
      backgroundColor: theme.primarySoft,
      borderColor: theme.primaryBorder,
    },
    offsetButtonDisabled: {
      backgroundColor: theme.disabledBg,
      borderColor: theme.disabledBorder,
      opacity: 0.78,
    },
    offsetText: {
      fontSize: 12,
      fontWeight: '500',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    setupPromptBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      minHeight: 48,
      borderRadius: radius.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    setupPromptText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
      flex: 1,
    },
    setupPromptAction: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '600',
    },
    quickGrid: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    quickPressWrap: {
      flex: 1,
      minWidth: 0,
    },
    quickCardFlex: {
      flex: 1,
    },
    pressed: {
      opacity: 0.85,
      transform: [{ scale: 0.99 }],
    },
    quickCardInner: {
      gap: spacing.xs + 2,
    },
    quickHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 2,
    },
    toolTileInner: {
      gap: 4,
    },
    toolIconBadge: {
      width: 30,
      height: 30,
      borderRadius: radius.sm,
      alignItems: 'center',
      justifyContent: 'center',
    },
    recoveryPulseDot: {
      width: 10,
      height: 10,
      borderRadius: radius.full,
    },
    quickArrow: {
      fontSize: 14,
      fontWeight: '500',
      color: theme.textTertiary,
    },
    toolTileTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    toolTileSubtitle: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 16,
    },
    card: {
      marginBottom: spacing.xs,
    },
    emptyText: {
      ...typography.body,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    summaryGrid: {
      flexDirection: 'row',
      gap: spacing.sm,
      minWidth: 0,
    },
    summaryItem: {
      flex: 1,
      minWidth: 0,
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.sm,
      paddingHorizontal: 10,
      paddingVertical: 12,
    },
    summaryLabel: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      marginBottom: spacing.xs,
    },
    summaryValue: {
      ...typography.callout,
      color: theme.textPrimary,
      fontWeight: '700',
      fontSize: 15,
      lineHeight: 20,
      fontVariant: ['tabular-nums'],
      flexShrink: 1,
    },
  });
