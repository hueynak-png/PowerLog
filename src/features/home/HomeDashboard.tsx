import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import type { Href } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import i18n from '@/src/i18n';
import {
  Button,
  Card,
  GeminiBackdrop,
  GeminiGlassCard,
  GeminiSparkle,
  SectionHeader,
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
  getPersistedActiveSession,
  useActiveWorkoutStore,
} from '@/src/stores/useActiveWorkoutStore';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { formatLocalDate } from '@/src/lib/date';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';
import { commonFoods } from '@/src/data/foodDatabase';
import {
  GeminiStrengthPanel,
  type BigLiftKey,
  type LiftTrendPoint,
} from './components/GeminiStrengthPanel';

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

const formatDuration = (seconds?: number) => {
  if (!seconds) return '—';
  const minutes = Math.round(seconds / 60);
  return i18n.t('common.durationMinutes', { minutes });
};

const formatVolume = (volume?: number) => {
  if (!volume) return '—';
  return `${Math.round(volume).toLocaleString()} kg`;
};

const WEB_PILL_GLASS: ViewStyle | undefined =
  Platform.OS === 'web'
    ? ({
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
      } as unknown as ViewStyle)
    : undefined;

export function HomeDashboard() {
  const { t } = useTranslation();
  const isZh = i18n.language.startsWith('zh');
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const startWorkoutFromProgram = useActiveWorkoutStore((state) => state.startWorkoutFromProgram);
  const startWorkout = useActiveWorkoutStore((state) => state.startWorkout);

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

      const persistedId = getPersistedActiveSession();
      if (persistedId) {
        const existing = await getWorkoutSession(db, persistedId);
        if (existing && !existing.endedAt) {
          setActiveUnfinishedSession(existing);
        } else {
          clearPersistedActiveSession();
          setActiveUnfinishedSession(null);
        }
      } else {
        setActiveUnfinishedSession(null);
      }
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

  const handleAbandonSession = useCallback(() => {
    if (!db || !activeUnfinishedSession) return;
    const session = activeUnfinishedSession;
    confirmAction('放弃这次训练', '确定要放弃并删除这次训练吗？此操作无法撤销。', async () => {
      await deleteWorkoutSession(db, session.id);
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
    const loadPart = todayTopLift.targetLoad ? `@ ${todayTopLift.targetLoad}kg` : null;
    const rpePart = todayTopLift.targetRpe ? `RPE ${todayTopLift.targetRpe}` : null;
    return [name, setsReps, loadPart, rpePart].filter(Boolean).join(' ');
  }, [todayTopLift, isZh]);

  const sbdTotal = useMemo(() => {
    if (liftValues.squat == null || liftValues.bench == null || liftValues.deadlift == null) return null;
    return Math.round((liftValues.squat + liftValues.bench + liftValues.deadlift) * 10) / 10;
  }, [liftValues]);

  const hasAnyHeroMetric =
    sbdTotal != null || lastWorkout?.totalVolume != null || latestBodyweight != null;

  const dailyInsight = useMemo(() => {
    if (activeUnfinishedSession) {
      return isZh
        ? '进行中的训练已自动保存，点击下方即可无缝续练。'
        : 'Your active workout is safely cached locally and ready to resume.';
    }
    if (!activeUnfinishedSession && todayRestDay) {
      return isZh
        ? '今日已设为休息日，专注恢复与蛋白摄入。'
        : 'Rest day active — prioritize recovery and protein.';
    }
    if (todayProgramDay && todayPrescriptionLine) {
      return isZh
        ? `第 ${cycle?.currentWeek ?? 1} 周主课焦点：${todayPrescriptionLine}`
        : `Week ${cycle?.currentWeek ?? 1} focus: ${todayPrescriptionLine}`;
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
    if (sbdTotal != null) {
      return isZh
        ? `当前三大项基准总计 ${sbdTotal} kg，开练即可开始追踪 1RM 曲线。`
        : `Big-3 baseline total ${sbdTotal} kg — log a session to track your 1RM curve.`;
    }
    return isZh
      ? '先录入三大项 1RM 或直接开练，系统将自动推算配片与训练强度。'
      : 'Set your Big-3 1RMs or jump straight in for automatic plate & RPE tracking.';
  }, [activeUnfinishedSession, todayRestDay, todayProgramDay, todayPrescriptionLine, cycle, lastWorkout, sbdTotal, isZh]);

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
      <SafeAreaView edges={['left', 'right']} style={styles.safeArea}>
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={[styles.content, { paddingBottom: spacing.dockBottomInset + 28 + insets.bottom }]}
          showsVerticalScrollIndicator={false}
        >
          {/* Airy Google/Gemini Daylight Header */}
          <View style={[styles.hero, { paddingTop: insets.top + spacing.sm }]}>
            <View style={styles.headerRow}>
              <Text style={styles.eyebrow}>{todayLabel}</Text>
              <View style={[styles.offlineBadge, WEB_PILL_GLASS]}>
                <View style={styles.offlineDot} />
                <Text style={styles.offlineText}>{t('common.offlineReady')}</Text>
              </View>
            </View>
            <Text style={styles.title}>{t('home.trainingCommandCenter')}</Text>
            <View style={styles.insightRow}>
              <GeminiSparkle size={14} />
              <Text style={styles.subtitle}>{dailyInsight}</Text>
            </View>
          </View>

          {/* Active Unfinished Session Banner */}
          {activeUnfinishedSession && (
            <GeminiGlassCard iridescent padding={spacing.lg} style={styles.sectionBlock}>
              <View style={styles.recoveryHeader}>
                <View style={styles.recoveryTitleRow}>
                  <View style={styles.liveDot} />
                  <Text style={styles.recoveryTitle}>{isZh ? '进行中的训练' : 'Active Session'}</Text>
                </View>
                <Text style={styles.recoveryTime}>{formatDate(activeUnfinishedSession.date)}</Text>
              </View>
              <Text style={styles.recoveryCopy}>
                {isZh ? '你有一场未完成的训练，继续还是放弃？' : 'You have an unfinished session. Resume or discard it?'}
              </Text>
              <View style={styles.recoveryActions}>
                <Button
                  title={isZh ? '继续训练' : 'Resume'}
                  size="md"
                  onPress={() => router.push(`/workout/${activeUnfinishedSession.id}` as Href)}
                  style={styles.recoveryButton}
                />
                <Button
                  title={isZh ? '放弃这次' : 'Discard'}
                  size="md"
                  variant="dangerSoft"
                  onPress={handleAbandonSession}
                  style={styles.recoveryButton}
                />
              </View>
            </GeminiGlassCard>
          )}

          {/* Cloud Sync Banner */}
          {Platform.OS === 'web' &&
            !syncBannerDismissed &&
            (cloudSyncStatus.state === 'remote-update' ||
              cloudSyncStatus.state === 'conflict' ||
              cloudSyncStatus.state === 'needs-choice') && (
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
            )}

          {/* Hero Liquid Glass Workout Cockpit */}
          <GeminiGlassCard iridescent padding={spacing.lg} style={styles.sectionBlock} contentStyle={styles.heroCardContent}>
            <View style={styles.heroTopRow}>
              <View style={[styles.geminiPill, WEB_PILL_GLASS]}>
                <GeminiSparkle size={14} />
                <Text style={styles.geminiPillText}>
                  {todayRestDay && !activeUnfinishedSession
                    ? isZh
                      ? '今日休息日'
                      : 'Rest Day'
                    : todayProgramDay && cycle
                      ? t('home.programDayTitle', { week: cycle.currentWeek, day: cycle.currentDay })
                      : isZh
                        ? '今日训练'
                        : "Today's Session"}
                </Text>
              </View>
              <Pressable
                onPress={() => router.push('/(tabs)/program' as Href)}
                style={[styles.cycleChip, WEB_PILL_GLASS]}
                accessibilityRole="button"
              >
                <Text style={styles.cycleChipText}>
                  {cycle
                    ? `W${cycle.currentWeek}D${cycle.currentDay} · ${isZh ? '计划' : 'Plan'}`
                    : isZh
                      ? '选择计划'
                      : 'Choose Plan'}
                </Text>
              </Pressable>
            </View>

            {todayRestDay && !activeUnfinishedSession ? (
              <>
                <View style={styles.heroCopyBlock}>
                  <Text style={styles.cardTitle}>{isZh ? '主动恢复日' : 'Active Recovery Day'}</Text>
                  <Text style={styles.cardText}>
                    {todayRestDay.reason ||
                      (isZh
                        ? '恢复同样重要，保持日常步数与蛋白摄入。'
                        : 'Recovery is part of progression. Hit your protein and step targets.')}
                  </Text>
                </View>

                <View style={styles.heroMetricsStrip}>
                  <View style={styles.heroMiniTile}>
                    <Text style={styles.heroMiniLabel}>{isZh ? '下一练' : 'Next Session'}</Text>
                    <Text style={styles.heroMiniValue}>
                      {todayProgramDay?.scheduledDate
                        ? todayProgramDay.scheduledDate.slice(5)
                        : cycle
                          ? `W${cycle.currentWeek}D${cycle.currentDay}`
                          : '—'}
                    </Text>
                  </View>
                  <View style={styles.heroMiniTile}>
                    <Text style={styles.heroMiniLabel}>{isZh ? '三大项总计' : 'SBD Total'}</Text>
                    <Text style={[styles.heroMiniValue, { color: theme.primary }]}>
                      {sbdTotal != null ? `${sbdTotal}kg` : '—'}
                    </Text>
                  </View>
                  <View style={styles.heroMiniTile}>
                    <Text style={styles.heroMiniLabel}>{isZh ? '当前体重' : 'Bodyweight'}</Text>
                    <Text style={styles.heroMiniValue}>
                      {latestBodyweight ? `${latestBodyweight.bodyweight}kg` : '—'}
                    </Text>
                  </View>
                </View>

                <Button
                  title={isZh ? '取消休息日 · 仍要开练' : 'Cancel Rest Day'}
                  onPress={() => void handleCancelRestDay()}
                  variant="secondary"
                  fullWidth
                />
              </>
            ) : todayProgramDay ? (
              <>
                <Pressable
                  onPress={() => setShowTodayPreview(true)}
                  style={styles.heroCopyBlock}
                  accessibilityRole="button"
                >
                  <Text style={styles.cardTitle}>{todayProgramDay.title}</Text>
                  <Text style={styles.cardText}>
                    {todayPrescriptionLine ||
                      [
                        todayProgramDay.mainFocus,
                        todayProgramDay.estimatedDuration
                          ? `~${todayProgramDay.estimatedDuration} ${isZh ? '分钟' : 'min'}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                  </Text>
                  <Text style={styles.previewLink}>
                    {isZh ? '查看今日完整课表 ›' : 'Preview full workout ›'}
                  </Text>
                </Pressable>

                {todayTopLift?.equipmentMode && todayTopLift.targetLoad && todayTopLift.targetLoad > 0 ? (
                  <BarbellPlateVisualizer
                    weightKg={todayTopLift.targetLoad}
                    equipment={todayTopLift.equipmentMode}
                    bodyweightKg={latestBodyweight?.bodyweight ?? 90}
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

                <View style={styles.heroMetricsStrip}>
                  <View style={styles.heroMiniTile}>
                    <Text style={styles.heroMiniLabel}>{isZh ? '预计时长' : 'Duration'}</Text>
                    <Text style={styles.heroMiniValue}>
                      {todayProgramDay.estimatedDuration
                        ? `${todayProgramDay.estimatedDuration}${isZh ? '分' : 'm'}`
                        : '60分'}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => setShowTodayPreview(true)}
                    style={styles.heroMiniTile}
                    accessibilityRole="button"
                  >
                    <Text style={styles.heroMiniLabel}>{isZh ? '今日课量' : 'Today Volume'}</Text>
                    <Text style={[styles.heroMiniValue, { color: theme.primary }]}>
                      {todayPlanStats
                        ? isZh
                          ? `${todayPlanStats.exerciseCount}项·${todayPlanStats.setCount}组`
                          : `${todayPlanStats.exerciseCount}ex·${todayPlanStats.setCount}s`
                        : '—'}
                    </Text>
                  </Pressable>
                  <View style={styles.heroMiniTile}>
                    <Text style={styles.heroMiniLabel}>{isZh ? '当前体重' : 'Bodyweight'}</Text>
                    <Text style={styles.heroMiniValue}>
                      {latestBodyweight ? `${latestBodyweight.bodyweight}kg` : '—'}
                    </Text>
                  </View>
                </View>

                <View style={styles.programActions}>
                  <Button
                    title={t('home.startProgramDay')}
                    onPress={() => void handleStartProgramWorkout()}
                    loading={isStarting}
                    disabled={isStarting}
                    fullWidth
                  />
                  <View style={styles.secondaryActionRow}>
                    <Button
                      title={isZh ? '预览今日课表' : 'Preview Plan'}
                      onPress={() => setShowTodayPreview(true)}
                      variant="secondary"
                      size="sm"
                      style={styles.secondaryActionBtn}
                    />
                    <Button
                      title={t('home.restDay')}
                      onPress={handleRestDay}
                      variant="ghost"
                      size="sm"
                      style={styles.secondaryActionBtn}
                    />
                  </View>
                </View>
              </>
            ) : (
              <>
                <View style={styles.heroCopyBlock}>
                  <Text style={styles.cardTitle}>{t('home.startTodaysWorkout')}</Text>
                  <Text style={styles.cardText}>{t('home.jumpIntoLogging')}</Text>
                </View>

                {hasAnyHeroMetric ? (
                  <View style={styles.heroMetricsStrip}>
                    <View style={styles.heroMiniTile}>
                      <Text style={styles.heroMiniLabel}>{isZh ? '三大项总计' : 'SBD Total'}</Text>
                      <Text style={[styles.heroMiniValue, { color: theme.primary }]}>
                        {sbdTotal != null ? `${sbdTotal}kg` : '—'}
                      </Text>
                    </View>
                    <View style={styles.heroMiniTile}>
                      <Text style={styles.heroMiniLabel}>{isZh ? '最近吨位' : 'Last Volume'}</Text>
                      <Text style={styles.heroMiniValue}>
                        {lastWorkout?.totalVolume ? `${Math.round(lastWorkout.totalVolume)}kg` : '—'}
                      </Text>
                    </View>
                    <View style={styles.heroMiniTile}>
                      <Text style={styles.heroMiniLabel}>{isZh ? '当前体重' : 'Bodyweight'}</Text>
                      <Text style={styles.heroMiniValue}>
                        {latestBodyweight ? `${latestBodyweight.bodyweight}kg` : '—'}
                      </Text>
                    </View>
                  </View>
                ) : (
                  <Pressable
                    onPress={() => router.push('/(tabs)/settings' as Href)}
                    style={({ pressed }) => [styles.setupPromptBanner, pressed && styles.pressed]}
                    accessibilityRole="button"
                  >
                    <View style={styles.setupPromptLeft}>
                      <GeminiSparkle size={14} />
                      <Text style={styles.setupPromptText} numberOfLines={1}>
                        {isZh ? '录入三大项 1RM，解锁实时配片' : 'Set Big-3 1RMs for live plate math'}
                      </Text>
                    </View>
                    <Text style={styles.setupPromptAction}>{isZh ? '去设置 ›' : 'Setup ›'}</Text>
                  </Pressable>
                )}

                <Button
                  title={t('home.startWorkout')}
                  onPress={() => void handleStartFreeWorkout()}
                  loading={isStarting}
                  disabled={isStarting}
                  fullWidth
                />
              </>
            )}
          </GeminiGlassCard>

          {/* Interactive Gemini Strength Curve + Live IPF Barbell Plate Visualizer */}
          <GeminiStrengthPanel
            liftValues={liftValues}
            liftTrends={liftTrends}
            selectedLift={selectedLift}
            onSelectLift={setSelectedLift}
            onConfigureMaxes={() => router.push('/(tabs)/settings' as Href)}
            isZh={isZh}
          />

          {/* Gemini Intelligence & Recovery Capsules */}
          <View style={styles.quickGrid}>
            <Pressable
              onPress={() => router.push('/review')}
              style={({ pressed }) => [styles.quickPressWrap, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <GeminiGlassCard padding={spacing.md} contentStyle={styles.quickCardInner}>
                <View style={styles.quickHeaderRow}>
                  <View style={[styles.quickIconBadge, { backgroundColor: theme.primarySoft }]}>
                    <GeminiSparkle size={16} />
                  </View>
                  <Text style={styles.quickArrow}>↗</Text>
                </View>
                <Text style={styles.quickLabel}>{t('home.weeklyReview')}</Text>
                <Text style={styles.quickCopy} numberOfLines={2}>
                  {t('home.aiTrainingRecap')}
                </Text>
              </GeminiGlassCard>
            </Pressable>

            <Pressable
              onPress={() => router.push('/recovery?from=home' as Href)}
              style={({ pressed }) => [styles.quickPressWrap, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <GeminiGlassCard padding={spacing.md} contentStyle={styles.quickCardInner}>
                <View style={styles.quickHeaderRow}>
                  <View style={[styles.quickIconBadge, { backgroundColor: theme.successSoft }]}>
                    <View style={[styles.recoveryPulseDot, { backgroundColor: theme.success }]} />
                  </View>
                  <Text style={styles.quickArrow}>↗</Text>
                </View>
                <Text style={styles.quickLabel}>{isZh ? '恢复与备份' : 'Recovery & Backup'}</Text>
                <Text style={styles.quickCopy} numberOfLines={2}>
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
                  <Text style={styles.summaryLabel}>{t('common.date')}</Text>
                  <Text style={styles.summaryValue}>{formatDate(lastWorkout.date)}</Text>
                </View>
                <View style={styles.summaryItem}>
                  <Text style={styles.summaryLabel}>{t('common.duration')}</Text>
                  <Text style={styles.summaryValue}>{formatDuration(lastWorkout.durationSeconds)}</Text>
                </View>
                <View style={styles.summaryItem}>
                  <Text style={styles.summaryLabel}>{t('common.volume')}</Text>
                  <Text style={styles.summaryValue}>{formatVolume(lastWorkout.totalVolume)}</Text>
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
                    <Text style={styles.macroValue}>{foodTotals.calories}</Text>
                    <Text style={styles.macroLabel}>{t('settingsExtras.kcal')}</Text>
                  </View>
                  <View style={styles.macroItem}>
                    <Text style={[styles.macroValue, { color: theme.primary }]}>{`${foodTotals.protein}g`}</Text>
                    <Text style={styles.macroLabel}>{t('home.protein')}</Text>
                  </View>
                  <View style={styles.macroItem}>
                    <Text style={[styles.macroValue, { color: theme.warning }]}>{`${foodTotals.carbs}g`}</Text>
                    <Text style={styles.macroLabel}>{t('home.carbs')}</Text>
                  </View>
                  <View style={styles.macroItem}>
                    <Text style={[styles.macroValue, { color: theme.danger }]}>{`${foodTotals.fat}g`}</Text>
                    <Text style={styles.macroLabel}>{t('home.fat')}</Text>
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
                    <GeminiSparkle size={12} />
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

            <Modal
              visible={showFoodList}
              animationType="slide"
              presentationStyle="pageSheet"
              onRequestClose={() => setShowFoodList(false)}
            >
              <SafeAreaView style={styles.modalContainer} edges={['top', 'bottom']}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>{isZh ? '添加食物' : 'Add Food'}</Text>
                  <Pressable onPress={() => setShowFoodList(false)} style={styles.modalDoneButton}>
                    <Text style={styles.modalDoneText}>{isZh ? '完成' : 'Done'}</Text>
                  </Pressable>
                </View>
                <View style={styles.modalSearchWrap}>
                  <TextField
                    label={t('home.searchFoods')}
                    value={foodSearch}
                    onChangeText={setFoodSearch}
                    placeholder={t('home.foodSearchPlaceholder')}
                  />
                </View>
                <ScrollView
                  style={styles.modalList}
                  contentContainerStyle={styles.modalListContent}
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
              </SafeAreaView>
            </Modal>
          </Card>
        </ScrollView>
      </SafeAreaView>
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
    hero: {
      paddingBottom: spacing.xs,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.xs,
    },
    eyebrow: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.textSecondary,
    },
    offlineBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: theme.glassSurface,
      borderWidth: 1,
      borderColor: theme.glassBorder,
      borderRadius: radius.full,
      paddingHorizontal: spacing.md,
      paddingVertical: 5,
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
    title: {
      ...typography.largeTitle,
      color: theme.textPrimary,
      letterSpacing: -0.6,
    },
    insightRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 6,
      marginTop: 6,
    },
    subtitle: {
      ...typography.footnote,
      color: theme.textSecondary,
      flex: 1,
      lineHeight: 19,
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
    recoveryHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.xs,
    },
    recoveryTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    liveDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: theme.accent,
    },
    recoveryTitle: {
      ...typography.headline,
      color: theme.textPrimary,
    },
    recoveryTime: {
      ...typography.footnote,
      color: theme.textSecondary,
    },
    recoveryCopy: {
      ...typography.body,
      color: theme.textSecondary,
      marginBottom: spacing.sm,
    },
    recoveryActions: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    recoveryButton: {
      flex: 1,
    },
    heroCardContent: {
      gap: spacing.md,
    },
    heroTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    geminiPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 5,
      borderRadius: radius.full,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    geminiPillText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '700',
    },
    cycleChip: {
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 5,
      borderRadius: radius.full,
      backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.68)',
      borderWidth: 1,
      borderColor: theme.borderLight,
      minHeight: 30,
      justifyContent: 'center',
    },
    cycleChipText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
    },
    heroCopyBlock: {
      gap: 4,
    },
    cardTitle: {
      ...typography.title2,
      color: theme.textPrimary,
      letterSpacing: -0.35,
    },
    cardText: {
      ...typography.callout,
      color: theme.textSecondary,
      lineHeight: 20,
    },
    previewLink: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '600',
      marginTop: 2,
    },
    heroMetricsStrip: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    heroMiniTile: {
      flex: 1,
      borderRadius: radius.lg,
      paddingVertical: spacing.sm + 2,
      paddingHorizontal: spacing.sm,
      alignItems: 'center',
      backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.64)',
      borderWidth: 1,
      borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.88)',
    },
    heroMiniLabel: {
      ...typography.caption,
      color: theme.textSecondary,
    },
    heroMiniValue: {
      ...typography.callout,
      color: theme.textPrimary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      marginTop: 2,
    },
    setupPromptBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      minHeight: 44,
      borderRadius: radius.lg,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      backgroundColor: isDark ? 'rgba(138,180,248,0.10)' : 'rgba(255,255,255,0.72)',
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    setupPromptLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      flex: 1,
      minWidth: 0,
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
    programActions: {
      gap: spacing.xs,
    },
    secondaryActionRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      justifyContent: 'center',
    },
    secondaryActionBtn: {
      flex: 1,
    },
    restDayButton: {
      alignSelf: 'center',
    },
    quickGrid: {
      flexDirection: 'row',
      gap: spacing.sm,
    },
    quickPressWrap: {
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
      padding: spacing.md,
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
      alignItems: 'center',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.lg,
      padding: spacing.md,
    },
    macroValue: {
      ...typography.title3,
      color: theme.textPrimary,
      fontWeight: '800',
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
    modalContainer: {
      flex: 1,
      backgroundColor: theme.background,
    },
    modalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    modalTitle: {
      ...typography.title3,
      color: theme.textPrimary,
    },
    modalDoneButton: {
      width: 44,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.full,
      backgroundColor: theme.surfaceMuted,
    },
    modalDoneText: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '600',
    },
    modalSearchWrap: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
    },
    modalList: {
      flex: 1,
    },
    modalListContent: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.dockBottomInset + 24,
    },
    foodPickerItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    foodPickerName: {
      ...typography.subhead,
      color: theme.textPrimary,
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
