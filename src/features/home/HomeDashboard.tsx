import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import Svg, { Path } from 'react-native-svg';

import { useColorScheme } from '@/components/useColorScheme';
import i18n from '@/src/i18n';
import { LineChart } from '@/src/components/charts/LineChart';
import {
  AnimatedSheet,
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
  TextField,
} from '@/src/components/ui';
import {
  BarbellPlateVisualizer,
  type EquipmentVisualizerMode,
} from '@/src/components/workout/BarbellPlateVisualizer';
import { ProgramDayPreviewModal } from '@/src/components/workout/ProgramDayPreviewModal';
import type {
  BodyweightEntry,
  CurrentCycle,
  NutritionEntry,
  ProgramDay,
  WorkoutSession,
} from '@/src/domain/types';
import { useDatabase } from '@/src/hooks/useDatabase';
import {
  addNutritionEntry,
  deleteWorkoutSession,
  getCurrentE1rmForLift,
  getE1RMHistory,
  getLatestBodyweight,
  getMaxes,
  getNutritionByDate,
  getRecentWorkouts,
  getWorkoutSession,
  updateNutritionEntry,
} from '@/src/repositories';
import {
  getCurrentCycle,
  getProgramDayByWeekDay,
  getRestDayByDate,
  markDateAsRestDayAndShift,
  removeRestDay,
  type RestDayEntry,
} from '@/src/repositories/programRepository';
import { isAIConfigured, requestNutritionTags } from '@/src/services/aiService';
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
import { formatLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';
import { commonFoods } from '@/src/data/foodDatabase';

type BigLiftKey = 'squat' | 'bench' | 'deadlift';

interface LiftTrendPoint {
  date: string;
  e1rm: number;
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

export function HomeDashboard() {
  const { t } = useTranslation();
  const isZh = i18n.language.startsWith('zh');
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const startWorkoutFromProgram = useActiveWorkoutStore((state) => state.startWorkoutFromProgram);
  const startWorkout = useActiveWorkoutStore((state) => state.startWorkout);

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
  const [nutritionNotes, setNutritionNotes] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [isSavingNutrition, setIsSavingNutrition] = useState(false);
  const [aiTags, setAiTags] = useState<string[]>([]);

  const [selectedFoods, setSelectedFoods] = useState<string[]>([]);
  const [foodSearch, setFoodSearch] = useState('');
  const [foodQuantities, setFoodQuantities] = useState<Record<string, number>>({});
  const [showFoodList, setShowFoodList] = useState(false);
  const [nutritionExpanded, setNutritionExpanded] = useState(false);

  useEffect(() => {
    setWeightOffset(0);
  }, [selectedLift]);

  const todayLabel = useMemo(() => {
    const formatted = new Intl.DateTimeFormat(i18n.language, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    }).format(new Date());
    if (isZh) {
      return formatted.replace(/(\d+月\d+日)(星期|周)/, '$1 $2');
    }
    return formatted;
  }, [isZh]);

  const loadDashboard = useCallback(async (silent = false) => {
    if (!db) return;

    if (!silent) {
      setIsLoading(true);
    }
    try {
      const todayStr = new Date().toISOString().slice(0, 10);
      const todayLocal = formatLocalDate(new Date());
      const [
        workouts,
        bodyweight,
        nutrition,
        sqCur,
        bnCur,
        dlCur,
        savedMaxes,
        sqHist,
        bnHist,
        dlHist,
        activeCycle,
        restDay,
      ] = await Promise.all([
        getRecentWorkouts(db, 1),
        getLatestBodyweight(db),
        getNutritionByDate(db, todayStr),
        getCurrentE1rmForLift(db, 'squat'),
        getCurrentE1rmForLift(db, 'bench'),
        getCurrentE1rmForLift(db, 'deadlift'),
        getMaxes(db),
        getE1RMHistory(db, 'squat', 8),
        getE1RMHistory(db, 'bench', 8),
        getE1RMHistory(db, 'deadlift', 8),
        getCurrentCycle(db),
        getRestDayByDate(db, todayLocal),
      ]);

      setTodayRestDay(restDay);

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
            setTodayPlanStats(
              statsRow && statsRow.exercise_count > 0
                ? { exerciseCount: statsRow.exercise_count, setCount: statsRow.set_count }
                : null,
            );
          } catch {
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
      if (nutrition) {
        setNutritionNotes(nutrition.notes ?? '');
        setSelectedTags(nutrition.statusTags);
        setAiTags(nutrition.aiTags ?? []);
      }

      const activeSession = await useActiveWorkoutStore.getState().hydrateActiveWorkout(db);
      setActiveUnfinishedSession(activeSession);
    } finally {
      setIsLoading(false);
    }
  }, [db]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => subscribeToSyncStatus(() => setCloudSyncStatus(getLocalSyncStatus())), []);

  useFocusEffect(
    useCallback(() => {
      if (!db) return;
      void loadDashboard(true);
    }, [db, loadDashboard]),
  );

  const NUTRITION_STATUS_OPTIONS = ['偏少', '正常', '偏多', '高蛋白', '外食多', '饮酒', '不规律'];

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]));
  };

  const filteredFoods = foodSearch
    ? commonFoods.filter(
        (f) =>
          f.nameEn.toLowerCase().includes(foodSearch.toLowerCase()) ||
          f.nameZh.includes(foodSearch) ||
          f.category.toLowerCase().includes(foodSearch.toLowerCase()),
      )
    : commonFoods;

  const addFood = (foodId: string) => {
    setSelectedFoods((prev) => (prev.includes(foodId) ? prev : [...prev, foodId]));
    setFoodQuantities((prev) => ({ ...prev, [foodId]: prev[foodId] ?? 1 }));
    setFoodSearch('');
    setShowFoodList(false);
  };

  const removeFood = (foodId: string) => {
    setSelectedFoods((prev) => prev.filter((f) => f !== foodId));
  };

  const setFoodQty = (foodId: string, qty: number) => {
    setFoodQuantities((prev) => ({ ...prev, [foodId]: Math.max(0.5, qty) }));
  };

  const foodTotals = useMemo(() => {
    let cal = 0;
    let p = 0;
    let c = 0;
    let f = 0;
    for (const id of selectedFoods) {
      const food = commonFoods.find((item) => item.id === id);
      if (!food) continue;
      const qty = foodQuantities[id] ?? 1;
      cal += food.calories * qty;
      p += food.protein * qty;
      c += food.carbs * qty;
      f += food.fat * qty;
    }
    return {
      calories: Math.round(cal),
      protein: Math.round(p),
      carbs: Math.round(c),
      fat: Math.round(f),
    };
  }, [selectedFoods, foodQuantities]);

  const handleSaveNutrition = async () => {
    if (!db) return;

    setIsSavingNutrition(true);
    const todayStr = new Date().toISOString().slice(0, 10);

    if (todayNutrition) {
      await updateNutritionEntry(db, todayNutrition.id, { statusTags: selectedTags, notes: nutritionNotes });
    } else {
      await addNutritionEntry(db, { date: todayStr, statusTags: selectedTags, notes: nutritionNotes });
    }

    if (isAIConfigured() && nutritionNotes.length > 0) {
      try {
        const res = await requestNutritionTags({
          notes: nutritionNotes,
          statusTags: selectedTags,
          bodyweight: latestBodyweight?.bodyweight,
        });
        setAiTags(res.data.tags);
        const updated = await getNutritionByDate(db, todayStr);
        if (updated) await updateNutritionEntry(db, updated.id, { aiTags: res.data.tags });
      } catch {
        /* AI optional */
      }
    }

    await loadDashboard();
    setIsSavingNutrition(false);
  };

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
          ? `今日已完成训练，累计吨位 ${volumeText}，注意补水与恢复。`
          : `距离上次训练已过 ${daysAgo} 天（上次吨位 ${volumeText}），状态正好适合开练。`;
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

  const offsetSubtitle =
    weightOffset !== 0
      ? `${weightOffset > 0 ? '+' : ''}${formatKg(weightOffset)}kg`
      : baseWeight == null
        ? isZh
          ? '试算示例'
          : 'Preview'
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

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="tab">
        <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={[
              styles.content,
              { paddingBottom: spacing.dockBottomInset + 28 + insets.bottom },
            ]}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {/* Cloud Sync Banner */}
            {Platform.OS === 'web' &&
              !syncBannerDismissed &&
              (cloudSyncStatus.state === 'remote-update' ||
                cloudSyncStatus.state === 'conflict' ||
                cloudSyncStatus.state === 'needs-choice') && (
                <View style={{ paddingTop: insets.top + spacing.xs }}>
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
              )}

            {/* Open Editorial Hero Header directly on GeminiBackdrop canvas */}
            <View
              style={[
                styles.heroEditorial,
                {
                  paddingTop:
                    Platform.OS === 'web' &&
                    !syncBannerDismissed &&
                    (cloudSyncStatus.state === 'remote-update' ||
                      cloudSyncStatus.state === 'conflict' ||
                      cloudSyncStatus.state === 'needs-choice')
                      ? spacing.xs
                      : insets.top + spacing.sm,
                },
              ]}
            >
              <View style={styles.headerRow}>
                <Text style={styles.eyebrow} numberOfLines={1}>
                  {todayLabel}
                </Text>
                <View style={[styles.offlinePill, webSoftTileShadow]}>
                  <View style={styles.offlineDot} />
                  <Text style={styles.offlineText}>{t('common.offlineReady')}</Text>
                </View>
              </View>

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
                  <Pressable
                    onPress={() => router.push('/(tabs)/program' as Href)}
                    style={({ pressed }) => [styles.phaseLink, pressed && styles.pressed]}
                    accessibilityRole="button"
                  >
                    <Text style={styles.phaseText} numberOfLines={1}>
                      {formatPhaseLabel(cycle.currentPhase, isZh)}
                      {isZh ? ' · 课表 ›' : ' · Plan ›'}
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={() => router.push('/(tabs)/program' as Href)}
                    style={({ pressed }) => [styles.phaseLink, pressed && styles.pressed]}
                    accessibilityRole="button"
                  >
                    <Text style={styles.phaseText}>
                      {isZh ? '选择训练计划 ›' : 'Choose Plan ›'}
                    </Text>
                  </Pressable>
                )}
              </View>

              <Text style={styles.heroTitle}>{heroTitle}</Text>
              <Text style={styles.heroSubtitle}>{heroFocusLine}</Text>
            </View>

            {/* Standalone 28px Sculpted Plate Island */}
            {!isRestDayActive &&
            todayTopLift?.equipmentMode &&
            todayTopLift.targetLoad &&
            todayTopLift.targetLoad > 0 ? (
              <BarbellPlateVisualizer
                variant="island"
                weightKg={todayTopLift.targetLoad}
                equipment={todayTopLift.equipmentMode}
                title={
                  isZh
                    ? `${todayTopLift.nameZh || todayTopLift.nameEn} · 顶组配重`
                    : `${todayTopLift.nameEn || todayTopLift.nameZh} · Top Load`
                }
                subtitle={todayTopLift.targetRpe ? `RPE ${todayTopLift.targetRpe}` : undefined}
                accentColor={theme.primary}
                compact
                isZh={isZh}
              />
            ) : null}

            {/* Asymmetric A3 Organic Bento Row */}
            {isRestDayActive ? (
              <View style={styles.bentoRow}>
                <Pressable
                  onPress={() => {
                    if (todayProgramDay) {
                      handleOpenTodayPreview();
                    } else {
                      triggerHapticSelection();
                      router.push('/(tabs)/program' as Href);
                    }
                  }}
                  style={({ pressed }) => [
                    styles.bentoLeftIsland,
                    webCardShadow,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                >
                  <View style={styles.bentoRingRow}>
                    <ProgressRing
                      progress={1}
                      size={50}
                      strokeWidth={4.5}
                      color={theme.success}
                      trackColor={theme.surfaceMuted}
                    />
                    <View style={styles.bentoLeftText}>
                      <Text style={styles.bentoLabel} numberOfLines={1}>
                        {isZh ? '下一训练日' : 'Next Session'}
                      </Text>
                      <Text style={styles.bentoBigValue} numberOfLines={1}>
                        {todayProgramDay?.scheduledDate
                          ? todayProgramDay.scheduledDate.slice(5)
                          : cycle
                            ? `W${cycle.currentWeek}D${cycle.currentDay}`
                            : '—'}
                      </Text>
                      <Text style={styles.bentoActionLink} numberOfLines={1}>
                        {isZh ? '查看顺延课表 ›' : 'Preview next ›'}
                      </Text>
                    </View>
                  </View>
                </Pressable>

                <View style={styles.bentoRightStack}>
                  <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                    <Text style={styles.bentoLabel} numberOfLines={1}>
                      {isZh ? '三大项总计' : 'SBD Total'}
                    </Text>
                    <Text style={[styles.bentoTileValue, { color: theme.primary }]} numberOfLines={1}>
                      {sbdTotal != null ? `${sbdTotal} kg` : '—'}
                    </Text>
                  </View>
                  <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                    <Text style={styles.bentoLabel} numberOfLines={1}>
                      {isZh ? '当前体重' : 'Bodyweight'}
                    </Text>
                    <Text style={styles.bentoTileValue} numberOfLines={1}>
                      {latestBodyweight ? `${latestBodyweight.bodyweight} kg` : '—'}
                    </Text>
                  </View>
                </View>
              </View>
            ) : todayProgramDay ? (
              <View style={styles.bentoRow}>
                <Pressable
                  onPress={handleOpenTodayPreview}
                  style={({ pressed }) => [
                    styles.bentoLeftIsland,
                    webCardShadow,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                >
                  <View style={styles.bentoRingRow}>
                    <ProgressRing
                      progress={0.65}
                      size={50}
                      strokeWidth={4.5}
                      color={theme.primary}
                      trackColor={theme.surfaceMuted}
                    >
                      <Text style={styles.ringCenterText}>
                        {todayPlanStats ? String(todayPlanStats.exerciseCount) : '—'}
                      </Text>
                    </ProgressRing>
                    <View style={styles.bentoLeftText}>
                      <Text style={styles.bentoLabel} numberOfLines={1}>
                        {isZh ? '今日课量' : 'Today Volume'}
                      </Text>
                      <Text style={styles.bentoBigValue} numberOfLines={1}>
                        {todayPlanStats
                          ? isZh
                            ? `${todayPlanStats.exerciseCount}项 · ${todayPlanStats.setCount}组`
                            : `${todayPlanStats.exerciseCount}ex · ${todayPlanStats.setCount}s`
                          : '—'}
                      </Text>
                      <Text style={styles.bentoActionLink} numberOfLines={1}>
                        {isZh ? '查看课表 ›' : 'Preview plan ›'}
                      </Text>
                    </View>
                  </View>
                </Pressable>

                <View style={styles.bentoRightStack}>
                  <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                    <Text style={styles.bentoLabel} numberOfLines={1}>
                      {isZh ? '预计时长' : 'Duration'}
                    </Text>
                    <Text style={styles.bentoTileValue} numberOfLines={1}>
                      {todayProgramDay.estimatedDuration
                        ? isZh
                          ? `${todayProgramDay.estimatedDuration} 分`
                          : `${todayProgramDay.estimatedDuration} min`
                        : isZh
                          ? '55 分'
                          : '55 min'}
                    </Text>
                  </View>
                  <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                    <Text style={styles.bentoLabel} numberOfLines={1}>
                      {isZh ? '当前体重' : 'Bodyweight'}
                    </Text>
                    <Text style={styles.bentoTileValue} numberOfLines={1}>
                      {latestBodyweight ? `${latestBodyweight.bodyweight} kg` : '—'}
                    </Text>
                  </View>
                </View>
              </View>
            ) : hasAnyHeroMetric ? (
              <View style={styles.bentoRow}>
                <Pressable
                  onPress={() => {
                    triggerHapticSelection();
                    router.push('/(tabs)/settings' as Href);
                  }}
                  style={({ pressed }) => [
                    styles.bentoLeftIsland,
                    webCardShadow,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                >
                  <View style={styles.bentoRingRow}>
                    <ProgressRing
                      progress={sbdTotal != null ? 0.72 : 0.35}
                      size={50}
                      strokeWidth={4.5}
                      color={theme.primary}
                      trackColor={theme.surfaceMuted}
                    />
                    <View style={styles.bentoLeftText}>
                      <Text style={styles.bentoLabel} numberOfLines={1}>
                        {isZh ? '三大项总计' : 'SBD Total'}
                      </Text>
                      <Text style={styles.bentoBigValue} numberOfLines={1}>
                        {sbdTotal != null ? `${sbdTotal} kg` : '—'}
                      </Text>
                      <Text style={styles.bentoActionLink} numberOfLines={1}>
                        {isZh ? '管理 1RM ›' : 'Manage 1RM ›'}
                      </Text>
                    </View>
                  </View>
                </Pressable>

                <View style={styles.bentoRightStack}>
                  <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                    <Text style={styles.bentoLabel} numberOfLines={1}>
                      {isZh ? '最近吨位' : 'Last Volume'}
                    </Text>
                    <Text style={styles.bentoTileValue} numberOfLines={1}>
                      {lastWorkout?.totalVolume ? `${Math.round(lastWorkout.totalVolume)} kg` : '—'}
                    </Text>
                  </View>
                  <View style={[styles.bentoSmallTile, webSoftTileShadow]}>
                    <Text style={styles.bentoLabel} numberOfLines={1}>
                      {isZh ? '当前体重' : 'Bodyweight'}
                    </Text>
                    <Text style={styles.bentoTileValue} numberOfLines={1}>
                      {latestBodyweight ? `${latestBodyweight.bodyweight} kg` : '—'}
                    </Text>
                  </View>
                </View>
              </View>
            ) : (
              <Pressable
                onPress={() => router.push('/(tabs)/settings' as Href)}
                style={({ pressed }) => [styles.setupPromptBanner, webSoftTileShadow, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <Text style={styles.setupPromptText} numberOfLines={1}>
                  {isZh ? '录入三大项 1RM，解锁实时配片' : 'Set Big-3 1RMs for live plate math'}
                </Text>
                <Text style={styles.setupPromptAction}>{isZh ? '去设置 ›' : 'Setup ›'}</Text>
              </Pressable>
            )}

            {/* Primary Slide-to-Start / Slide-to-Resume / Rest Day CTA Row */}
            {isRestDayActive ? (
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
                    webSoftTileShadow,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={t('home.restDay')}
                >
                  <Text style={styles.restPillText}>{t('home.restDay')}</Text>
                </Pressable>
              </View>
            )}

            {/* Clean 28px Floating Island: Big-3 1RM + Smooth Sparkline + SegmentedSlider + Plate Well */}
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
                            ? { backgroundColor: theme.successSoft, borderColor: theme.successBorder }
                            : { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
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
                          { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder },
                        ]}
                      >
                        <Text style={[styles.trendText, { color: theme.primary }]}>
                          {isZh ? '当前基准' : 'Baseline'}
                        </Text>
                      </View>
                    ) : null}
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

              {/* Interactive Bezier 1RM trend LineChart */}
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
                  emptyMessage={
                    isZh
                      ? '完成含主项 RPE 的训练组后，自动绘制 1RM 走势曲线。'
                      : 'Log main-lift sets with RPE to plot your 1RM trend.'
                  }
                />
              </View>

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
                    accessibilityLabel={isZh ? '减少 2.5 公斤' : 'Decrease by 2.5 kg'}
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
                    accessibilityLabel={isZh ? '增加 2.5 公斤' : 'Increase by 2.5 kg'}
                    onPress={() => handleAdjustWeightOffset(2.5)}
                    style={({ pressed }) => [styles.offsetButton, pressed && styles.pressed]}
                  >
                    <Text style={styles.offsetText}>+2.5 kg</Text>
                  </Pressable>
                </View>
              </View>
            </GeminiGlassCard>

            {/* Quick Links: AI Weekly Review & Recovery/Backup */}
            <View style={styles.quickGrid}>
              <Pressable
                onPress={() => router.push('/review')}
                style={({ pressed }) => [styles.quickPressWrap, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <GeminiGlassCard padding={spacing.md} style={styles.quickCardFlex} contentStyle={styles.quickCardInner}>
                  <View style={styles.quickHeaderRow}>
                    <View style={[styles.quickIconBadge, { backgroundColor: theme.primarySoft }]}>
                      <Svg width={16} height={16} viewBox="0 0 16 16" fill="none">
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
                    style={styles.quickLabel}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.85}
                  >
                    {t('home.weeklyReview')}
                  </Text>
                  <Text style={styles.quickCopy} numberOfLines={1}>
                    {t('home.aiTrainingRecap')}
                  </Text>
                </GeminiGlassCard>
              </Pressable>

              <Pressable
                onPress={() => router.push('/recovery?from=home' as Href)}
                style={({ pressed }) => [styles.quickPressWrap, pressed && styles.pressed]}
                accessibilityRole="button"
              >
                <GeminiGlassCard padding={spacing.md} style={styles.quickCardFlex} contentStyle={styles.quickCardInner}>
                  <View style={styles.quickHeaderRow}>
                    <View style={[styles.quickIconBadge, { backgroundColor: theme.successSoft }]}>
                      <View style={[styles.recoveryPulseDot, { backgroundColor: theme.success }]} />
                    </View>
                    <Text style={styles.quickArrow}>↗</Text>
                  </View>
                  <Text
                    style={styles.quickLabel}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.85}
                  >
                    {isZh ? '恢复与备份' : 'Recovery & Backup'}
                  </Text>
                  <Text style={styles.quickCopy} numberOfLines={1}>
                    {cycle
                      ? isZh
                        ? `第 ${cycle.currentWeek} 周 · 第 ${cycle.currentDay} 天 · ${formatPhaseLabel(cycle.currentPhase, isZh)}`
                        : `Week ${cycle.currentWeek} · Day ${cycle.currentDay} · ${formatPhaseLabel(cycle.currentPhase, isZh)}`
                      : isZh
                        ? '云端快照与状态保护'
                        : 'Cloud snapshots & data safety'}
                  </Text>
                </GeminiGlassCard>
              </Pressable>
            </View>

            {/* Recent Workout */}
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

            {/* Collapsible Today's Nutrition Capsule */}
            <Card style={styles.card} variant="glass" padding={spacing.md}>
              <Pressable
                onPress={() => setNutritionExpanded((prev) => !prev)}
                style={styles.nutritionCapsuleHeader}
                accessibilityRole="button"
              >
                <View style={styles.nutritionCapsuleLeft}>
                  <Text style={styles.nutritionCapsuleTitle}>{t('home.todaysNutrition')}</Text>
                  <Text style={styles.nutritionCapsuleSummary} numberOfLines={1}>
                    {foodTotals.calories > 0 || selectedTags.length > 0
                      ? `${foodTotals.calories} kcal · ${t('home.protein')} ${foodTotals.protein}g${
                          selectedTags.length > 0 ? ` · ${selectedTags.slice(0, 2).join(' / ')}` : ''
                        }`
                      : isZh
                        ? '点击记录今日饮食与身体状态标签'
                        : 'Tap to log meals, protein & status tags'}
                  </Text>
                </View>
                <View style={styles.nutritionTogglePill}>
                  <Text style={styles.nutritionToggleText}>
                    {nutritionExpanded ? (isZh ? '收起 ▴' : 'Hide ▴') : isZh ? '记录 ▾' : 'Log ▾'}
                  </Text>
                </View>
              </Pressable>

              {nutritionExpanded ? (
                <View style={styles.nutritionExpandedBody}>
                  <View style={styles.macroRow}>
                    <View style={styles.macroItem}>
                      <Text
                        style={styles.macroValue}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.75}
                      >
                        {foodTotals.calories}
                      </Text>
                      <Text style={styles.macroLabel} numberOfLines={1}>
                        {t('settingsExtras.kcal')}
                      </Text>
                    </View>
                    <View style={styles.macroItem}>
                      <Text
                        style={[styles.macroValue, { color: theme.primary }]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.75}
                      >
                        {`${foodTotals.protein}g`}
                      </Text>
                      <Text style={styles.macroLabel} numberOfLines={1}>
                        {t('home.protein')}
                      </Text>
                    </View>
                    <View style={styles.macroItem}>
                      <Text
                        style={[styles.macroValue, { color: theme.warning }]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.75}
                      >
                        {`${foodTotals.carbs}g`}
                      </Text>
                      <Text style={styles.macroLabel} numberOfLines={1}>
                        {t('home.carbs')}
                      </Text>
                    </View>
                    <View style={styles.macroItem}>
                      <Text
                        style={[styles.macroValue, { color: theme.danger }]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.75}
                      >
                        {`${foodTotals.fat}g`}
                      </Text>
                      <Text style={styles.macroLabel} numberOfLines={1}>
                        {t('home.fat')}
                      </Text>
                    </View>
                  </View>

                  {selectedFoods.length > 0 && (
                    <View style={styles.foodList}>
                      {selectedFoods.map((id) => {
                        const food = commonFoods.find((f) => f.id === id);
                        if (!food) return null;
                        const qty = foodQuantities[id] ?? 1;
                        return (
                          <View key={id} style={styles.foodRow}>
                            <Text style={styles.foodName}>
                              {food.nameZh} {food.serving}
                            </Text>
                            <View style={styles.foodQtyRow}>
                              <Pressable onPress={() => setFoodQty(id, qty - 0.5)} style={styles.qtyBtn}>
                                <Text style={styles.qtyBtnText}>−</Text>
                              </Pressable>
                              <Text style={styles.qtyValue}>{qty}</Text>
                              <Pressable onPress={() => setFoodQty(id, qty + 0.5)} style={styles.qtyBtn}>
                                <Text style={styles.qtyBtnText}>+</Text>
                              </Pressable>
                            </View>
                            <Text style={styles.foodKcal}>{Math.round(food.calories * qty)}kcal</Text>
                            <Pressable onPress={() => removeFood(id)} style={styles.foodRemove}>
                              <Text style={styles.foodRemoveText}>×</Text>
                            </Pressable>
                          </View>
                        );
                      })}
                    </View>
                  )}

                  <Pressable onPress={() => setShowFoodList(!showFoodList)} style={styles.addFoodBtn}>
                    <Text style={styles.addFoodText}>{t('home.addFood')}</Text>
                  </Pressable>

                  <Text style={styles.cardText}>{t('home.statusTags')}</Text>
                  <View style={styles.tagsRow}>
                    {NUTRITION_STATUS_OPTIONS.map((tag) => (
                      <Pressable
                        key={tag}
                        onPress={() => toggleTag(tag)}
                        style={[styles.tag, selectedTags.includes(tag) && styles.tagSelected]}
                      >
                        <Text style={[styles.tagText, selectedTags.includes(tag) && styles.tagTextSelected]}>{tag}</Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextField
                    label={t('common.notes')}
                    value={nutritionNotes}
                    onChangeText={setNutritionNotes}
                    placeholder={t('home.notesPlaceholder')}
                    multiline
                  />
                  {aiTags.length > 0 && (
                    <View style={styles.aiTagsRow}>
                      <Text style={styles.aiTagsLabel}>{t('home.aiTags')}</Text>
                      {aiTags.map((tag) => (
                        <Text key={tag} style={styles.aiTag}>
                          {tag}
                        </Text>
                      ))}
                    </View>
                  )}
                  <Button title={t('home.saveNutrition')} onPress={handleSaveNutrition} loading={isSavingNutrition} size="md" />
                </View>
              ) : null}
            </Card>
          </ScrollView>
          <ScrollCollapseHeader title={isZh ? '训练指挥中心' : 'Command Center'} scrollY={scrollY} />
        </SafeAreaView>
      </ScreenTransition>

      <AnimatedSheet
        visible={showFoodList}
        onClose={() => setShowFoodList(false)}
        maxHeight="86%"
        contentStyle={styles.sheetContainer}
      >
        <View style={styles.sheetHeader}>
          <Text style={styles.sheetTitle}>{isZh ? '添加食物' : 'Add Food'}</Text>
          <Pressable onPress={() => setShowFoodList(false)} style={styles.sheetDoneButton}>
            <Text style={styles.sheetDoneText}>{isZh ? '完成' : 'Done'}</Text>
          </Pressable>
        </View>
        <View style={styles.sheetSearchWrap}>
          <TextField
            label={t('home.searchFoods')}
            value={foodSearch}
            onChangeText={setFoodSearch}
            placeholder={t('home.foodSearchPlaceholder')}
          />
        </View>
        <ScrollView
          style={styles.sheetList}
          contentContainerStyle={[styles.sheetListContent, { paddingBottom: Math.max(insets.bottom, 20) + 12 }]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {filteredFoods.map((food) => (
            <Pressable key={food.id} onPress={() => addFood(food.id)} style={styles.foodPickerItem}>
              <View style={{ flex: 1 }}>
                <Text style={styles.foodPickerName}>
                  {food.nameZh} · {food.nameEn}
                </Text>
                <Text style={styles.foodPickerMeta}>
                  {food.serving} · {food.calories}kcal · P{food.protein} C{food.carbs} F{food.fat}
                </Text>
              </View>
              <Text style={styles.foodPickerAdd}>+</Text>
            </Pressable>
          ))}
        </ScrollView>
      </AnimatedSheet>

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
    heroEditorial: {
      gap: 6,
      paddingBottom: 2,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: 4,
    },
    eyebrow: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.textSecondary,
      flexShrink: 1,
      minWidth: 0,
    },
    offlinePill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      borderRadius: radius.full,
      paddingHorizontal: spacing.sm + 4,
      paddingVertical: 5,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 1,
      shadowRadius: 8,
      elevation: 1,
    },
    offlineDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: theme.success,
    },
    offlineText: {
      ...typography.caption,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    phaseRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginTop: 2,
    },
    weekDayPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 11,
      paddingVertical: 4,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    liveDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: theme.accent,
    },
    weekDayPillText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '800',
      letterSpacing: 0.2,
    },
    phaseLink: {
      paddingVertical: 4,
      paddingHorizontal: 2,
      flexShrink: 1,
      minWidth: 0,
    },
    phaseText: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    heroTitle: {
      fontSize: 23,
      lineHeight: 30,
      fontWeight: '800',
      letterSpacing: -0.4,
      color: theme.textPrimary,
      marginTop: 2,
    },
    heroSubtitle: {
      ...typography.subhead,
      color: theme.textSecondary,
      lineHeight: 20,
    },
    bentoRow: {
      flexDirection: 'row',
      gap: 10,
      alignItems: 'stretch',
    },
    bentoLeftIsland: {
      flex: 1.28,
      borderRadius: radius.bento,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: spacing.md,
      paddingVertical: 14,
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: 1,
      shadowRadius: 20,
      elevation: 2,
    },
    bentoRingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    ringCenterText: {
      fontSize: 13,
      fontWeight: '800',
      color: theme.primary,
      fontVariant: ['tabular-nums'],
    },
    bentoLeftText: {
      flex: 1,
      minWidth: 0,
      gap: 3,
      justifyContent: 'center',
    },
    bentoLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    bentoBigValue: {
      fontSize: 17,
      lineHeight: 22,
      fontWeight: '800',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    bentoActionLink: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '700',
      marginTop: 2,
    },
    bentoRightStack: {
      flex: 1,
      gap: 8,
      justifyContent: 'space-between',
    },
    bentoSmallTile: {
      flex: 1,
      borderRadius: radius.well,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 14,
      paddingVertical: 10,
      justifyContent: 'center',
      gap: 2,
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 12,
      elevation: 1,
    },
    bentoTileValue: {
      fontSize: 16,
      lineHeight: 21,
      fontWeight: '800',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    heroActionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    slideActionFlex: {
      flex: 1,
    },
    restPillButton: {
      height: 54,
      minHeight: 54,
      paddingVertical: 0,
      paddingHorizontal: 18,
      borderRadius: radius.full,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 1,
      shadowRadius: 12,
      elevation: 1,
    },
    restPillText: {
      ...typography.subhead,
      fontSize: 14,
      color: theme.textSecondary,
      fontWeight: '700',
    },
    discardPillButton: {
      backgroundColor: theme.dangerSoft,
      borderColor: theme.dangerBorder,
    },
    discardPillText: {
      ...typography.subhead,
      fontSize: 14,
      color: theme.danger,
      fontWeight: '700',
    },
    sectionBlock: {
      marginBottom: 2,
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
      fontWeight: '700',
    },
    syncBannerSubtitle: {
      ...typography.footnote,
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
      fontWeight: '700',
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
      fontWeight: '800',
      letterSpacing: -0.8,
      fontVariant: ['tabular-nums'],
    },
    strengthHeroValueEmpty: {
      fontSize: 18,
      lineHeight: 24,
      fontWeight: '700',
      letterSpacing: -0.2,
    },
    trendPill: {
      borderRadius: radius.full,
      borderWidth: 1,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    trendText: {
      fontSize: 12,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    sbdTotalPill: {
      alignSelf: 'flex-start',
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    sbdTotalText: {
      fontSize: 12,
      color: theme.textSecondary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    sbdTotalValue: {
      color: theme.textPrimary,
      fontWeight: '800',
    },
    configureMaxPill: {
      alignSelf: 'flex-start',
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    configureMaxText: {
      fontSize: 12,
      color: theme.primary,
      fontWeight: '700',
    },
    sparklineWrap: {
      marginBottom: -spacing.xs,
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
      borderRadius: radius.full,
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
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    setupPromptBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      minHeight: 48,
      borderRadius: radius.well,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm + 2,
      backgroundColor: theme.surface,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    setupPromptText: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '600',
      flex: 1,
    },
    setupPromptAction: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '700',
    },
    cardText: {
      ...typography.callout,
      color: theme.textSecondary,
      lineHeight: 20,
    },
    nutritionCapsuleHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      minHeight: 44,
    },
    nutritionCapsuleLeft: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    nutritionCapsuleTitle: {
      ...typography.headline,
      color: theme.textPrimary,
    },
    nutritionCapsuleSummary: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    nutritionTogglePill: {
      paddingHorizontal: spacing.md,
      paddingVertical: 6,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      minHeight: 34,
      justifyContent: 'center',
    },
    nutritionToggleText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '700',
    },
    nutritionExpandedBody: {
      marginTop: spacing.md,
      paddingTop: spacing.md,
      borderTopWidth: 1,
      borderTopColor: theme.divider,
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
    quickIconBadge: {
      width: 34,
      height: 34,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    recoveryPulseDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    quickArrow: {
      fontSize: 15,
      fontWeight: '600',
      color: theme.textTertiary,
    },
    quickLabel: {
      ...typography.headline,
      color: theme.textPrimary,
    },
    quickCopy: {
      ...typography.footnote,
      color: theme.textSecondary,
      lineHeight: 18,
    },
    card: {
      marginBottom: spacing.xs,
    },
    emptyText: {
      ...typography.body,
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
      borderRadius: radius.lg,
      paddingHorizontal: 10,
      paddingVertical: 12,
    },
    summaryLabel: {
      ...typography.caption,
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
    tagsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
      marginTop: spacing.xs,
      marginBottom: spacing.md,
    },
    tag: {
      minHeight: 40,
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    tagSelected: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    tagText: {
      ...typography.footnote,
      color: theme.textSecondary,
    },
    tagTextSelected: {
      color: theme.primaryText,
      fontWeight: '700',
    },
    aiTagsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
      marginBottom: spacing.md,
      alignItems: 'center',
    },
    aiTagsLabel: {
      ...typography.footnote,
      color: theme.textSecondary,
      marginRight: spacing.xs,
    },
    aiTag: {
      ...typography.footnote,
      color: theme.primary,
      backgroundColor: theme.primarySoft,
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
      borderRadius: radius.full,
      overflow: 'hidden',
    },
    macroRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      marginBottom: spacing.lg,
    },
    macroItem: {
      flex: 1,
      minWidth: 0,
      alignItems: 'center',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.lg,
      paddingHorizontal: 6,
      paddingVertical: 10,
    },
    macroValue: {
      ...typography.title3,
      color: theme.textPrimary,
      fontWeight: '800',
      fontSize: 17,
      lineHeight: 22,
      fontVariant: ['tabular-nums'],
    },
    macroLabel: {
      ...typography.caption,
      color: theme.textSecondary,
      marginTop: 2,
    },
    foodList: {
      gap: spacing.sm,
      marginBottom: spacing.md,
    },
    foodRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    foodName: {
      flex: 1,
      ...typography.subhead,
      color: theme.textPrimary,
    },
    foodQtyRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    qtyBtn: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
    qtyBtnText: {
      fontSize: 16,
      color: theme.primary,
      fontWeight: '700',
      lineHeight: 18,
    },
    qtyValue: {
      ...typography.subhead,
      color: theme.textPrimary,
      minWidth: 24,
      textAlign: 'center',
      fontVariant: ['tabular-nums'],
    },
    foodKcal: {
      ...typography.footnote,
      color: theme.textSecondary,
      minWidth: 46,
      textAlign: 'right',
      fontVariant: ['tabular-nums'],
    },
    foodRemove: {
      width: 26,
      height: 26,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      backgroundColor: theme.dangerSoft,
    },
    foodRemoveText: {
      fontSize: 14,
      color: theme.danger,
      fontWeight: '700',
    },
    addFoodBtn: {
      minHeight: 44,
      justifyContent: 'center',
      paddingVertical: spacing.sm,
      alignItems: 'center',
      borderRadius: radius.full,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      borderStyle: 'dashed',
      marginBottom: spacing.md,
    },
    addFoodText: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '600',
    },
    sheetContainer: {
      backgroundColor: theme.surface,
    },
    sheetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.xs,
      paddingBottom: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    sheetTitle: {
      ...typography.title3,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    sheetDoneButton: {
      minHeight: 36,
      paddingHorizontal: 14,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      backgroundColor: isDark ? theme.surfaceMuted : theme.primarySoft,
    },
    sheetDoneText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '700',
    },
    sheetSearchWrap: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
    },
    sheetList: {
      maxHeight: 420,
    },
    sheetListContent: {
      paddingHorizontal: spacing.lg,
    },
    foodPickerItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: spacing.sm + 2,
      paddingHorizontal: spacing.xs,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    foodPickerName: {
      ...typography.subhead,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    foodPickerMeta: {
      ...typography.footnote,
      color: theme.textSecondary,
      marginTop: 2,
    },
    foodPickerAdd: {
      fontSize: 20,
      color: theme.primary,
      fontWeight: '700',
      paddingHorizontal: spacing.sm,
    },
  });
