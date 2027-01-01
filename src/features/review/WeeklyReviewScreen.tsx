import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useRouter, type Href } from 'expo-router';

import { Button, Card, GeminiBackdrop, SafeAreaView, ScreenTransition, SectionHeader, SegmentedSlider } from '@/src/components/ui';
import { PlanAdjustmentModal } from '@/src/components/program/PlanAdjustmentModal';
import { PlanCalibrationCard } from '@/src/components/program/PlanCalibrationCard';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { confirmAction, showAlert } from '@/src/lib/alert';
import {
  getAllWeeklyReviews,
  getCurrentCycle,
  getLatestAppliedPlanAdjustment,
  getLatestBodyweight,
  getLatestWeeklyReview,
  getNutritionByDateRange,
  getProfile,
  updateProfile,
  saveWeeklyReview,
  deleteWeeklyReview,
  getLatestNutritionTargetHistory,
  addNutritionTargetHistory,
  deleteNutritionTargetHistory,
} from '@/src/repositories';
import {
  normalizeWeeklyReview,
  type NormalizedWeeklyReview,
  type WeeklyDeloadLevel,
} from '@/src/lib/aiReportNormalizer';
import { getWorkoutsByDateRange } from '@/src/repositories/workoutRepository';
import {
  getBodyweightByDateRange,
  getMuscleRecoveryReport,
} from '@/src/repositories/analyticsRepository';
import { aggregateFormTrendsByDateRange } from '@/src/repositories/formAnalysisRepository';
import { getAllExercises, getWorkoutExercises, getWorkoutSets } from '@/src/repositories';
import { isAIConfigured, requestWeeklyReview } from '@/src/services/aiService';
import {
  evaluateNextWeekAdjustment,
  getRecentInterventionOutcomes,
  rollbackPlanAdjustment,
  type InterventionVerdict,
  type PlanAdjustmentProposal,
  type RecentInterventionOutcomeSummary,
} from '@/src/services/planAdjustment';
import type {
  CurrentCycle,
  NutritionEntry,
  NutritionTargetHistoryEntry,
  PlanAdjustmentHistoryEntry,
  Profile,
  WeeklyReview,
} from '@/src/domain/types';
import { getStatusTagLabel } from '@/src/lib/nutrition';
import { computeAdaptiveTdee, type AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import type { MuscleRecoveryEntry } from '@/src/lib/muscleRecovery';
import {
  evaluateWeeklyDecision,
  type WeeklyDecisionCause,
  type WeeklyNutritionDayEvidence,
} from '@/src/lib/weeklyDecisionEngine';
import { resolveBaselineNutritionTargets } from '@/src/services/nutritionTargetsFacade';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import { WeeklyNutritionSummaryCard } from '@/src/features/review/components/WeeklyNutritionSummaryCard';
import { NutritionCalibrationCard } from '@/src/features/review/components/NutritionCalibrationCard';
import {
  applyPatchToTargetSnapshot,
  buildTargetSnapshot,
  parseTargetSnapshotPatch,
} from '@/src/features/review/nutritionCalibrationSnapshot';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';

interface Props {
  initialPeriod?: { start: string; end: string };
}

const SUGGESTION_TYPE_LABELS_ZH: Record<string, string> = {
  main_lift: '主项',
  accessory: '辅助',
  recovery: '恢复',
  nutrition: '营养',
  volume: '训练量',
  intensity: '强度',
  fatigue: '疲劳',
  technique: '技术',
  deload: '减载',
  progression: '进阶',
};

const SUGGESTION_TYPE_LABELS_EN: Record<string, string> = {
  main_lift: 'Main Lift',
  accessory: 'Accessory',
  recovery: 'Recovery',
  nutrition: 'Nutrition',
  volume: 'Volume',
  intensity: 'Intensity',
  fatigue: 'Fatigue',
  technique: 'Technique',
  deload: 'Deload',
  progression: 'Progression',
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PAIN_TAG_RE = /\[PAIN\]/i;
const DEFAULT_INSETS = { top: 0, bottom: 0, left: 0, right: 0 };

interface PeriodWorkoutSignals {
  completedSessionsCount: number;
  completionRate: number | null;
  avgRpeDeviation: number | null;
  missedRepsCount: number;
  hasPain: boolean;
}

const EMPTY_PERIOD_SIGNALS: PeriodWorkoutSignals = {
  completedSessionsCount: 0,
  completionRate: null,
  avgRpeDeviation: null,
  missedRepsCount: 0,
  hasPain: false,
};

function clampText(value: string, maxLen: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return trimmed.slice(0, maxLen);
}

function getCauseBadgeMeta(
  cause: WeeklyDecisionCause,
  isZh: boolean,
  theme: ColorPalette,
): { label: string; fg: string; bg: string; border: string } {
  switch (cause) {
    case 'fueling_deficit':
      return {
        label: isZh ? '供能不足' : 'Fueling Deficit',
        fg: theme.warning,
        bg: theme.warningSoft,
        border: theme.warningBorder,
      };
    case 'fatigue':
      return {
        label: isZh ? '疲劳累积' : 'Accumulated Fatigue',
        fg: theme.danger,
        bg: theme.dangerSoft,
        border: theme.dangerBorder,
      };
    case 'recovery_mismatch':
      return {
        label: isZh ? '恢复滞后' : 'Recovery Lag',
        fg: theme.warning,
        bg: theme.warningSoft,
        border: theme.warningBorder,
      };
    case 'ready_to_progress':
      return {
        label: isZh ? '可按计划推进' : 'Ready to Progress',
        fg: theme.success,
        bg: theme.successSoft,
        border: theme.successBorder,
      };
    case 'insufficient_data':
    default:
      return {
        label: isZh ? '样本不足' : 'Insufficient Data',
        fg: theme.textSecondary,
        bg: theme.surfaceMuted,
        border: theme.border,
      };
  }
}

function getInterventionVerdictMeta(
  verdict: InterventionVerdict,
  isZh: boolean,
  theme: ColorPalette,
): { label: string; fg: string; bg: string; border: string } {
  switch (verdict) {
    case 'improved':
      return {
        label: isZh ? '见效' : 'Improved',
        fg: theme.success,
        bg: theme.successSoft,
        border: theme.successBorder,
      };
    case 'worsened':
      return {
        label: isZh ? '偏紧' : 'Worsened',
        fg: theme.danger,
        bg: theme.dangerSoft,
        border: theme.dangerBorder,
      };
    case 'unchanged':
      return {
        label: isZh ? '持平' : 'Unchanged',
        fg: theme.textSecondary,
        bg: theme.surfaceMuted,
        border: theme.border,
      };
    case 'pending':
    default:
      return {
        label: isZh ? '待评估' : 'Pending',
        fg: theme.warning,
        bg: theme.warningSoft,
        border: theme.warningBorder,
      };
  }
}

function formatSignedRpe(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}`;
}

function formatActionKindLabel(
  kind: 'training' | 'nutrition' | 'data',
  isZh: boolean,
): string {
  if (kind === 'training') return isZh ? '训练' : 'Training';
  if (kind === 'nutrition') return isZh ? '营养' : 'Nutrition';
  return isZh ? '记录' : 'Data';
}

function buildDailyNutritionEvidence(
  entries: NutritionEntry[],
  trainingDates: ReadonlySet<string>,
): WeeklyNutritionDayEvidence[] {
  return entries.map((entry) => ({
    date: entry.date,
    dayType:
      entry.dayTypeOverride ??
      (trainingDates.has(entry.date) ? 'training' : 'rest'),
    totalCalories: entry.totalCalories ?? 0,
    proteinGrams: entry.totalProtein,
    carbsGrams: entry.totalCarbs,
    fatGrams: entry.totalFat,
    resolvedCalorieTarget: entry.resolvedCalorieTarget ?? null,
    resolvedProteinTarget: entry.resolvedProteinTarget ?? null,
    resolvedCarbsTarget: entry.resolvedCarbTarget ?? null,
    resolvedFatTarget: entry.resolvedFatTarget ?? null,
    isPartialLog: entry.isPartialLog === true,
  }));
}

function formatSuggestionType(type: string, isZh: boolean): string {
  const key = type.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (isZh) {
    return SUGGESTION_TYPE_LABELS_ZH[key] ?? type;
  }
  return SUGGESTION_TYPE_LABELS_EN[key] ?? type.replace(/_/g, ' ');
}

function resolveDeloadLevelTranslationKey(level: WeeklyDeloadLevel): string {
  switch (level) {
    case 'reactive_deload':
      return 'review.deloadLevelReactive';
    case 'local_reduce':
      return 'review.deloadLevelLocal';
    case 'none':
    default:
      return 'review.deloadLevelNone';
  }
}

function resolveLatestBodyweightValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (value && typeof value === 'object' && 'bodyweight' in value) {
    const candidate = (value as { bodyweight?: unknown }).bodyweight;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  return null;
}

function formatPeriodRange(start: string, end: string): string {
  const parseDate = (value: string) => {
    const parts = value.split('-');
    if (parts.length !== 3) return null;
    const [y, m, d] = parts;
    if (!y || !m || !d) return null;
    return { y, m, d };
  };
  const s = parseDate(start);
  const e = parseDate(end);
  if (!s || !e) return `${start} → ${end}`;

  const currentYear = String(new Date().getFullYear());

  if (s.y === e.y && s.y === currentYear) {
    return `${s.m}-${s.d} → ${e.m}-${e.d}`;
  }
  if (s.y !== e.y) {
    return `${s.y.slice(-2)}/${s.m}/${s.d} → ${e.y.slice(-2)}/${e.m}/${e.d}`;
  }
  return `${s.y.slice(-2)}/${s.m}/${s.d} → ${e.m}/${e.d}`;
}

/** Whole-day inclusive count between two local YYYY-MM-DD dates (min 1). */
function computePeriodDays(start: string, end: string): number {
  try {
    const s = parseLocalDate(start);
    const e = parseLocalDate(end);
    const diff = Math.round((e.getTime() - s.getTime()) / MS_PER_DAY);
    return Math.max(1, diff + 1);
  } catch {
    return 7;
  }
}

/** Local-calendar date arithmetic (never uses UTC). */
function shiftLocalDate(dateStr: string, days: number): string {
  try {
    const date = parseLocalDate(dateStr);
    date.setDate(date.getDate() + days);
    return formatLocalDate(date);
  } catch {
    return dateStr;
  }
}

export function WeeklyReviewScreen({ initialPeriod }: Props) {
  const { t, i18n } = useTranslation();
  const isZh = i18n.language?.startsWith('zh') ?? true;
  const router = useRouter();
  const db = useDatabase();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const insets = useContext(SafeAreaInsetsContext) ?? DEFAULT_INSETS;
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [isLoading, setIsLoading] = useState(false);
  const [isContextLoading, setIsContextLoading] = useState(true);
  const [streamChars, setStreamChars] = useState(0);
  const [review, setReview] = useState<NormalizedWeeklyReview | null>(null);
  const [period, setPeriod] = useState<{ start: string; end: string } | null>(null);
  const [generatedAt, setGeneratedAt] = useState<string | null>(null);
  const [savedReviews, setSavedReviews] = useState<WeeklyReview[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [viewingHistoryId, setViewingHistoryId] = useState<string | null>(null);
  const [periodNutrition, setPeriodNutrition] = useState<NutritionEntry[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [latestBodyweightKg, setLatestBodyweightKg] = useState<number | null>(null);
  const [adaptiveTdee, setAdaptiveTdee] = useState<AdaptiveTdeeResult | null>(null);
  const [trainingDatesSet, setTrainingDatesSet] = useState<Set<string>>(() => new Set());
  const [periodWorkoutSignals, setPeriodWorkoutSignals] =
    useState<PeriodWorkoutSignals>(EMPTY_PERIOD_SIGNALS);
  const [muscleRecovery, setMuscleRecovery] = useState<MuscleRecoveryEntry[]>([]);
  const [interventionOutcomes, setInterventionOutcomes] = useState<
    RecentInterventionOutcomeSummary[]
  >([]);
  const [latestCalibrationHistory, setLatestCalibrationHistory] =
    useState<NutritionTargetHistoryEntry | null>(null);
  const [appliedJustNow, setAppliedJustNow] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [isRollingBack, setIsRollingBack] = useState(false);

  // Dynamic next-week plan calibration state
  const [activeCycle, setActiveCycle] = useState<CurrentCycle | null>(null);
  const [planProposal, setPlanProposal] = useState<PlanAdjustmentProposal | null>(null);
  const [latestPlanAdjustment, setLatestPlanAdjustment] =
    useState<PlanAdjustmentHistoryEntry | null>(null);
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [isRollingBackPlan, setIsRollingBackPlan] = useState(false);

  const getDefaultPeriod = (): { start: string; end: string } => {
    const now = new Date();
    const startDate = new Date(now);
    startDate.setDate(now.getDate() - 6);
    return { start: formatLocalDate(startDate), end: formatLocalDate(now) };
  };

  const activePeriod = initialPeriod || period || getDefaultPeriod();
  const periodDays = useMemo(
    () => computePeriodDays(activePeriod.start, activePeriod.end),
    [activePeriod.start, activePeriod.end],
  );
  const showEmptyState = !showHistory && !review && !isLoading && !isContextLoading;

  // Reset the "just applied" flash whenever the displayed review changes.
  useEffect(() => {
    setAppliedJustNow(false);
  }, [review]);

  // Load saved reviews list
  useEffect(() => {
    if (!db) return;
    getAllWeeklyReviews(db).then(setSavedReviews);
  }, [db]);

  // Load latest review on mount (only when no initialPeriod)
  useEffect(() => {
    if (!db || initialPeriod) return;
    let mounted = true;
    getLatestWeeklyReview(db).then((saved) => {
      if (!mounted || !saved) return;
      const normalized = normalizeWeeklyReview(saved.reviewJson);
      if (!normalized) return;
      setReview(normalized);
      setPeriod({ start: saved.periodStart, end: saved.periodEnd });
      setGeneratedAt(saved.generatedAt);
    });
    return () => { mounted = false; };
  }, [db, initialPeriod]);

  const refreshPlanCalibration = useCallback(async () => {
    if (!db) return;
    try {
      const cycle = await getCurrentCycle(db);
      if (!cycle) {
        setActiveCycle(null);
        setPlanProposal(null);
        setLatestPlanAdjustment(null);
        setInterventionOutcomes([]);
        return;
      }
      setActiveCycle(cycle);
      const [proposal, latest, outcomes] = await Promise.all([
        evaluateNextWeekAdjustment(db, cycle.programId, undefined, {
          triggerSource: 'weekly_review',
        }).catch(() => null),
        getLatestAppliedPlanAdjustment(db, cycle.programId).catch(() => null),
        getRecentInterventionOutcomes(db, cycle.programId, 5).catch(() => []),
      ]);
      setPlanProposal(proposal);
      setLatestPlanAdjustment(latest);
      setInterventionOutcomes(outcomes);
    } catch {
      // Best-effort; never block weekly review
    }
  }, [db]);

  useEffect(() => {
    void refreshPlanCalibration();
  }, [refreshPlanCalibration, activePeriod.start, activePeriod.end]);

  // Load nutrition / training / recovery / TDEE / calibration context for the active period
  useEffect(() => {
    if (!db) return;
    let mounted = true;
    setIsContextLoading(true);

    const anchorDate = activePeriod.end;
    const tdeeWindowDays = 28;
    const windowStartDate = shiftLocalDate(anchorDate, -(tdeeWindowDays - 1));
    // EWMA warm-up window before the adaptive TDEE window start.
    const warmupStartDate = shiftLocalDate(windowStartDate, -14);

    Promise.all([
      getNutritionByDateRange(db, activePeriod.start, activePeriod.end).catch(() => [] as NutritionEntry[]),
      getProfile(db).catch(() => null),
      getLatestBodyweight(db).catch(() => null),
      getWorkoutsByDateRange(db, activePeriod.start, activePeriod.end).catch(() => []),
      getBodyweightByDateRange(db, warmupStartDate, anchorDate).catch(() => []),
      getNutritionByDateRange(db, windowStartDate, anchorDate).catch(() => [] as NutritionEntry[]),
      getLatestNutritionTargetHistory(db).catch(() => null),
      getMuscleRecoveryReport(db, periodDays).catch(() => [] as MuscleRecoveryEntry[]),
    ])
      .then(async ([
        nutritionEntries,
        profileData,
        bodyweightValue,
        workouts,
        bodyweightSeries,
        nutritionSeries,
        historyEntry,
        recoveryEntries,
      ]) => {
        if (!mounted) return;

        setPeriodNutrition(nutritionEntries);
        setProfile(profileData);
        setLatestBodyweightKg(resolveLatestBodyweightValue(bodyweightValue));
        setTrainingDatesSet(new Set(workouts.map((w) => w.date)));
        setMuscleRecovery(recoveryEntries);

        // Collect period workout execution signals for unified weekly decision
        let rpeDevSum = 0;
        let rpeDevCount = 0;
        let missedRepsCount = 0;
        let hasPain = false;
        let completionRateSum = 0;
        let completionRateCount = 0;
        let completedSessionsCount = 0;

        await Promise.all(
          workouts.map(async (w) => {
            if (w.notes && PAIN_TAG_RE.test(w.notes)) {
              hasPain = true;
            }
            const rawCompletion = w.completionRate;
            if (typeof rawCompletion === 'number' && Number.isFinite(rawCompletion)) {
              completionRateSum += rawCompletion > 1 ? rawCompletion / 100 : rawCompletion;
              completionRateCount += 1;
            }

            const exercises = await getWorkoutExercises(db, w.id).catch(() => []);
            let sessionHasCompletedWorkingSet = false;
            for (const ex of exercises) {
              if (ex.notes && PAIN_TAG_RE.test(ex.notes)) {
                hasPain = true;
              }
              const sets = await getWorkoutSets(db, ex.id).catch(() => []);
              for (const s of sets) {
                if (s.notes && PAIN_TAG_RE.test(s.notes)) {
                  hasPain = true;
                }
                if (!s.completed || s.isWarmup) continue;
                sessionHasCompletedWorkingSet = true;
                if (
                  typeof s.actualRpe === 'number' &&
                  s.actualRpe > 0 &&
                  typeof s.plannedRpe === 'number' &&
                  s.plannedRpe > 0
                ) {
                  rpeDevSum += s.actualRpe - s.plannedRpe;
                  rpeDevCount += 1;
                }
                if (
                  typeof s.plannedReps === 'number' &&
                  s.plannedReps > 0 &&
                  typeof s.actualReps === 'number' &&
                  s.actualReps < s.plannedReps
                ) {
                  missedRepsCount += 1;
                }
              }
            }

            if (
              sessionHasCompletedWorkingSet ||
              Boolean(w.endedAt) ||
              (w.durationSeconds ?? 0) > 0 ||
              (w.totalVolume ?? 0) > 0 ||
              (w.completionRate ?? 0) > 0
            ) {
              completedSessionsCount += 1;
            }
          }),
        );

        if (!mounted) return;
        setPeriodWorkoutSignals({
          completedSessionsCount,
          completionRate:
            completionRateCount > 0 ? completionRateSum / completionRateCount : null,
          avgRpeDeviation:
            rpeDevCount > 0 ? Math.round((rpeDevSum / rpeDevCount) * 10) / 10 : null,
          missedRepsCount,
          hasPain,
        });

        const bodyweightEntries = bodyweightSeries.map((e) => ({
          date: e.date,
          bodyweight: e.bodyweight,
        }));
        const tdee = computeAdaptiveTdee({
          bodyweightEntries,
          nutritionEntries: nutritionSeries,
          profile: profileData,
          referenceDateStr: anchorDate,
          windowDays: tdeeWindowDays,
        });
        setAdaptiveTdee(tdee);

        const filteredHistory =
          historyEntry && historyEntry.source === 'ai_weekly_calibration'
            ? historyEntry
            : null;
        setLatestCalibrationHistory(filteredHistory);
      })
      .catch(() => {
        // Nutrition summary is best-effort; never block review history loading
      })
      .finally(() => {
        if (mounted) setIsContextLoading(false);
      });
    return () => { mounted = false; };
  }, [db, activePeriod.start, activePeriod.end, periodDays]);

  const handleGenerateReview = useCallback(async () => {
    if (!db) return;
    if (!isAIConfigured()) {
      showAlert(t('review.aiNotConfigured'), t('common.aiNotConfiguredSetup'));
      return;
    }

    setIsLoading(true);
    try {
      const periodStart = activePeriod.start;
      const periodEnd = activePeriod.end;
      const periodDayCount = computePeriodDays(periodStart, periodEnd);

      const workouts = await getWorkoutsByDateRange(db, periodStart, periodEnd);

      if (workouts.length === 0) {
        showAlert(t('review.noData'), t('reviewExtras.noWorkoutsInRange'));
        setIsLoading(false);
        return;
      }

      const periodTrainingDates =
        trainingDatesSet.size > 0
          ? trainingDatesSet
          : new Set(workouts.map((w) => w.date));

      const allExercises = await getAllExercises(db);
      const exerciseById = new Map(allExercises.map((item) => [item.id, item]));

      // 本周每个肌群的有效工作组数统计 + 综合决策信号
      const muscleSetCounts = new Map<string, number>();
      let genRpeDevSum = 0;
      let genRpeDevCount = 0;
      let genMissedReps = 0;
      let genHasPain = false;

      const sessions = await Promise.all(workouts.map(async (w) => {
        if (w.notes && PAIN_TAG_RE.test(w.notes)) {
          genHasPain = true;
        }
        const exercises = await getWorkoutExercises(db, w.id);
        const mainLifts: Array<{
          nameEn: string;
          nameZh: string;
          topWeight: number;
          topReps: number;
          avgRpe: number;
          role?: string;
          workingSets?: number;
          plannedRpe?: number;
        }> = [];

        for (const ex of exercises) {
          if (ex.notes && PAIN_TAG_RE.test(ex.notes)) {
            genHasPain = true;
          }
          const sets = await getWorkoutSets(db, ex.id);
          const exerciseMeta = exerciseById.get(ex.exerciseId);

          // 有效工作组（不要求填写重量），用于肌群容量统计
          const completedSets = sets.filter((s) => s.completed && !s.isWarmup);
          for (const s of sets) {
            if (s.notes && PAIN_TAG_RE.test(s.notes)) {
              genHasPain = true;
            }
          }
          for (const s of completedSets) {
            if (
              typeof s.actualRpe === 'number' &&
              s.actualRpe > 0 &&
              typeof s.plannedRpe === 'number' &&
              s.plannedRpe > 0
            ) {
              genRpeDevSum += s.actualRpe - s.plannedRpe;
              genRpeDevCount += 1;
            }
            if (
              typeof s.plannedReps === 'number' &&
              s.plannedReps > 0 &&
              typeof s.actualReps === 'number' &&
              s.actualReps < s.plannedReps
            ) {
              genMissedReps += 1;
            }
          }
          if (exerciseMeta?.muscleGroups?.length && completedSets.length > 0) {
            for (const muscle of exerciseMeta.muscleGroups) {
              muscleSetCounts.set(muscle, (muscleSetCounts.get(muscle) ?? 0) + completedSets.length);
            }
          }

          const completed = completedSets.filter(
            (s) => typeof s.actualReps === 'number' && s.actualReps > 0,
          );
          if (completed.length === 0) continue;
          const topSet = completed.reduce((a, b) => ((a.actualWeight ?? 0) > (b.actualWeight ?? 0) ? a : b));
          const rpeSets = completed.filter((s) => typeof s.actualRpe === 'number' && s.actualRpe > 0);
          const avgRpe =
            rpeSets.length > 0
              ? rpeSets.reduce((sum, s) => sum + (s.actualRpe ?? 0), 0) / rpeSets.length
              : 0;
          const plannedRpeSets = completed.filter((s) => typeof s.plannedRpe === 'number' && s.plannedRpe > 0);
          const avgPlannedRpe =
            plannedRpeSets.length > 0
              ? Math.round(
                  (plannedRpeSets.reduce((sum, s) => sum + (s.plannedRpe ?? 0), 0) / plannedRpeSets.length) * 10,
                ) / 10
              : null;
          mainLifts.push({
            nameEn: exerciseMeta?.nameEn ?? ex.exerciseId,
            nameZh: exerciseMeta?.nameZh || exerciseMeta?.nameEn || ex.exerciseId,
            topWeight: topSet.actualWeight ?? 0,
            topReps: topSet.actualReps ?? 0,
            avgRpe: Math.round(avgRpe * 10) / 10,
            ...(exerciseMeta?.role ? { role: exerciseMeta.role } : {}),
            workingSets: completed.length,
            ...(avgPlannedRpe !== null ? { plannedRpe: avgPlannedRpe } : {}),
          });
        }

        const rawCompletion = w.completionRate ?? 0;
        return {
          date: w.date,
          durationSeconds: w.durationSeconds ?? 0,
          totalVolume: w.totalVolume ?? 0,
          completionRate: rawCompletion > 1 ? rawCompletion / 100 : rawCompletion,
          mainLifts,
        };
      }));

      const muscleGroupSets = Array.from(muscleSetCounts.entries())
        .map(([muscle, sets]) => ({ muscle, sets }))
        .sort((a, b) => b.sets - a.sets);

      const [bw, nutritionRows, formTrends, currentCycleRaw, freshRecovery] = await Promise.all([
        getBodyweightByDateRange(db, periodStart, periodEnd),
        getNutritionByDateRange(db, periodStart, periodEnd).catch(() => [] as NutritionEntry[]),
        aggregateFormTrendsByDateRange(db, periodStart, periodEnd).catch(() => []),
        getCurrentCycle(db).catch(() => null),
        getMuscleRecoveryReport(db, periodDayCount).catch(() => muscleRecovery),
      ]);
      const currentCycle = currentCycleRaw as unknown as
        | { programId?: string | null; currentPhase?: string | null; currentWeek?: number | null }
        | null;
      const programIdForOutcomes = currentCycle?.programId ?? activeCycle?.programId ?? null;
      const freshOutcomes = programIdForOutcomes
        ? await getRecentInterventionOutcomes(db, programIdForOutcomes, 5).catch(
            () => interventionOutcomes,
          )
        : interventionOutcomes;
      setInterventionOutcomes(freshOutcomes);
      setMuscleRecovery(freshRecovery);
      const bodyweightEntries = bw.map((e) => ({ date: e.date, bodyweight: e.bodyweight }));

      const fallbackBodyweight = bodyweightEntries[bodyweightEntries.length - 1]?.bodyweight ?? null;
      const trainingDaysPerWeek = Math.min(7, periodTrainingDates.size);
      const {
        fullTargets,
        cyclingMode,
        rolloverMode,
        dayTypeCalories: dayTypeCalorieTargets,
      } = resolveBaselineNutritionTargets({
        profile,
        latestBodyweightKg: latestBodyweightKg ?? fallbackBodyweight,
        trainingDaysPerWeek,
      });

      const adaptiveTdeeSummary = adaptiveTdee
        ? {
            windowDays: adaptiveTdee.windowDays,
            anchorDate: adaptiveTdee.anchorDate,
            confidence: adaptiveTdee.confidence,
            estimatedTdee: adaptiveTdee.estimatedTdee,
            currentBaseCalorieTarget: adaptiveTdee.currentBaseCalorieTarget,
            recommendedCalorieTarget: adaptiveTdee.recommendedCalorieTarget,
            recommendedDeltaKcal: adaptiveTdee.recommendedDeltaKcal,
            shouldAdjust: adaptiveTdee.shouldAdjust,
            avgValidDailyCalories: adaptiveTdee.avgValidDailyCalories,
            completeNutritionDays: adaptiveTdee.completeNutritionDays,
            ignoredPartialNutritionDays: adaptiveTdee.ignoredPartialNutritionDays,
            nutritionCoverageRate: adaptiveTdee.nutritionCoverageRate,
            weightDaysCount: adaptiveTdee.weightDaysCount,
            trendSpanDays: adaptiveTdee.trendSpanDays,
            startTrendWeightKg: adaptiveTdee.startTrendWeightKg,
            endTrendWeightKg: adaptiveTdee.endTrendWeightKg,
            weeklyWeightChangeKg: adaptiveTdee.weeklyWeightChangeKg,
            weeklyWeightChangePct: adaptiveTdee.weeklyWeightChangePct,
            targetWeeklyWeightRatePct: adaptiveTdee.targetWeeklyWeightRatePct,
            rateGapPct: adaptiveTdee.rateGapPct,
            missingWeightDaysForHigh: adaptiveTdee.missingWeightDaysForHigh,
            missingNutritionDaysForHigh: adaptiveTdee.missingNutritionDaysForHigh,
            reasonCode: adaptiveTdee.reasonCode,
          }
        : null;

      const requestDecision = evaluateWeeklyDecision({
        locale: isZh ? 'zh' : 'en',
        completedSessionsCount: sessions.length,
        completionRate:
          sessions.length > 0
            ? sessions.reduce((sum, s) => sum + s.completionRate, 0) / sessions.length
            : null,
        avgRpeDeviation:
          genRpeDevCount > 0 ? Math.round((genRpeDevSum / genRpeDevCount) * 10) / 10 : null,
        missedRepsCount: genMissedReps,
        hasPain: genHasPain,
        muscleRecovery: freshRecovery,
        dailyNutritionLogs: buildDailyNutritionEvidence(nutritionRows, periodTrainingDates),
        fallbackCalorieTarget: fullTargets.calorieTarget,
        fallbackProteinTarget: fullTargets.proteinTarget,
        adaptiveTdee,
      });

      const clampedOutcomes = freshOutcomes.slice(0, 10).map((item) => ({
        appliedAt: clampText(item.appliedAt, 40),
        triggerType: clampText(item.triggerType, 60),
        summary: clampText(
          (isZh ? item.attributionZh : item.attributionEn) || item.summary,
          240,
        ),
        verdict: item.verdict,
      }));

      setStreamChars(0);
      const res = await requestWeeklyReview(
        {
          sessions,
          bodyweightEntries,
          nutritionTargets: {
            proteinTarget: fullTargets.proteinTarget,
            calorieTarget: fullTargets.calorieTarget,
            fatTarget: fullTargets.fatTargetGrams,
            fatFloor: fullTargets.fatFloorGrams,
            carbTarget: fullTargets.carbTargetGrams,
            goal: fullTargets.goal,
            cyclingMode,
            rolloverMode,
            trainingDayCalories: dayTypeCalorieTargets.training,
            restDayCalories: dayTypeCalorieTargets.rest,
            weeklyBudgetCalories: Math.round(fullTargets.calorieTarget * periodDayCount),
          },
          ...(currentCycle?.currentPhase ? { currentPhase: currentCycle.currentPhase } : {}),
          ...(typeof currentCycle?.currentWeek === 'number' ? { weekNumber: currentCycle.currentWeek } : {}),
          ...(muscleGroupSets.length > 0 ? { muscleGroupSets } : {}),
          ...(nutritionRows.length > 0
            ? {
                nutritionEntries: nutritionRows.map((entry) => ({
                  date: entry.date,
                  totalCalories: entry.totalCalories,
                  totalProtein: entry.totalProtein,
                  totalCarbs: entry.totalCarbs,
                  totalFat: entry.totalFat,
                  statusTags: (entry.statusTags ?? []).map((tag) => getStatusTagLabel(tag, isZh)),
                  dayType:
                    entry.dayTypeOverride ??
                    (periodTrainingDates.has(entry.date) ? 'training' : 'rest'),
                  isPartialLog: entry.isPartialLog === true,
                })),
              }
            : {}),
          ...(adaptiveTdeeSummary ? { adaptiveTdeeSummary } : {}),
          ...(formTrends.length > 0 ? { formAnalysisSummary: formTrends } : {}),
          unifiedWeeklyDecision: {
            primaryCause: requestDecision.primaryCause,
            headline: clampText(requestDecision.headline, 240),
            rationale: clampText(requestDecision.rationale, 600),
            nutritionAdherencePct: requestDecision.nutritionAdherencePct,
            avgMuscleReadinessPct: requestDecision.avgMuscleReadinessPct,
          },
          ...(clampedOutcomes.length > 0 ? { interventionOutcomes: clampedOutcomes } : {}),
        },
        {
          onStreamProgress: (progress) => setStreamChars(progress.chars),
        },
      );
      setPeriodNutrition(nutritionRows);
      setPeriod({ start: periodStart, end: periodEnd });

      const normalized = normalizeWeeklyReview(res.data);
      if (!normalized) {
        showAlert(t('common.error'), t('reviewExtras.failedToGenerate'));
        return;
      }

      setReview(normalized);
      const saved = await saveWeeklyReview(db, {
        periodStart,
        periodEnd,
        status: 'generated',
        reviewJson: JSON.stringify(normalized),
      });
      setGeneratedAt(saved.generatedAt);
      setViewingHistoryId(null);
      // Refresh history list
      getAllWeeklyReviews(db).then(setSavedReviews);
    } catch (err) {
      showAlert(t('common.error'), err instanceof Error ? err.message : t('reviewExtras.failedToGenerate'));
    } finally {
      setIsLoading(false);
      setStreamChars(0);
    }
  }, [
    db,
    activePeriod,
    t,
    profile,
    latestBodyweightKg,
    isZh,
    trainingDatesSet,
    adaptiveTdee,
    activeCycle,
    muscleRecovery,
    interventionOutcomes,
  ]);

  const handleViewHistoryReview = useCallback(async (id: string) => {
    if (!db) return;
    const all = await getAllWeeklyReviews(db);
    const found = all.find((r) => r.id === id);
    if (!found) return;
    const normalized = normalizeWeeklyReview(found.reviewJson);
    if (!normalized) return;
    setReview(normalized);
    setPeriod({ start: found.periodStart, end: found.periodEnd });
    setGeneratedAt(found.generatedAt);
    setViewingHistoryId(id);
    setShowHistory(false);
  }, [db]);

  const handleDeleteReview = useCallback(async (reviewItem: WeeklyReview) => {
    if (!db) return;
    const periodLabel = `${reviewItem.periodStart} → ${reviewItem.periodEnd}`;
    confirmAction(
      t('review.deleteReport'),
      t('review.deleteReportConfirm', { period: periodLabel }),
      async () => {
        await deleteWeeklyReview(db, reviewItem.id);
        const updated = savedReviews.filter((r) => r.id !== reviewItem.id);
        setSavedReviews(updated);
        // If deleting the currently-viewed review, clear it and load latest
        if (viewingHistoryId === reviewItem.id || (!viewingHistoryId && review && period?.start === reviewItem.periodStart)) {
          const latest = updated.length > 0 ? updated[0] : null;
          const normalizedLatest = latest ? normalizeWeeklyReview(latest.reviewJson) : null;
          if (latest && normalizedLatest) {
            setReview(normalizedLatest);
            setPeriod({ start: latest.periodStart, end: latest.periodEnd });
            setGeneratedAt(latest.generatedAt);
          } else {
            setReview(null);
            setPeriod(null);
            setGeneratedAt(null);
          }
          setViewingHistoryId(null);
        }
      },
    );
  }, [db, savedReviews, viewingHistoryId, review, period, t]);

  const handleBackToLatest = useCallback(async () => {
    if (!db) return;
    const latest = await getLatestWeeklyReview(db);
    const normalizedLatest = latest ? normalizeWeeklyReview(latest.reviewJson) : null;
    if (latest && normalizedLatest) {
      setReview(normalizedLatest);
      setPeriod({ start: latest.periodStart, end: latest.periodEnd });
      setGeneratedAt(latest.generatedAt);
    } else {
      setReview(null);
      setPeriod(null);
      setGeneratedAt(null);
    }
    setViewingHistoryId(null);
  }, [db]);

  const handleApplyCalibration = useCallback(async () => {
    if (!db) return;
    const calibration = review?.nutritionCalibration;
    const proposed = calibration?.proposedTargets;
    if (!calibration || !proposed) return;

    setIsApplying(true);
    try {
      const previousSnapshot = buildTargetSnapshot(profile);

      const nextPatch: Partial<Profile> = {};
      if (proposed.calorieTarget !== undefined) nextPatch.calorieTarget = proposed.calorieTarget;
      if (proposed.proteinTarget !== undefined) nextPatch.proteinTargetGrams = proposed.proteinTarget;
      if (proposed.fatTarget !== undefined) nextPatch.fatTargetGrams = proposed.fatTarget;
      if (proposed.carbTarget !== undefined) nextPatch.carbTargetGrams = proposed.carbTarget;
      if (proposed.trainingDayCalorieBoostPct !== undefined) {
        nextPatch.trainingDayCalorieBoostPct = proposed.trainingDayCalorieBoostPct;
      }

      if (adaptiveTdee?.confidence === 'high' && adaptiveTdee.estimatedTdee) {
        nextPatch.estimatedTdee = adaptiveTdee.estimatedTdee;
        nextPatch.tdeeUpdatedAt = new Date().toISOString();
      }

      await updateProfile(db, nextPatch);
      setProfile((prev) => (prev ? { ...prev, ...nextPatch } : prev));

      const nextSnapshot = applyPatchToTargetSnapshot(previousSnapshot, nextPatch);

      const previousTargetsJson = JSON.stringify(previousSnapshot);
      const nextTargetsJson = JSON.stringify(nextSnapshot);

      await addNutritionTargetHistory(db, {
        source: 'ai_weekly_calibration',
        reason: calibration.reasoning,
        previousTargetsJson,
        nextTargetsJson,
      });

      const refreshed = await getLatestNutritionTargetHistory(db).catch(() => null);
      const refreshedAi =
        refreshed && refreshed.source === 'ai_weekly_calibration' ? refreshed : null;
      setLatestCalibrationHistory(refreshedAi);
      setAppliedJustNow(true);
    } catch (err) {
      showAlert(t('common.error'), err instanceof Error ? err.message : '');
    } finally {
      setIsApplying(false);
    }
  }, [db, review, profile, adaptiveTdee, t]);

  const handleRollbackCalibration = useCallback(async () => {
    if (!db || !latestCalibrationHistory) return;
    setIsRollingBack(true);
    try {
      const prevPatch = parseTargetSnapshotPatch(
        latestCalibrationHistory.previousTargetsJson,
      );
      await updateProfile(db, prevPatch);
      setProfile((prev) => (prev ? { ...prev, ...prevPatch } : prev));

      await deleteNutritionTargetHistory(db, latestCalibrationHistory.id);

      const refreshed = await getLatestNutritionTargetHistory(db).catch(() => null);
      const refreshedAi =
        refreshed && refreshed.source === 'ai_weekly_calibration' ? refreshed : null;
      setLatestCalibrationHistory(refreshedAi);
      setAppliedJustNow(false);
    } catch (err) {
      showAlert(t('common.error'), err instanceof Error ? err.message : '');
    } finally {
      setIsRollingBack(false);
    }
  }, [db, latestCalibrationHistory, t]);

  const handleRollbackPlanAdjustment = useCallback(() => {
    if (!db || !latestPlanAdjustment || isRollingBackPlan) return;
    confirmAction(
      isZh ? '撤销上次计划调整' : 'Undo Last Plan Adjustment',
      isZh
        ? `将恢复上次校准前的训练组重量、RPE 或周次结构：\n${latestPlanAdjustment.summaryText}`
        : `Restore planned sets, RPE, and week structure before the last adjustment:\n${latestPlanAdjustment.summaryText}`,
      async () => {
        setIsRollingBackPlan(true);
        try {
          await rollbackPlanAdjustment(db, latestPlanAdjustment.id);
          await refreshPlanCalibration();
        } catch (err) {
          showAlert(
            t('common.error'),
            err instanceof Error
              ? err.message
              : isZh
                ? '撤销计划调整失败'
                : 'Failed to undo plan adjustment',
          );
        } finally {
          setIsRollingBackPlan(false);
        }
      },
    );
  }, [db, latestPlanAdjustment, isRollingBackPlan, isZh, refreshPlanCalibration, t]);

  const showPlanCalibrationCard = Boolean(activeCycle && (planProposal || latestPlanAdjustment));

  const currentCalibrationTargets = useMemo(() => {
    const { fullTargets: full } = resolveBaselineNutritionTargets({
      profile,
      latestBodyweightKg,
    });
    return {
      calorieTarget: full.calorieTarget,
      proteinTarget: full.proteinTarget,
      fatTarget: full.fatTargetGrams,
      carbTarget: full.carbTargetGrams,
      ...(profile?.trainingDayCalorieBoostPct !== undefined
        ? { trainingDayCalorieBoostPct: profile.trainingDayCalorieBoostPct }
        : {}),
    };
  }, [profile, latestBodyweightKg]);

  const weeklyDecision = useMemo(() => {
    const proposed = review?.nutritionCalibration?.proposedTargets;
    const proposedCalorieDeltaKcal =
      typeof proposed?.calorieTarget === 'number' &&
      Number.isFinite(proposed.calorieTarget)
        ? proposed.calorieTarget - currentCalibrationTargets.calorieTarget
        : adaptiveTdee?.recommendedDeltaKcal ?? null;

    const currentBoostPct =
      currentCalibrationTargets.trainingDayCalorieBoostPct === undefined
        ? 0
        : Math.abs(currentCalibrationTargets.trainingDayCalorieBoostPct) <= 1
          ? currentCalibrationTargets.trainingDayCalorieBoostPct * 100
          : currentCalibrationTargets.trainingDayCalorieBoostPct;
    const proposedBoostPct =
      proposed?.trainingDayCalorieBoostPct === undefined
        ? undefined
        : Math.abs(proposed.trainingDayCalorieBoostPct) <= 1
          ? proposed.trainingDayCalorieBoostPct * 100
          : proposed.trainingDayCalorieBoostPct;

    const hasMacroTargetChange = Boolean(
      (typeof proposed?.proteinTarget === 'number' &&
        Math.abs(proposed.proteinTarget - currentCalibrationTargets.proteinTarget) >= 1) ||
        (typeof proposed?.fatTarget === 'number' &&
          Math.abs(proposed.fatTarget - currentCalibrationTargets.fatTarget) >= 1) ||
        (typeof proposed?.carbTarget === 'number' &&
          Math.abs(proposed.carbTarget - currentCalibrationTargets.carbTarget) >= 1) ||
        (proposedBoostPct !== undefined &&
          Math.abs(proposedBoostPct - currentBoostPct) >= 0.5),
    );

    return evaluateWeeklyDecision({
      locale: isZh ? 'zh' : 'en',
      completedSessionsCount: periodWorkoutSignals.completedSessionsCount,
      completionRate: periodWorkoutSignals.completionRate,
      avgRpeDeviation: periodWorkoutSignals.avgRpeDeviation,
      missedRepsCount: periodWorkoutSignals.missedRepsCount,
      hasPain: periodWorkoutSignals.hasPain,
      muscleRecovery,
      dailyNutritionLogs: buildDailyNutritionEvidence(
        periodNutrition,
        trainingDatesSet,
      ),
      fallbackCalorieTarget: currentCalibrationTargets.calorieTarget,
      fallbackProteinTarget: currentCalibrationTargets.proteinTarget,
      adaptiveTdee,
      proposedCalorieDeltaKcal,
      hasMacroTargetChange,
    });
  }, [
    isZh,
    periodWorkoutSignals,
    muscleRecovery,
    periodNutrition,
    trainingDatesSet,
    currentCalibrationTargets,
    adaptiveTdee,
    review,
  ]);

  const decisionBadge = useMemo(
    () => getCauseBadgeMeta(weeklyDecision.primaryCause, isZh, theme),
    [weeklyDecision.primaryCause, isZh, theme],
  );

  const formatDate = (dateStr: string) => {
    try {
      return new Date(dateStr).toLocaleString();
    } catch {
      return dateStr;
    }
  };

  const reviewTabOptions = useMemo(
    () => [
      { value: 'report' as const, label: t('review.weeklyReview') },
      { value: 'history' as const, label: t('review.reportHistory') },
    ],
    [t],
  );

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="push">
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
      <View style={[styles.navBar, { paddingTop: insets.top }]}>
        <View style={[styles.navBarInner, isWideLayout && styles.navBarInnerWide]}>
          <Pressable
            style={styles.backButton}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as Href))}
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
          >
            <Text style={styles.backButtonText}>‹ {t('common.back')}</Text>
          </Pressable>
          <Text style={styles.navTitle} numberOfLines={1}>
            {isZh ? 'AI 周报' : 'AI Weekly Review'}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          isWideLayout && styles.contentWide,
          {
            paddingHorizontal: isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg,
            paddingBottom: (isDesktop ? spacing.xxl : spacing.dockBottomInset) + insets.bottom,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.periodHeaderBlock}>
          <Text style={styles.subtitle}>
            {period ? t('reviewExtras.aiAnalysisPeriod', { start: period.start, end: period.end }) : t('reviewExtras.aiPoweredAnalysis')}
          </Text>
          {generatedAt ? <Text style={styles.generatedText}>{t('reviewExtras.savedReview')} {new Date(generatedAt).toLocaleString()}</Text> : null}
        </View>

        <View style={styles.tabSwitcherWrap}>
          <SegmentedSlider
            options={reviewTabOptions}
            value={showHistory ? 'history' : 'report'}
            onChange={(next) => setShowHistory(next === 'history')}
            testID="review-tab-switcher"
          />
        </View>

        {!showHistory ? (
          <>
            {/* Unified Weekly Decision Card — single non-contradictory diagnosis */}
            <Card
              variant="glass"
              padding={spacing.lg}
              style={styles.decisionCard}
              testID="weekly-unified-decision-card"
            >
              <View style={styles.decisionContent}>
                <View style={styles.decisionHeader}>
                  <Text style={styles.decisionEyebrow} numberOfLines={1}>
                    {isZh ? '本周综合决策' : 'Unified Weekly Decision'}
                  </Text>
                  {!isContextLoading ? (
                    <View
                      testID="weekly-decision-cause-badge"
                      style={[
                        styles.decisionCauseBadge,
                        {
                          backgroundColor: decisionBadge.bg,
                          borderColor: decisionBadge.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.decisionCauseText,
                          { color: decisionBadge.fg },
                        ]}
                        numberOfLines={1}
                      >
                        {decisionBadge.label}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {isContextLoading ? (
                  <View style={styles.decisionLoadingRow}>
                    <ActivityIndicator size="small" color={theme.primary} />
                    <Text style={styles.decisionLoadingText}>
                      {isZh
                        ? '正在读取本周训练与饮食数据...'
                        : 'Loading weekly training & nutrition context...'}
                    </Text>
                  </View>
                ) : (
                  <>
                    <Text
                      testID="weekly-decision-headline"
                      style={styles.decisionHeadline}
                    >
                      {weeklyDecision.headline}
                    </Text>
                    <Text style={styles.decisionRationale}>
                      {weeklyDecision.rationale}
                    </Text>

                    <View style={styles.decisionMetricsStrip}>
                      <View style={styles.decisionMetricCell}>
                        <Text style={styles.decisionMetricLabel} numberOfLines={1}>
                          {isZh ? '饮食达标' : 'Fueling'}
                        </Text>
                        <Text style={styles.decisionMetricValue} numberOfLines={1}>
                          {weeklyDecision.nutritionAdherencePct !== null
                            ? `${Math.round(weeklyDecision.nutritionAdherencePct)}%`
                            : '—'}
                        </Text>
                      </View>
                      <View style={styles.decisionMetricDivider} />
                      <View style={styles.decisionMetricCell}>
                        <Text style={styles.decisionMetricLabel} numberOfLines={1}>
                          {isZh ? '肌群恢复' : 'Readiness'}
                        </Text>
                        <Text style={styles.decisionMetricValue} numberOfLines={1}>
                          {weeklyDecision.avgMuscleReadinessPct !== null
                            ? `${Math.round(weeklyDecision.avgMuscleReadinessPct)}%`
                            : '—'}
                        </Text>
                      </View>
                      <View style={styles.decisionMetricDivider} />
                      <View style={styles.decisionMetricCell}>
                        <Text style={styles.decisionMetricLabel} numberOfLines={1}>
                          {isZh ? '完成训练' : 'Sessions'}
                        </Text>
                        <Text style={styles.decisionMetricValue} numberOfLines={1}>
                          {`${weeklyDecision.signalsSummary.completedSessions}`}
                        </Text>
                      </View>
                    </View>

                    {weeklyDecision.recommendedActions.length > 0 ? (
                      <View style={styles.decisionActionsList}>
                        {weeklyDecision.recommendedActions.map((action, idx) => (
                          <View
                            key={`${action.kind}-${idx}`}
                            style={[
                              styles.decisionActionRow,
                              idx > 0 && styles.decisionActionDivider,
                            ]}
                          >
                            <View style={styles.decisionActionTop}>
                              <View style={styles.decisionActionKindBadge}>
                                <Text style={styles.decisionActionKindText}>
                                  {formatActionKindLabel(action.kind, isZh)}
                                </Text>
                              </View>
                              <Text style={styles.decisionActionTitle}>
                                {action.title}
                              </Text>
                            </View>
                            <Text style={styles.decisionActionDetail}>
                              {action.detail}
                            </Text>
                          </View>
                        ))}
                      </View>
                    ) : null}
                  </>
                )}
              </View>
            </Card>

            {/* Recent Applied Intervention Outcome Attribution */}
            {interventionOutcomes.length > 0 ? (
              <Card
                variant="outlined"
                padding={spacing.lg}
                style={styles.outcomesCard}
                testID="weekly-intervention-outcomes-card"
              >
                <View style={styles.outcomesHeader}>
                  <Text style={styles.outcomesTitle}>
                    {isZh ? '近期调整成效追踪' : 'Recent Adjustment Outcomes'}
                  </Text>
                  <Text style={styles.outcomesCount}>
                    {`${interventionOutcomes.length}`}
                  </Text>
                </View>
                {interventionOutcomes.map((item, idx) => {
                  const verdictMeta = getInterventionVerdictMeta(
                    item.verdict,
                    isZh,
                    theme,
                  );
                  const attributionText =
                    (isZh ? item.attributionZh : item.attributionEn) ||
                    item.summary;
                  const hasRpeDelta =
                    item.rpeDeviationBefore !== null &&
                    item.rpeDeviationAfter !== null;

                  return (
                    <View
                      key={item.historyId}
                      testID={`intervention-outcome-row-${item.historyId}`}
                      style={[
                        styles.outcomeRow,
                        idx > 0 && styles.outcomeRowDivider,
                      ]}
                    >
                      <View style={styles.outcomeTopRow}>
                        <View
                          style={[
                            styles.outcomeVerdictBadge,
                            {
                              backgroundColor: verdictMeta.bg,
                              borderColor: verdictMeta.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.outcomeVerdictText,
                              { color: verdictMeta.fg },
                            ]}
                          >
                            {verdictMeta.label}
                          </Text>
                        </View>
                        <Text style={styles.outcomeMetaText} numberOfLines={1}>
                          {item.appliedAt.slice(0, 10)}
                        </Text>
                        {hasRpeDelta ? (
                          <Text style={styles.outcomeRpeDelta} numberOfLines={1}>
                            {`RPE ${formatSignedRpe(item.rpeDeviationBefore!)} → ${formatSignedRpe(item.rpeDeviationAfter!)}`}
                          </Text>
                        ) : null}
                      </View>
                      <Text style={styles.outcomeSummaryText}>
                        {attributionText}
                      </Text>
                    </View>
                  );
                })}
              </Card>
            ) : null}

            {/* Weekly nutrition & target adherence summary */}
            <View style={styles.nutritionSummaryCard}>
              <WeeklyNutritionSummaryCard
                entries={periodNutrition}
                profile={profile}
                latestBodyweightKg={latestBodyweightKg}
                totalDays={periodDays}
                isZh={isZh}
                adaptiveTdee={adaptiveTdee}
                trainingDatesSet={trainingDatesSet}
              />
            </View>

            {/* Back to Latest button when viewing historical report */}
            {viewingHistoryId && (
              <View style={[styles.ctaWrap, isWideLayout && styles.ctaStackWide]}>
                <Button title={t('review.backToLatest')} onPress={handleBackToLatest} variant="secondary" size="sm" fullWidth />
              </View>
            )}

            {/* Empty state when no review exists for the current period */}
            {showEmptyState && (
              <Card variant="outlined" style={styles.card}>
                <Text style={styles.emptyStateTitle}>
                  {t('review.noReviewYetTitle', {
                    defaultValue: isZh ? '暂无周报' : 'No Review Yet',
                  })}
                </Text>
                <Text style={styles.emptyText}>
                  {t('reviewExtras.noReviewGeneratedYet', {
                    defaultValue: isZh
                      ? `还没有为 ${activePeriod.start} → ${activePeriod.end} 生成周报。生成 AI 周报，或先从日历选择日期范围。`
                      : `No review generated for ${activePeriod.start} → ${activePeriod.end} yet. Generate an AI weekly review or pick a date range from Calendar.`,
                    start: activePeriod.start,
                    end: activePeriod.end,
                  })}
                </Text>
                <View style={[styles.emptyStateActions, isWideLayout && styles.emptyStateActionsWide]}>
                  <View style={isWideLayout ? styles.emptyStateBtnSlot : undefined}>
                    <Button
                      title={isZh ? '生成本周周报' : 'Generate Weekly Review'}
                      onPress={handleGenerateReview}
                      size="md"
                      disabled={!db}
                      fullWidth
                    />
                  </View>
                  <View style={isWideLayout ? styles.emptyStateBtnSlot : undefined}>
                    <Button
                      title={t('review.selectFromCalendar')}
                      onPress={() => router.push('/(tabs)/calendar' as Href)}
                      variant="secondary"
                      size="md"
                      fullWidth
                    />
                  </View>
                </View>
              </Card>
            )}

            {/* Standalone dynamic next-week plan calibration when no AI review is displayed yet */}
            {!review && !isLoading && showPlanCalibrationCard ? (
              <View style={styles.calibrationWrap}>
                <PlanCalibrationCard
                  isZh={isZh}
                  titleZh="下周计划动态校准"
                  titleEn="Next-Week Plan Calibration"
                  proposal={planProposal}
                  latestApplied={latestPlanAdjustment}
                  isRollingBack={isRollingBackPlan}
                  onOpenModal={() => setShowPlanModal(true)}
                  onRollback={latestPlanAdjustment ? handleRollbackPlanAdjustment : undefined}
                />
              </View>
            ) : null}

            {/* Generate & Calendar buttons when not in empty state */}
            {!showEmptyState && !isLoading && (
              <View style={[styles.actionCluster, isWideLayout && styles.ctaStackWide]}>
                {(!review || initialPeriod) && (
                  <Button
                    title={initialPeriod ? t('review.generateReviewForPeriod', { start: activePeriod.start, end: activePeriod.end }) : t('review.generateWeeklyReview')}
                    onPress={handleGenerateReview}
                    disabled={!db}
                    fullWidth
                  />
                )}
                <Button
                  title={t('review.selectFromCalendar')}
                  onPress={() => router.push('/(tabs)/calendar' as Href)}
                  variant="secondary"
                  size="md"
                  fullWidth
                />
              </View>
            )}

            {isLoading && (
              <Card style={styles.card}>
                <ActivityIndicator color={theme.primary} />
                <Text style={styles.loadingText}>
                  {streamChars > 0
                    ? (isZh ? `AI 实时生成中 · 已接收 ${streamChars} 字…` : `Streaming AI review · ${streamChars} chars…`)
                    : t('review.analyzing')}
                </Text>
              </Card>
            )}

            {review && (
              <>
                <SectionHeader title={t('review.summary')} />
                <Card style={styles.card}>
                  <Text style={styles.bodyText}>{review.weekSummary}</Text>
                </Card>

                {review.liftAnalysis.length > 0 && (
                  <>
                    <SectionHeader title={t('review.liftAnalysis')} />
                    <Card style={styles.groupedCard}>
                      {review.liftAnalysis.map((lift, idx) => (
                        <View
                          key={`${lift.lift}-${idx}`}
                          style={[
                            styles.groupedRow,
                            idx < review.liftAnalysis.length - 1 && styles.groupedRowDivider,
                          ]}
                        >
                          <View style={styles.liftRow}>
                            <Text style={styles.liftName} numberOfLines={2}>{lift.lift}</Text>
                            <View
                              style={[
                                styles.trendPill,
                                lift.trend === 'up' && styles.trendPillUp,
                                lift.trend === 'down' && styles.trendPillDown,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.trendPillText,
                                  lift.trend === 'up' && styles.trendPillTextUp,
                                  lift.trend === 'down' && styles.trendPillTextDown,
                                ]}
                              >
                                {lift.trend === 'up' ? '↑' : lift.trend === 'down' ? '↓' : '→'}
                              </Text>
                            </View>
                          </View>
                          <Text style={styles.liftAssessment}>{lift.assessment}</Text>
                        </View>
                      ))}
                    </Card>
                  </>
                )}

                {Boolean(review.volumeAndMuscleCheck) && (
                  <>
                    <SectionHeader title={t('review.volumeAndMuscleCheck')} />
                    <Card style={styles.card}>
                      <Text style={styles.bodyText}>{review.volumeAndMuscleCheck}</Text>
                    </Card>
                  </>
                )}

                {Boolean(review.bodyCompAndNutrition) && (
                  <>
                    <SectionHeader title={t('review.bodyCompAndNutrition')} />
                    <Card style={styles.card}>
                      <Text style={styles.bodyText}>{review.bodyCompAndNutrition}</Text>
                    </Card>
                  </>
                )}

                {review.nutritionCalibration ? (
                  <View style={styles.calibrationWrap}>
                    <NutritionCalibrationCard
                      isZh={isZh}
                      calibration={review.nutritionCalibration}
                      currentTargets={currentCalibrationTargets}
                      hasMeaningfulNutritionChange={
                        weeklyDecision.hasMeaningfulNutritionChange
                      }
                      isApplying={isApplying}
                      appliedJustNow={appliedJustNow}
                      canRollback={Boolean(latestCalibrationHistory)}
                      isRollingBack={isRollingBack}
                      onApply={handleApplyCalibration}
                      onRollback={handleRollbackCalibration}
                    />
                  </View>
                ) : null}

                {showPlanCalibrationCard ? (
                  <View style={styles.calibrationWrap}>
                    <PlanCalibrationCard
                      isZh={isZh}
                      titleZh="下周计划动态校准"
                      titleEn="Next-Week Plan Calibration"
                      proposal={planProposal}
                      latestApplied={latestPlanAdjustment}
                      isRollingBack={isRollingBackPlan}
                      onOpenModal={() => setShowPlanModal(true)}
                      onRollback={latestPlanAdjustment ? handleRollbackPlanAdjustment : undefined}
                    />
                  </View>
                ) : null}

                {review.fatigueSigns.length > 0 && (
                  <>
                    <SectionHeader title={t('reviewExtras.fatigueSigns')} />
                    <Card style={styles.fatigueCard}>
                      {review.fatigueSigns.map((s, i) => (
                        <View key={i} style={[styles.fatigueRow, i > 0 && styles.fatigueRowSpacing]}>
                          <View style={styles.fatigueDot} />
                          <Text style={styles.fatigueText}>{s}</Text>
                        </View>
                      ))}
                    </Card>
                  </>
                )}

                {review.suggestions.length > 0 && (
                  <>
                    <SectionHeader title={t('review.suggestions')} />
                    <Card style={styles.groupedCard}>
                      {review.suggestions.map((s, i) => (
                        <View
                          key={i}
                          style={[
                            styles.groupedRow,
                            i < review.suggestions.length - 1 && styles.groupedRowDivider,
                          ]}
                        >
                          <View style={styles.suggestionTypePill}>
                            <Text style={styles.suggestionTypePillText}>
                              {formatSuggestionType(s.type, isZh)}
                            </Text>
                          </View>
                          <Text style={styles.suggestionContent}>{s.content}</Text>
                        </View>
                      ))}
                    </Card>
                  </>
                )}

                <SectionHeader title={t('review.deload')} />
                <Card style={styles.card}>
                  <View
                    style={[
                      styles.deloadPill,
                      review.deloadRecommendation.level === 'reactive_deload' && styles.deloadPillReactive,
                      review.deloadRecommendation.level === 'local_reduce' && styles.deloadPillLocal,
                    ]}
                  >
                    <Text
                      style={[
                        styles.deloadPillText,
                        review.deloadRecommendation.level === 'reactive_deload' && styles.deloadPillTextReactive,
                        review.deloadRecommendation.level === 'local_reduce' && styles.deloadPillTextLocal,
                      ]}
                    >
                      {t(resolveDeloadLevelTranslationKey(review.deloadRecommendation.level))}
                    </Text>
                  </View>
                  <Text style={styles.bodyText}>{review.deloadRecommendation.reasoning}</Text>
                  {review.deloadRecommendation.prescription ? (
                    <View style={styles.deloadPrescriptionBox}>
                      <Text style={styles.deloadPrescriptionLabel}>{t('review.deloadPrescription')}</Text>
                      <Text style={styles.deloadPrescriptionText}>{review.deloadRecommendation.prescription}</Text>
                    </View>
                  ) : null}
                </Card>

                <SectionHeader title={t('review.nextWeekFocus')} />
                <Card style={styles.card}>
                  <Text style={styles.bodyText}>{review.nextWeekFocus}</Text>
                </Card>

                <View style={[styles.ctaWrap, isWideLayout && styles.ctaStackWide]}>
                  <Button title={t('review.generateNewReview')} onPress={handleGenerateReview} variant="secondary" fullWidth />
                </View>
              </>
            )}
          </>
        ) : (
          <View style={styles.historySection}>
            {savedReviews.length === 0 ? (
              <Card variant="tonal" style={styles.card}>
                <Text style={styles.emptyText}>{t('review.noSavedReports')}</Text>
              </Card>
            ) : (
              savedReviews.map((item) => (
                <Card key={item.id} variant="outlined" style={styles.historyCard}>
                  <View style={styles.historyRow}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        style={styles.historyPeriod}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.82}
                      >
                        {formatPeriodRange(item.periodStart, item.periodEnd)}
                      </Text>
                      <Text style={styles.historyDate} numberOfLines={1}>{formatDate(item.generatedAt)}</Text>
                    </View>
                    <View style={styles.historyActions}>
                      <Button
                        title={t('review.viewReport')}
                        size="sm"
                        variant="secondary"
                        onPress={() => handleViewHistoryReview(item.id)}
                      />
                      <Button
                        title={t('review.deleteReport')}
                        size="sm"
                        variant="dangerSoft"
                        onPress={() => handleDeleteReview(item)}
                      />
                    </View>
                  </View>
                </Card>
              ))
            )}
          </View>
        )}
      </ScrollView>
      <PlanAdjustmentModal
        visible={showPlanModal && Boolean(activeCycle)}
        db={db}
        programId={activeCycle?.programId ?? null}
        isZh={isZh}
        initialScope="next_week"
        triggerSource="weekly_review"
        initialProposal={planProposal}
        allowScopeSwitch={true}
        onClose={() => setShowPlanModal(false)}
        onApplied={() => {
          void refreshPlanCalibration();
        }}
        onRolledBack={() => {
          void refreshPlanCalibration();
        }}
      />
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

function createStyles(theme: ReturnType<typeof useThemeColors>) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    navBar: {
      backgroundColor: 'transparent',
      borderBottomWidth: 1,
      borderBottomColor: theme.divider,
    },
    navBarInner: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.sm,
      paddingBottom: spacing.sm,
    },
    navBarInnerWide: {
      maxWidth: 860,
      width: '100%',
      alignSelf: 'center',
    },
    backButton: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
    },
    backButtonText: {
      ...typography.body,
      color: theme.primary,
      fontWeight: '600',
    },
    navTitle: {
      flex: 1,
      ...typography.headline,
      fontWeight: '600',
      color: theme.textPrimary,
      textAlign: 'center',
      paddingRight: spacing.lg,
    },
    content: { padding: spacing.lg, paddingBottom: spacing.dockBottomInset },
    contentWide: { maxWidth: 860, width: '100%', alignSelf: 'center' },
    periodHeaderBlock: { marginBottom: spacing.md },
    subtitle: { ...typography.body, fontWeight: '400', color: theme.textSecondary },
    generatedText: { ...typography.footnote, fontWeight: '400', color: theme.textTertiary, marginTop: spacing.xs },
    tabSwitcherWrap: { marginBottom: spacing.lg },
    decisionCard: { marginBottom: spacing.md },
    decisionContent: { gap: spacing.sm + 2 },
    decisionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    decisionEyebrow: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '600',
      flex: 1,
      minWidth: 0,
    },
    decisionLoadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.xs,
    },
    decisionLoadingText: {
      ...typography.footnote,
      color: theme.textSecondary,
      flex: 1,
      minWidth: 0,
    },
    decisionCauseBadge: {
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
      flexShrink: 0,
    },
    decisionCauseText: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '700',
    },
    decisionHeadline: {
      ...typography.headline,
      fontWeight: '700',
      color: theme.textPrimary,
      lineHeight: 23,
    },
    decisionRationale: {
      fontSize: 13.5,
      lineHeight: 20,
      color: theme.textSecondary,
    },
    decisionMetricsStrip: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.md,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.sm,
    },
    decisionMetricCell: {
      flex: 1,
      alignItems: 'center',
      gap: 2,
      minWidth: 0,
    },
    decisionMetricDivider: {
      width: StyleSheet.hairlineWidth,
      height: 28,
      backgroundColor: theme.divider,
    },
    decisionMetricLabel: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '600',
      color: theme.textTertiary,
    },
    decisionMetricValue: {
      fontSize: 16,
      lineHeight: 21,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    decisionActionsList: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      paddingTop: spacing.xs,
    },
    decisionActionRow: {
      paddingVertical: spacing.sm,
      gap: 4,
    },
    decisionActionDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    decisionActionTop: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    decisionActionKindBadge: {
      paddingHorizontal: 6,
      paddingVertical: 2,
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
    },
    decisionActionKindText: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '600',
      color: theme.primary,
    },
    decisionActionTitle: {
      flex: 1,
      minWidth: 0,
      fontSize: 13.5,
      lineHeight: 19,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    decisionActionDetail: {
      fontSize: 12.5,
      lineHeight: 18,
      color: theme.textSecondary,
    },
    outcomesCard: { marginBottom: spacing.md },
    outcomesHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: spacing.xs,
    },
    outcomesTitle: {
      ...typography.headline,
      fontWeight: '700',
      color: theme.textPrimary,
    },
    outcomesCount: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '700',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    outcomeRow: {
      paddingVertical: spacing.sm,
      gap: 4,
    },
    outcomeRowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    outcomeTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    outcomeVerdictBadge: {
      paddingHorizontal: spacing.sm,
      paddingVertical: 2,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
    },
    outcomeVerdictText: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '700',
    },
    outcomeMetaText: {
      fontSize: 12,
      lineHeight: 16,
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    outcomeRpeDelta: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '600',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    outcomeSummaryText: {
      fontSize: 13,
      lineHeight: 19,
      color: theme.textPrimary,
    },
    nutritionSummaryCard: { marginBottom: spacing.md },
    calibrationWrap: { marginBottom: spacing.md },
    actionCluster: { gap: spacing.sm, marginBottom: spacing.md },
    ctaWrap: { marginBottom: spacing.md },
    ctaStackWide: { maxWidth: 480, width: '100%' },
    historySection: { gap: spacing.sm },
    card: { marginBottom: spacing.md },
    groupedCard: {
      marginBottom: spacing.md,
      padding: 0,
      paddingHorizontal: 0,
      paddingVertical: 0,
    },
    groupedRow: {
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    groupedRowDivider: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.borderLight,
    },
    loadingText: { ...typography.callout, color: theme.textSecondary, textAlign: 'center', marginTop: spacing.sm },
    bodyText: { fontSize: 14, lineHeight: 22, color: theme.textPrimary },
    liftRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    liftName: {
      flex: 1,
      minWidth: 0,
      fontSize: 15,
      lineHeight: 20,
      fontWeight: '600',
      color: theme.textPrimary,
      marginRight: spacing.sm,
    },
    trendPill: {
      minWidth: 26,
      height: 22,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.xs,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceSecondary,
    },
    trendPillUp: { backgroundColor: theme.successSoft },
    trendPillDown: { backgroundColor: theme.dangerSoft },
    trendPillText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '600',
      color: theme.textSecondary,
    },
    trendPillTextUp: { color: theme.success },
    trendPillTextDown: { color: theme.danger },
    liftAssessment: {
      fontSize: 14,
      lineHeight: 21,
      fontWeight: '400',
      color: theme.textSecondary,
      marginTop: 4,
    },
    fatigueCard: {
      marginBottom: spacing.md,
      backgroundColor: theme.warningSoft,
      borderWidth: 1,
      borderColor: theme.warningBorder,
    },
    fatigueRow: { flexDirection: 'row', alignItems: 'flex-start' },
    fatigueRowSpacing: { marginTop: spacing.sm },
    fatigueDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
      backgroundColor: theme.warning,
      marginTop: 8,
      marginRight: spacing.sm,
    },
    fatigueText: {
      flex: 1,
      fontSize: 14,
      lineHeight: 22,
      fontWeight: '400',
      color: theme.textPrimary,
    },
    suggestionTypePill: {
      alignSelf: 'flex-start',
      paddingHorizontal: spacing.sm,
      paddingVertical: 3,
      borderRadius: radius.xs,
      backgroundColor: theme.primarySoft,
      marginBottom: spacing.xs,
    },
    suggestionTypePillText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
      color: theme.primary,
    },
    suggestionContent: {
      fontSize: 14,
      lineHeight: 22,
      fontWeight: '400',
      color: theme.textPrimary,
    },
    deloadPill: {
      alignSelf: 'flex-start',
      paddingHorizontal: spacing.sm,
      paddingVertical: 4,
      borderRadius: radius.xs,
      backgroundColor: theme.successSoft,
      borderWidth: 1,
      borderColor: theme.successBorder,
      marginBottom: spacing.sm,
    },
    deloadPillLocal: {
      backgroundColor: theme.warningSoft,
      borderColor: theme.warningBorder,
    },
    deloadPillReactive: {
      backgroundColor: theme.dangerSoft,
      borderColor: theme.dangerBorder,
    },
    deloadPillText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '600',
      color: theme.success,
    },
    deloadPillTextLocal: { color: theme.warning },
    deloadPillTextReactive: { color: theme.danger },
    deloadPrescriptionBox: {
      marginTop: spacing.sm,
      padding: spacing.sm,
      borderRadius: radius.md,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
    },
    deloadPrescriptionLabel: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '600',
      textTransform: 'uppercase',
      marginBottom: 2,
    },
    deloadPrescriptionText: {
      fontSize: 14,
      lineHeight: 21,
      fontWeight: '400',
      color: theme.textPrimary,
    },
    emptyStateTitle: { ...typography.headline, fontWeight: '600', color: theme.textPrimary, marginBottom: spacing.xs },
    emptyStateActions: { marginTop: spacing.md, gap: spacing.sm },
    emptyStateActionsWide: { flexDirection: 'row', alignItems: 'center', maxWidth: 520, width: '100%' },
    emptyStateBtnSlot: { flex: 1 },
    emptyText: { ...typography.callout, fontWeight: '400', color: theme.textSecondary, lineHeight: 20 },
    historyCard: { marginBottom: spacing.sm },
    historyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
    historyPeriod: { ...typography.headline, fontWeight: '600', color: theme.textPrimary },
    historyDate: { ...typography.footnote, fontWeight: '400', color: theme.textTertiary, marginTop: 2 },
    historyActions: { flexDirection: 'row', gap: spacing.xs },
  });
}
