import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useColorScheme } from '@/components/useColorScheme';
import { AchievementMedalArt, MedalShowcaseModal, getMedalDesignSpec } from '@/src/components/achievements';
import { GeminiBackdrop, SafeAreaView, ScreenTransition } from '@/src/components/ui';
import { AnimatedAccordion } from '@/src/components/ui/AnimatedAccordion';
import { Button } from '@/src/components/ui/Button';
import { Card } from '@/src/components/ui/Card';
import { MetricCard } from '@/src/components/ui/MetricCard';
import { NavIcon } from '@/src/components/ui/NavIcons';
import { SectionHeader } from '@/src/components/ui/SectionHeader';
import { PlanAdjustmentModal } from '@/src/components/program/PlanAdjustmentModal';
import { PlanCalibrationCard } from '@/src/components/program/PlanCalibrationCard';
import { PostWorkoutAiReportCard } from '@/src/components/workout/PostWorkoutAiReportCard';
import type {
  CurrentCycle,
  CyclePhase,
  NutritionEntry,
  NutritionMacros,
  PlanAdjustmentHistoryEntry,
  SetFormAnalysisRecord,
} from '@/src/domain/types';
import { formatMilestoneValue } from '@/src/features/achievements/formatters';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import i18n from '@/src/i18n';
import { markAchievementsSeen, type EvaluatedAchievement } from '@/src/lib/achievements';
import {
  normalizeDailyStrengthAnalysis,
  type NormalizedDailyAnalysis,
} from '@/src/lib/aiReportNormalizer';
import { formatDurationLocale, formatLocalDate, parseLocalDate } from '@/src/lib/date';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { triggerHapticSuccess } from '@/src/lib/haptics';
import {
  calculateFoodTotals,
  getStatusTagLabel,
} from '@/src/lib/nutrition';
import {
  getNutritionTargetsForDate,
  resolveNutritionTargetsForDate,
} from '@/src/services/nutritionTargetsFacade';
import { calculateWorkoutSummary } from '@/src/lib/workoutSummary';
import {
  getCurrentCycle,
  getFormAnalysesForSession,
  getLatestAppliedPlanAdjustment,
  getNewlyUnlockedAchievementsForSession,
  getProgramDayContext,
  getRecentExerciseHistory,
  getWorkoutSession,
  updateWorkoutSession,
} from '@/src/repositories';
import { getLatestBodyweight } from '@/src/repositories/bodyweightRepository';
import { getNutritionByDateRange } from '@/src/repositories/nutritionRepository';
import { getProfile } from '@/src/repositories/profileRepository';
import {
  isAIConfigured,
  requestDailyStrengthAnalysis,
  type RecentNutrition,
} from '@/src/services/aiService';
import { normalizeLiftFamily } from '@/src/services/formAnalysis/geometry';
import {
  evaluateIntraWeekAdjustment,
  rollbackPlanAdjustment,
  type PlanAdjustmentProposal,
} from '@/src/services/planAdjustment';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

function inferLiftFamily(exercise: {
  id?: string;
  liftFamily?: string;
  nameEn?: string;
  nameZh?: string;
}): 'squat' | 'bench' | 'deadlift' | 'generic' {
  const direct = normalizeLiftFamily(exercise.liftFamily);
  if (direct !== 'generic') return direct;
  const haystack = `${exercise.id ?? ''} ${exercise.nameEn ?? ''} ${exercise.nameZh ?? ''}`.toLowerCase();
  if (haystack.includes('squat') || haystack.includes('深蹲')) return 'squat';
  if (haystack.includes('bench') || haystack.includes('卧推')) return 'bench';
  if (haystack.includes('deadlift') || haystack.includes('硬拉') || haystack.includes('rdl')) return 'deadlift';
  return 'generic';
}

const positiveNumberOrZero = (value: number | undefined | null): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** Resolve an entry's macros, preferring stored totals and falling back to food items. */
function resolveEntryMacros(entry: NutritionEntry): NutritionMacros {
  const computed = calculateFoodTotals(entry.foodItems ?? []);
  const calories = positiveNumberOrZero(entry.totalCalories);
  const protein = positiveNumberOrZero(entry.totalProtein);
  const carbs = positiveNumberOrZero(entry.totalCarbs);
  const fat = positiveNumberOrZero(entry.totalFat);

  return {
    calories: calories > 0 ? calories : computed.calories,
    protein: protein > 0 ? protein : computed.protein,
    carbs: carbs > 0 ? carbs : computed.carbs,
    fat: fat > 0 ? fat : computed.fat,
  };
}

/** Tolerate either a raw number or a BodyweightEntry shaped value. */
function extractBodyweightKg(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (value && typeof value === 'object' && 'bodyweight' in value) {
    const candidate = (value as { bodyweight?: unknown }).bodyweight;
    if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }
  return null;
}

export function WorkoutSummaryScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const db = useDatabase();
  const insets = useSafeAreaInsets();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const horizontalPadding = isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg;
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const styles = useMemo(() => createStyles(theme), [theme]);
  const currentLocale = i18n.language;
  const session = useActiveWorkoutStore((state) => state.session);
  const exercises = useActiveWorkoutStore((state) => state.exercises);
  const patchSession = useActiveWorkoutStore((state) => state.patchSession);

  const [aiAnalysis, setAiAnalysis] = useState<NormalizedDailyAnalysis | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiStreamChars, setAiStreamChars] = useState(0);
  const [aiError, setAiError] = useState<string | null>(null);
  const [currentPhase, setCurrentPhase] = useState<CyclePhase | undefined>(undefined);
  const [weekNumber, setWeekNumber] = useState<number | undefined>(undefined);
  const [formAnalyses, setFormAnalyses] = useState<SetFormAnalysisRecord[]>([]);
  const [newlyUnlocked, setNewlyUnlocked] = useState<EvaluatedAchievement[]>([]);
  const [selectedMilestone, setSelectedMilestone] = useState<EvaluatedAchievement | null>(null);
  const [matchedCycle, setMatchedCycle] = useState<CurrentCycle | null>(null);
  const [intraWeekProposal, setIntraWeekProposal] = useState<PlanAdjustmentProposal | null>(null);
  const [latestIntraWeekApplied, setLatestIntraWeekApplied] =
    useState<PlanAdjustmentHistoryEntry | null>(null);
  const [showPlanAdjustmentModal, setShowPlanAdjustmentModal] = useState(false);
  const [isRollingBackPlan, setIsRollingBackPlan] = useState(false);
  const [showSecondaryBreakdown, setShowSecondaryBreakdown] = useState(false);
  const [aiRefreshNonce, setAiRefreshNonce] = useState(0);
  const analyzingRef = useRef(false);
  const celebratedSessionIdRef = useRef<string | null>(null);
  const isZh = (currentLocale ?? 'zh').toLowerCase().startsWith('zh');

  useFocusEffect(
    useCallback(() => {
      if (!db || !session?.id) {
        setFormAnalyses([]);
        return undefined;
      }
      const sessionId = session.id;
      let cancelled = false;
      getFormAnalysesForSession(db, sessionId)
        .then((records) => {
          if (!cancelled) {
            setFormAnalyses(Array.isArray(records) ? records : []);
          }
        })
        .catch(() => undefined);
      getWorkoutSession(db, sessionId)
        .then((freshSession) => {
          if (cancelled || !freshSession) return;
          if (!freshSession.aiSummaryJson && freshSession.aiSummaryStatus === 'not_requested') {
            if (session.aiSummaryJson && typeof patchSession === 'function') {
              patchSession({
                aiSummaryJson: undefined,
                aiSummaryStatus: 'not_requested',
              });
            }
            setAiAnalysis((prev) => {
              if (prev !== null) {
                setAiRefreshNonce((n) => n + 1);
              }
              return null;
            });
          }
        })
        .catch(() => undefined);
      getNewlyUnlockedAchievementsForSession(db, sessionId)
        .catch(() => [] as EvaluatedAchievement[])
        .then((items) => {
          if (cancelled) {
            return;
          }
          setNewlyUnlocked(items);
          if (items.length > 0 && celebratedSessionIdRef.current !== sessionId) {
            celebratedSessionIdRef.current = sessionId;
            triggerHapticSuccess();
            markAchievementsSeen(items.map((item) => item.definition.id));
          }
        });
      return () => {
        cancelled = true;
      };
    }, [db, patchSession, session?.aiSummaryJson, session?.id]),
  );

  const analysisBySetId = useMemo(() => {
    const map = new Map<string, SetFormAnalysisRecord>();
    for (const record of formAnalyses) {
      if (record.workoutSetId) {
        map.set(record.workoutSetId, record);
      }
    }
    return map;
  }, [formAnalyses]);

  const resolvePhaseContext = useCallback(async (): Promise<{
    phase: CyclePhase | undefined;
    weekNumber: number | undefined;
  }> => {
    if (!db) {
      return { phase: undefined, weekNumber: undefined };
    }

    if (session?.programDayId) {
      try {
        const dayCtx = await getProgramDayContext(db, session.programDayId);
        if (dayCtx) {
          return {
            phase: dayCtx.phase,
            weekNumber: dayCtx.weekNumber,
          };
        }
      } catch {
        // Fall back to active cycle
      }
    }

    try {
      const cycle = await getCurrentCycle(db);
      return {
        phase: cycle?.currentPhase,
        weekNumber: cycle?.currentWeek,
      };
    } catch {
      return { phase: undefined, weekNumber: undefined };
    }
  }, [db, session?.programDayId]);

  useEffect(() => {
    let cancelled = false;
    resolvePhaseContext()
      .then((ctx) => {
        if (!cancelled) {
          setCurrentPhase(ctx.phase);
          setWeekNumber(ctx.weekNumber);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [resolvePhaseContext]);

  const refreshIntraWeekCalibration = useCallback(async () => {
    if (!db || !session?.programDayId) {
      setMatchedCycle(null);
      setIntraWeekProposal(null);
      setLatestIntraWeekApplied(null);
      return;
    }
    try {
      const [dayCtx, cycle] = await Promise.all([
        getProgramDayContext(db, session.programDayId).catch(() => null),
        getCurrentCycle(db).catch(() => null),
      ]);
      if (!dayCtx || !cycle || dayCtx.programId !== cycle.programId) {
        setMatchedCycle(null);
        setIntraWeekProposal(null);
        setLatestIntraWeekApplied(null);
        return;
      }
      setMatchedCycle(cycle);
      const [proposal, latest] = await Promise.all([
        evaluateIntraWeekAdjustment(db, cycle.programId, {
          triggerSource: 'post_workout',
        }).catch(() => null),
        getLatestAppliedPlanAdjustment(db, cycle.programId, 'intra_week').catch(() => null),
      ]);
      setIntraWeekProposal(proposal);
      setLatestIntraWeekApplied(latest);
    } catch {
      // Best-effort; never block summary screen
    }
  }, [db, session?.programDayId]);

  useEffect(() => {
    void refreshIntraWeekCalibration();
  }, [formAnalyses, refreshIntraWeekCalibration, session?.id]);

  const handleRollbackIntraWeek = useCallback(() => {
    if (!db || !latestIntraWeekApplied || isRollingBackPlan) return;
    confirmAction(
      isZh ? '撤销上次计划调整' : 'Undo Last Plan Adjustment',
      isZh
        ? `将恢复上次校准前的本周剩余训练组重量与 RPE：\n${latestIntraWeekApplied.summaryText}`
        : `Restore remaining planned sets and RPE before the last adjustment:\n${latestIntraWeekApplied.summaryText}`,
      async () => {
        setIsRollingBackPlan(true);
        try {
          await rollbackPlanAdjustment(db, latestIntraWeekApplied.id);
          await refreshIntraWeekCalibration();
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
  }, [db, latestIntraWeekApplied, isRollingBackPlan, isZh, refreshIntraWeekCalibration, t]);

  const showIntraWeekCalibration = Boolean(
    matchedCycle &&
      ((intraWeekProposal &&
        intraWeekProposal.shouldPrompt &&
        intraWeekProposal.operations.length > 0) ||
        latestIntraWeekApplied),
  );

  const painExerciseIds = useMemo(
    () =>
      exercises
        .filter((exercise) => exercise.notes?.includes('[PAIN]'))
        .map((exercise) => exercise.exercise.id),
    [exercises],
  );

  const summary = useMemo(
    () =>
      calculateWorkoutSummary(
        exercises.map((exercise) => ({
          workoutExercise: exercise,
          exercise: exercise.exercise,
          sets: exercise.sets,
        })),
        session?.durationSeconds ?? 0,
        { currentPhase, painExerciseIds, formAnalyses },
      ),
    [currentPhase, exercises, formAnalyses, painExerciseIds, session?.durationSeconds],
  );

  const requestAnalysis = async (force = false) => {
    if (!db || !session || !isAIConfigured()) return;
    if (analyzingRef.current) return;

    analyzingRef.current = true;
    setAiLoading(true);
    setAiError(null);

    try {
      if (!force && session.aiSummaryJson) {
        const cached = normalizeDailyStrengthAnalysis(session.aiSummaryJson);
        if (cached) {
          setAiAnalysis(cached);
          return;
        }
      }

      await updateWorkoutSession(db, session.id, { aiSummaryStatus: 'pending' });

      const [historyGroups, phaseCtx, sessionFormAnalyses] = await Promise.all([
        Promise.all(
          exercises.map((ex) => getRecentExerciseHistory(db, ex.exercise.id, session.id, 3)),
        ),
        resolvePhaseContext(),
        formAnalyses.length > 0
          ? Promise.resolve(formAnalyses)
          : getFormAnalysesForSession(db, session.id).catch(() => [] as SetFormAnalysisRecord[]),
      ]);
      const history = historyGroups.flat();

      const setNumberById = new Map<string, number>();
      for (const we of exercises) {
        for (const set of we.sets) {
          setNumberById.set(set.id, set.setNumber);
        }
      }

      const mappedFormAnalyses = sessionFormAnalyses.map((record) => ({
        exerciseNameEn: record.exerciseNameEn,
        exerciseNameZh: record.exerciseNameZh,
        liftFamily: record.liftFamily,
        setNumber: record.workoutSetId ? (setNumberById.get(record.workoutSetId) ?? null) : null,
        weightKg: record.weightKg,
        repCount: record.repCount,
        velocityLossPct: record.velocityLossPct,
        firstRepMcvMs: record.firstRepMcvMs,
        lastRepMcvMs: record.lastRepMcvMs,
        suggestedRpe: record.suggestedRpe,
        actualRpeAtSave: record.actualRpeAtSave,
        depthPassRate: record.depthPassRate,
        avgTorsoLeanDeg: record.avgTorsoLeanDeg,
        flagSummary: record.flagSummary,
      }));

      const painNotes = exercises
        .filter((ex) => ex.notes?.includes('[PAIN]'))
        .map((ex) => {
          const name = isZh ? ex.exercise.nameZh || ex.exercise.nameEn : ex.exercise.nameEn;
          return `${name}: ${ex.notes ?? ''}`;
        })
        .join('; ');

      // Best-effort lightweight nutrition context ("training <-> eating" fatigue attribution).
      // Never blocks or fails the analysis request.
      let recentNutrition: RecentNutrition | null = null;
      try {
        const anchorDate = parseLocalDate(session.date);
        const startDateObj = new Date(anchorDate.getTime());
        startDateObj.setDate(startDateObj.getDate() - 2);
        const startDate = formatLocalDate(startDateObj);
        const endDate = formatLocalDate(anchorDate);

        const [rawNutritionEntries, profile, latestBodyweight] = await Promise.all([
          getNutritionByDateRange(db, startDate, endDate).catch(() => [] as NutritionEntry[]),
          getProfile(db).catch(() => null),
          getLatestBodyweight(db).catch(() => null),
        ]);

        const entriesInRange: NutritionEntry[] = Array.isArray(rawNutritionEntries)
          ? rawNutritionEntries
          : [];
        const byDate = new Map<string, NutritionEntry>();
        for (const entry of entriesInRange) {
          if (!entry || typeof entry.date !== 'string') continue;
          if (entry.date < startDate || entry.date > endDate) continue;
          if (byDate.has(entry.date)) continue;
          byDate.set(entry.date, entry);
        }
        const dayEntries = Array.from(byDate.values());

        const hasNutritionRecord = dayEntries.some((entry) => {
          const macros = resolveEntryMacros(entry);
          return (
            macros.calories > 0 ||
            macros.protein > 0 ||
            macros.carbs > 0 ||
            macros.fat > 0 ||
            (entry.statusTags?.length ?? 0) > 0
          );
        });

        if (hasNutritionRecord) {
          const bodyweightKg = extractBodyweightKg(latestBodyweight);
          const todayEntry = byDate.get(endDate) ?? null;
          const todayResolved = await getNutritionTargetsForDate(db, endDate, {
            profile,
            latestBodyweightKg: bodyweightKg,
            weekNutritionEntries: dayEntries,
            entryForDate: todayEntry,
            preferPersistedSnapshot: true,
          });
          const fatFloorGrams = todayResolved.fatFloorGrams;

          const payload: RecentNutrition = {
            todayDayType: todayEntry?.dayTypeOverride ?? todayResolved.dayType,
            todayCalorieTarget: todayResolved.calorieTarget,
            todayProteinTarget: todayResolved.proteinTarget,
            todayCarbTarget: todayResolved.carbTargetGrams,
            todayFatTarget: todayResolved.fatTargetGrams,
            todayFatFloor: fatFloorGrams,
          };

          if (todayEntry) {
            const todayMacros = resolveEntryMacros(todayEntry);
            payload.todayCalories = todayMacros.calories;
            payload.todayProtein = todayMacros.protein;
            payload.todayCarbs = todayMacros.carbs;
            payload.todayFat = todayMacros.fat;
          }

          let deltaSum = 0;
          let deltaDays = 0;
          let lowFatDays = 0;
          const tagLabels = new Set<string>();

          for (const entry of dayEntries) {
            const macros = resolveEntryMacros(entry);

            if (!entry.isPartialLog && macros.calories > 0) {
              const entryResolved = resolveNutritionTargetsForDate({
                date: entry.date,
                profile,
                latestBodyweightKg: bodyweightKg,
                weekNutritionEntries: dayEntries,
                entryForDate: entry,
                preferPersistedSnapshot: true,
              });
              const baselineCalories = entryResolved.calorieTarget;
              deltaSum += macros.calories - baselineCalories;
              deltaDays += 1;
            }

            if (macros.calories > 0 && macros.fat < fatFloorGrams) {
              lowFatDays += 1;
            }

            for (const tag of entry.statusTags ?? []) {
              const label = getStatusTagLabel(tag, isZh);
              if (label) tagLabels.add(label);
            }
          }

          payload.avg3dCalorieDelta = deltaDays > 0 ? Math.round(deltaSum / deltaDays) : 0;
          payload.lowFatDaysLast3 = lowFatDays;
          if (tagLabels.size > 0) {
            payload.recentTags = Array.from(tagLabels);
          }

          recentNutrition = payload;
        }
      } catch {
        recentNutrition = null;
      }

      setAiStreamChars(0);
      const res = await requestDailyStrengthAnalysis(
        {
          session: {
            durationSeconds: summary.durationSeconds,
            totalVolume: summary.totalVolume,
            completionRate: summary.completionRate,
            notes: session.notes,
            currentPhase: phaseCtx.phase ?? currentPhase,
            weekNumber: phaseCtx.weekNumber ?? weekNumber,
          },
          exercises: exercises.map((ex) => ({
            nameEn: ex.exercise.nameEn,
            nameZh: ex.exercise.nameZh,
            category: ex.exercise.category,
            liftFamily: ex.exercise.liftFamily,
            role: ex.exercise.role,
            muscleGroups: ex.exercise.muscleGroups,
            sets: ex.sets.map((s) => ({
              setNumber: s.setNumber,
              plannedWeight: s.plannedWeight,
              actualWeight: s.actualWeight,
              plannedReps: s.plannedReps,
              actualReps: s.actualReps,
              plannedRpe: s.plannedRpe,
              actualRpe: s.actualRpe,
              rir: typeof s.actualRpe === 'number' ? Math.max(0, Math.round((10 - s.actualRpe) * 10) / 10) : undefined,
              completed: s.completed,
              isWarmup: s.isWarmup,
              notes: s.notes,
            })),
          })),
          history,
          ...(painNotes ? { recovery: { painNotes } } : {}),
          ...(mappedFormAnalyses.length > 0 ? { formAnalyses: mappedFormAnalyses } : {}),
          ...(recentNutrition ? { recentNutrition } : {}),
        },
        {
          bypassCache: force,
          onStreamProgress: (progress) => setAiStreamChars(progress.chars),
        },
      );

      const normalized = normalizeDailyStrengthAnalysis(res.data);
      if (!normalized) {
        throw new Error(t('common.aiUnavailable'));
      }

      setAiAnalysis(normalized);
      await updateWorkoutSession(db, session.id, {
        aiSummaryStatus: 'generated',
        aiSummaryJson: JSON.stringify(normalized),
      });
    } catch (err) {
      setAiError(err instanceof Error ? err.message : t('common.aiUnavailable'));
      await updateWorkoutSession(db, session.id, { aiSummaryStatus: 'failed' }).catch(() => undefined);
    } finally {
      analyzingRef.current = false;
      setAiLoading(false);
      setAiStreamChars(0);
    }
  };

  useEffect(() => {
    if (!isAIConfigured()) return;
    if (!db || !session) return;

    let cancelled = false;

    const loadOrRequestAnalysis = async () => {
      setAiLoading(true);
      setAiError(null);

      try {
        if (session.aiSummaryJson) {
          const cached = normalizeDailyStrengthAnalysis(session.aiSummaryJson);
          if (cached) {
            if (!cancelled) setAiAnalysis(cached);
            return;
          }
        }
        await requestAnalysis(false);
      } catch (err) {
        if (!cancelled) setAiError(err instanceof Error ? err.message : t('common.aiUnavailable'));
      } finally {
        if (!cancelled) setAiLoading(false);
      }
    };

    void loadOrRequestAnalysis();

    return () => {
      cancelled = true;
    };
  }, [aiRefreshNonce, db, session?.id]);

  return (
    <GeminiBackdrop>
      <ScreenTransition variant="celebrate">
        <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.safeArea}>
          <ScrollView
            contentContainerStyle={[
              styles.content,
              {
                paddingHorizontal: horizontalPadding,
                paddingBottom: Math.max(insets.bottom, spacing.xl) + spacing.lg,
              },
            ]}
          >
            <View style={[styles.innerContent, isWideLayout && styles.contentWide]}>
            <View style={[styles.hero, { paddingTop: Math.max(insets.top, spacing.lg) }]}>
              <Text style={styles.eyebrow}>{t('workout.sessionComplete')}</Text>
              <Text style={styles.title}>{t('workoutSummary.strongWork')}</Text>
              <Text style={styles.subtitle}>{t('workoutSummary.savedOffline')}</Text>
            </View>

            <View style={styles.metricsRow}>
              <MetricCard label={t('common.duration')} value={formatDurationLocale(summary.durationSeconds, currentLocale)} color={theme.primary} />
              <MetricCard label={t('common.complete')} value={`${Math.round(summary.completionRate * 100)}`} unit="%" color={theme.success} />
              <MetricCard label={t('common.volume')} value={`${Math.round(summary.totalVolume)}`} unit="kg" color={theme.textPrimary} />
            </View>

            {newlyUnlocked.length > 0 ? (
              <View style={styles.milestoneBanner}>
                <View style={styles.milestoneBannerHeader}>
                  <View style={styles.milestoneBannerTitleRow}>
                    <NavIcon name="achievements" size={18} strokeWidth={1.75} color={theme.success} />
                    <Text style={styles.milestoneBannerTitle}>
                      {t('achievements.summaryBannerTitle')}
                    </Text>
                  </View>
                  <Pressable
                    hitSlop={6}
                    onPress={() => router.push('/achievements' as Href)}
                    accessibilityRole="button"
                  >
                    <Text style={styles.milestoneBannerLink}>
                      {t('achievements.summaryViewAll')}
                    </Text>
                  </Pressable>
                </View>
                <Text style={styles.milestoneBannerSubtitle}>
                  {t('achievements.summaryBannerSubtitle', { count: newlyUnlocked.length })}
                </Text>
                <View style={styles.milestoneRows}>
                  {newlyUnlocked.slice(0, 3).map((item, index) => (
                    <Pressable
                      key={item.definition.id}
                      onPress={() => setSelectedMilestone(item)}
                      accessibilityRole="button"
                      style={[
                        styles.milestoneRow,
                        index > 0 && styles.milestoneRowDivider,
                      ]}
                    >
                      <AchievementMedalArt
                        spec={getMedalDesignSpec(item.definition.id)}
                        unlocked={true}
                        mode="flat"
                        size={38}
                        isDark={isDark}
                        uidPrefix="summary"
                      />
                      <Text style={styles.milestoneRowTitle} numberOfLines={1}>
                        {t(item.definition.titleKey)}
                      </Text>
                      <Text style={styles.milestoneRowValue}>
                        {formatMilestoneValue(item.currentValue, item.definition.unit, t)}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}

            {summary.formHighlights && summary.formHighlights.analyzedSetsCount > 0 ? (
              <Card style={styles.card} testID="workout-summary-vbt-highlights">
                <View style={styles.vbtHighlightsHeader}>
                  <View style={styles.vbtHighlightsTitleRow}>
                    <NavIcon name="form-check" size={16} color={theme.primary} strokeWidth={1.75} />
                    <Text style={styles.cardTitle}>
                      {isZh ? 'VBT 测速与动作摘要' : 'VBT & Form Highlights'}
                    </Text>
                  </View>
                  <View style={styles.exerciseCountPill}>
                    <Text style={styles.exerciseCountText}>
                      {isZh
                        ? `${summary.formHighlights.analyzedSetsCount} 组已测`
                        : `${summary.formHighlights.analyzedSetsCount} sets`}
                    </Text>
                  </View>
                </View>

                <View style={styles.vbtHighlightsMetricsRow}>
                  <Text style={styles.vbtHighlightStat}>
                    {isZh
                      ? `覆盖动作 ${summary.formHighlights.exercisesAnalyzed}`
                      : `Lifts ${summary.formHighlights.exercisesAnalyzed}`}
                  </Text>
                  {summary.formHighlights.avgVelocityLossPct != null ? (
                    <Text style={styles.vbtHighlightStat}>
                      {isZh
                        ? `平均掉速 ${summary.formHighlights.avgVelocityLossPct.toFixed(1)}%`
                        : `Avg VL ${summary.formHighlights.avgVelocityLossPct.toFixed(1)}%`}
                    </Text>
                  ) : null}
                  {summary.formHighlights.avgDepthPassRate != null ? (
                    <Text style={styles.vbtHighlightStat}>
                      {isZh
                        ? `深度达标 ${Math.round(summary.formHighlights.avgDepthPassRate * 100)}%`
                        : `Depth Pass ${Math.round(summary.formHighlights.avgDepthPassRate * 100)}%`}
                    </Text>
                  ) : null}
                </View>

                {(isZh
                  ? summary.formHighlights.highlightsZh
                  : summary.formHighlights.highlightsEn
                ).map((line, idx) => (
                  <Text key={`fh-${idx}`} style={styles.vbtHighlightCue}>
                    {line}
                  </Text>
                ))}
              </Card>
            ) : null}

            <SectionHeader title={t('workout.suggestions')} />
            <Card style={styles.card}>
              {summary.suggestions.length > 0 ? (
                summary.suggestions.map((suggestion, index) => (
                  <View key={`${suggestion.type}-${index}`} style={styles.suggestion}>
                    <Text style={[styles.severity, suggestion.severity === 'alert' && styles.alert]}>{suggestion.severity}</Text>
                    <Text style={styles.suggestionText}>{suggestion.message}</Text>
                  </View>
                ))
              ) : (
                <Text style={styles.empty}>{t('workoutSummary.noRuleAdjustments')}</Text>
              )}
            </Card>

            {showIntraWeekCalibration ? (
              <PlanCalibrationCard
                isZh={isZh}
                titleZh="本周剩余计划校准"
                titleEn="Intra-Week Plan Calibration"
                proposal={intraWeekProposal}
                latestApplied={latestIntraWeekApplied}
                isRollingBack={isRollingBackPlan}
                onOpenModal={() => setShowPlanAdjustmentModal(true)}
                onRollback={latestIntraWeekApplied ? handleRollbackIntraWeek : undefined}
              />
            ) : null}

            <SectionHeader
              title={t('workout.aiCoach')}
              eyebrow={t('workoutSummary.postSessionReport')}
              subtitle={t('workoutSummary.loadedOnce')}
            />
            <PostWorkoutAiReportCard
              analysis={aiAnalysis}
              loading={aiLoading}
              streamChars={aiStreamChars}
              error={aiError}
              canRetry={Boolean(db && session && isAIConfigured())}
              onReanalyze={() => void requestAnalysis(true)}
            />

            {exercises.length > 0 ? (
              <>
                <SectionHeader title={t('workout.exercises')} />
                {exercises.map((we) => {
                  const nameEn = we.exercise.nameEn;
                  const nameZh = we.exercise.nameZh;
                  const primaryExName = isZh ? nameZh || nameEn : nameEn || nameZh;
                  const secondaryExName = isZh
                    ? nameEn && nameEn !== primaryExName
                      ? nameEn
                      : ''
                    : nameZh && nameZh !== primaryExName
                      ? nameZh
                      : '';
                  const inferredFamily = inferLiftFamily(we.exercise);
                  const completedCount = we.sets.filter((s) => s.completed).length;

                  return (
                    <Card key={we.id} style={styles.card}>
                      <View style={styles.exerciseHeaderRow}>
                        <View style={styles.exerciseTitleWrap}>
                          <Text style={styles.cardTitle} numberOfLines={1}>
                            {primaryExName}
                          </Text>
                          {secondaryExName ? (
                            <Text style={styles.cardSubtitle} numberOfLines={1}>
                              {secondaryExName}
                            </Text>
                          ) : null}
                        </View>
                        <View style={styles.exerciseCountPill}>
                          <Text style={styles.exerciseCountText}>
                            {`${completedCount}/${we.sets.length}`}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.setsContainer}>
                        {we.sets.map((set) => {
                          const linkedAnalysis = analysisBySetId.get(set.id);
                          const weight = set.actualWeight ?? set.plannedWeight;
                          const reps = set.actualReps ?? set.plannedReps;
                          const rpe = set.actualRpe ?? set.plannedRpe;

                          const loadText =
                            weight != null && reps != null
                              ? `${weight} kg × ${reps}`
                              : weight != null
                                ? `${weight} kg`
                                : reps != null
                                  ? `${reps} ${t('common.reps')}`
                                  : '—';

                          const vbtParts: string[] = [];
                          if (linkedAnalysis) {
                            if (
                              linkedAnalysis.firstRepMcvMs != null &&
                              linkedAnalysis.lastRepMcvMs != null
                            ) {
                              vbtParts.push(
                                `VBT ${linkedAnalysis.firstRepMcvMs.toFixed(2)}→${linkedAnalysis.lastRepMcvMs.toFixed(2)} m/s`,
                              );
                            } else {
                              vbtParts.push(
                                isZh
                                  ? `VBT ${linkedAnalysis.repCount} 次`
                                  : `VBT ${linkedAnalysis.repCount} reps`,
                              );
                            }
                            if (linkedAnalysis.velocityLossPct != null) {
                              vbtParts.push(
                                isZh
                                  ? `掉速 ${Math.round(linkedAnalysis.velocityLossPct)}%`
                                  : `VL ${Math.round(linkedAnalysis.velocityLossPct)}%`,
                              );
                            }
                            if (linkedAnalysis.suggestedRpe != null) {
                              vbtParts.push(`RPE ${linkedAnalysis.suggestedRpe}`);
                            }
                          }

                          const canLaunchVbt =
                            Platform.OS === 'web' && Boolean(session) && (set.completed || !set.isWarmup);

                          return (
                            <View
                              key={set.id}
                              style={[styles.setBlock, set.isWarmup && styles.warmupSetBlock]}
                            >
                              <View style={styles.setRow}>
                                <View style={styles.setInfo}>
                                  <Text
                                    style={[
                                      styles.setCheck,
                                      { color: set.completed ? theme.success : theme.textTertiary },
                                    ]}
                                  >
                                    {set.completed ? '✓' : '○'}
                                  </Text>
                                  <Text style={styles.setLabel}>
                                    {set.isWarmup
                                      ? isZh
                                        ? '热身'
                                        : 'W'
                                      : isZh
                                        ? `第 ${set.setNumber} 组`
                                        : `Set ${set.setNumber}`}
                                  </Text>
                                  <Text style={styles.setMetrics}>{loadText}</Text>
                                  {rpe != null ? (
                                    <Text style={styles.setRpe}>{`RPE ${rpe}`}</Text>
                                  ) : null}
                                </View>

                                {canLaunchVbt && session ? (
                                  <Pressable
                                    onPress={() => {
                                      const weightParam = set.actualWeight ?? set.plannedWeight ?? '';
                                      router.push(
                                        `/form-check?sessionId=${session.id}&workoutExerciseId=${we.id}&setId=${set.id}&setNumber=${set.setNumber}&exerciseId=${we.exerciseId}&liftFamily=${inferredFamily}&nameEn=${encodeURIComponent(nameEn)}&nameZh=${encodeURIComponent(nameZh)}&weight=${weightParam}` as Href,
                                      );
                                    }}
                                    accessibilityRole="button"
                                    style={[
                                      styles.vbtActionBtn,
                                      linkedAnalysis
                                        ? styles.vbtActionBtnLinked
                                        : styles.vbtActionBtnIdle,
                                    ]}
                                  >
                                    <NavIcon
                                      name="form-check"
                                      size={14}
                                      color={linkedAnalysis ? theme.primary : theme.textSecondary}
                                      strokeWidth={1.75}
                                    />
                                    <Text
                                      style={[
                                        styles.vbtActionText,
                                        { color: linkedAnalysis ? theme.primary : theme.textSecondary },
                                      ]}
                                    >
                                      {linkedAnalysis
                                        ? isZh
                                          ? '重测'
                                          : 'Re-check'
                                        : isZh
                                          ? '测速'
                                          : 'VBT'}
                                    </Text>
                                  </Pressable>
                                ) : null}
                              </View>

                              {linkedAnalysis ? (
                                <View style={styles.vbtBadge}>
                                  <Text style={styles.vbtBadgeText}>{vbtParts.join(' · ')}</Text>
                                </View>
                              ) : null}
                            </View>
                          );
                        })}
                      </View>
                    </Card>
                  );
                })}
              </>
            ) : null}

            {/* Collapsible secondary disclosure for redundant main-lift peaks & RPE distribution */}
            <View style={styles.secondaryDisclosureWrap}>
              <Pressable
                testID="workout-summary-secondary-toggle"
                onPress={() => setShowSecondaryBreakdown((prev) => !prev)}
                accessibilityRole="button"
                accessibilityState={{ expanded: showSecondaryBreakdown }}
                style={styles.secondaryDisclosureBtn}
              >
                <View style={styles.secondaryDisclosureTextWrap}>
                  <Text style={styles.secondaryDisclosureTitle}>
                    {isZh ? '主项峰值与 RPE 分布明细' : 'Main-Lift Peaks & RPE Distribution'}
                  </Text>
                  <Text style={styles.secondaryDisclosureSubtitle}>
                    {isZh
                      ? `${summary.mainLiftPerformance.length} 项主项 · 有效 ${summary.effectiveSets} 组`
                      : `${summary.mainLiftPerformance.length} main lifts · ${summary.effectiveSets} effective sets`}
                  </Text>
                </View>
                <NavIcon
                  name={showSecondaryBreakdown ? 'collapse' : 'expand'}
                  size={16}
                  color={theme.textSecondary}
                  strokeWidth={1.75}
                />
              </Pressable>

              <AnimatedAccordion
                expanded={showSecondaryBreakdown}
                unmountOnCollapse
                contentStyle={styles.secondaryDisclosureBody}
                testID="workout-summary-secondary-panel"
              >
                <Text style={styles.secondarySectionLabel}>{t('workout.mainLifts')}</Text>
                {summary.mainLiftPerformance.length > 0 ? (
                  <Card style={styles.card}>
                    {summary.mainLiftPerformance.map((lift, index) => {
                      const primaryLiftName = isZh
                        ? lift.exerciseNameZh || lift.exerciseNameEn
                        : lift.exerciseNameEn || lift.exerciseNameZh;
                      const secondaryLiftName = isZh
                        ? lift.exerciseNameEn && lift.exerciseNameEn !== primaryLiftName
                          ? lift.exerciseNameEn
                          : ''
                        : lift.exerciseNameZh && lift.exerciseNameZh !== primaryLiftName
                          ? lift.exerciseNameZh
                          : '';

                      return (
                        <View
                          key={`${lift.exerciseId}-${index}`}
                          style={[
                            styles.secondaryMainLiftRow,
                            index > 0 && styles.secondaryMainLiftDivider,
                          ]}
                        >
                          <View style={styles.exerciseHeaderRow}>
                            <View style={styles.exerciseTitleWrap}>
                              <Text style={styles.cardTitle}>{primaryLiftName}</Text>
                              {secondaryLiftName ? (
                                <Text style={styles.cardSubtitle}>{secondaryLiftName}</Text>
                              ) : null}
                            </View>
                            <Text
                              style={[
                                styles.status,
                                { color: lift.allSetsCompleted ? theme.success : theme.warning },
                              ]}
                            >
                              {lift.allSetsCompleted
                                ? t('workoutSummary.allSetsCompleted')
                                : t('workoutSummary.someSetsMissed')}
                            </Text>
                          </View>
                          <View style={styles.liftStats}>
                            <Text style={styles.stat}>{lift.topWeight} kg</Text>
                            <Text style={styles.stat}>{lift.topReps} {t('common.reps')}</Text>
                            <Text style={styles.stat}>RPE {lift.avgRpe.toFixed(1)}</Text>
                          </View>
                        </View>
                      );
                    })}
                  </Card>
                ) : (
                  <Card variant="outlined" style={styles.card}>
                    <Text style={styles.empty}>{t('workoutSummary.noMainLiftData')}</Text>
                  </Card>
                )}

                <Text style={styles.secondarySectionLabel}>
                  {t('workout.rpeDistribution', {
                    defaultValue: isZh ? 'RPE 分布' : 'RPE distribution',
                  })}
                </Text>
                <View style={styles.metricsRow}>
                  {(summary.rpeDistribution.recovery ?? 0) > 0 ? (
                    <MetricCard
                      label={t('analytics.recoveryRpe', {
                        defaultValue: isZh ? '恢复 (<6)' : 'Recovery (<6)',
                      })}
                      value={`${summary.rpeDistribution.recovery ?? 0}`}
                      color={theme.recovery}
                    />
                  ) : null}
                  <MetricCard
                    label={t('analytics.low', { defaultValue: isZh ? '低' : 'Low' })}
                    value={`${summary.rpeDistribution.low}`}
                    color={theme.rpeLow}
                  />
                  <MetricCard
                    label={t('analytics.med', { defaultValue: isZh ? '中' : 'Med' })}
                    value={`${summary.rpeDistribution.medium}`}
                    color={theme.rpeMedium}
                  />
                  <MetricCard
                    label={t('analytics.high', { defaultValue: isZh ? '高' : 'High' })}
                    value={`${summary.rpeDistribution.high}`}
                    color={theme.rpeHigh}
                  />
                </View>
              </AnimatedAccordion>
            </View>

            <View style={[styles.buttonRow, isWideLayout && styles.buttonRowWide]}>
              <View style={{ flex: 1 }}>
                <Button
                  title={t('workout.viewDetails')}
                  onPress={() => {
                    if (!session) return;
                    router.push(`/workout/${session.id}` as any);
                  }}
                  variant="secondary"
                  disabled={!session}
                  fullWidth
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  testID="summary-done-btn"
                  title={t('common.done')}
                  onPress={() => router.replace('/(tabs)')}
                  fullWidth
                />
              </View>
            </View>
            </View>
          </ScrollView>
          <MedalShowcaseModal
            achievement={selectedMilestone}
            visible={selectedMilestone !== null}
            onClose={() => setSelectedMilestone(null)}
          />
          <PlanAdjustmentModal
            visible={showPlanAdjustmentModal && Boolean(matchedCycle)}
            db={db}
            programId={matchedCycle?.programId ?? null}
            isZh={isZh}
            initialScope="intra_week"
            triggerSource="post_workout"
            initialProposal={intraWeekProposal}
            allowScopeSwitch={true}
            onClose={() => setShowPlanAdjustmentModal(false)}
            onApplied={() => {
              void refreshIntraWeekCalibration();
            }}
            onRolledBack={() => {
              void refreshIntraWeekCalibration();
            }}
          />
        </SafeAreaView>
      </ScreenTransition>
    </GeminiBackdrop>
  );
}

function createStyles(theme: ColorPalette) {
  return StyleSheet.create({
    safeArea: { flex: 1, backgroundColor: 'transparent' },
    content: { paddingVertical: spacing.lg, paddingBottom: spacing.dockBottomInset },
    innerContent: { gap: spacing.md },
    contentWide: { maxWidth: 860, width: '100%', alignSelf: 'center' },
    hero: { paddingTop: spacing.lg, paddingBottom: spacing.sm },
    eyebrow: { ...typography.footnote, color: theme.success, fontWeight: '700', textTransform: 'uppercase' },
    title: { ...typography.largeTitle, color: theme.textPrimary, marginTop: spacing.sm },
    subtitle: { ...typography.body, color: theme.textSecondary, marginTop: spacing.sm, lineHeight: 22 },
    metricsRow: { flexDirection: 'row', gap: spacing.sm, justifyContent: 'space-between', minWidth: 0 },
    milestoneBanner: {
      borderRadius: radius.lg,
      backgroundColor: theme.successSoft,
      borderWidth: 1,
      borderColor: theme.successBorder,
      padding: spacing.lg,
      marginBottom: spacing.lg,
    },
    milestoneBannerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    milestoneBannerTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
    },
    milestoneBannerTitle: { ...typography.subhead, fontWeight: '600', color: theme.success },
    milestoneBannerLink: { ...typography.footnote, fontWeight: '600', color: theme.primary },
    milestoneBannerSubtitle: {
      ...typography.caption,
      color: theme.textSecondary,
      marginTop: spacing.xs,
    },
    milestoneRows: { marginTop: spacing.md },
    milestoneRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    milestoneRowDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.successBorder,
    },
    milestoneRowTitle: { ...typography.subhead, fontWeight: '600', color: theme.textPrimary, flex: 1 },
    milestoneRowValue: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    card: { gap: spacing.sm },
    cardTitle: { ...typography.headline, color: theme.textPrimary },
    cardSubtitle: { ...typography.footnote, color: theme.textSecondary },
    liftStats: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
    stat: { ...typography.callout, backgroundColor: theme.surfaceMuted, color: theme.textPrimary, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs, borderRadius: radius.sm, overflow: 'hidden', fontVariant: ['tabular-nums'] },
    status: { ...typography.footnote, fontWeight: '700', marginTop: spacing.xs },
    exerciseHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    exerciseTitleWrap: { flex: 1, minWidth: 0 },
    exerciseCountPill: { backgroundColor: theme.surfaceMuted, borderRadius: radius.xs, paddingHorizontal: spacing.sm, paddingVertical: 2 },
    exerciseCountText: { ...typography.caption, color: theme.textSecondary, fontWeight: '700', fontVariant: ['tabular-nums'] },
    setsContainer: { marginTop: spacing.xs, gap: spacing.xs },
    setBlock: { borderTopColor: theme.borderLight, borderTopWidth: 1, paddingTop: spacing.xs, gap: spacing.xs },
    warmupSetBlock: { opacity: 0.72 },
    setRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
    setInfo: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flex: 1, flexWrap: 'wrap' },
    setCheck: { ...typography.callout, fontWeight: '700', width: 16 },
    setLabel: { ...typography.footnote, color: theme.textSecondary, fontWeight: '600', minWidth: 44 },
    setMetrics: { ...typography.callout, color: theme.textPrimary, fontWeight: '600', fontVariant: ['tabular-nums'] },
    setRpe: { ...typography.caption, color: theme.primary, fontWeight: '700', fontVariant: ['tabular-nums'] },
    vbtActionBtn: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs, borderRadius: radius.sm, borderWidth: 1, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
    vbtActionBtnIdle: { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
    vbtActionBtnLinked: { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder },
    vbtActionText: { ...typography.caption, fontWeight: '700' },
    vbtBadge: { backgroundColor: theme.primarySoft, borderRadius: radius.sm, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
    vbtBadgeText: { ...typography.caption, color: theme.primary, fontWeight: '600', fontVariant: ['tabular-nums'] },
    vbtHighlightsHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    vbtHighlightsTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
      minWidth: 0,
    },
    vbtHighlightsMetricsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    vbtHighlightStat: {
      ...typography.caption,
      fontSize: 12,
      backgroundColor: theme.surfaceMuted,
      color: theme.textPrimary,
      fontWeight: '600',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      overflow: 'hidden',
      fontVariant: ['tabular-nums'],
    },
    vbtHighlightCue: {
      ...typography.footnote,
      color: theme.textSecondary,
      lineHeight: 19,
    },
    secondaryDisclosureWrap: {
      marginTop: spacing.xs,
    },
    secondaryDisclosureBtn: {
      minHeight: 52,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.surface,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    secondaryDisclosureTextWrap: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    secondaryDisclosureTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    secondaryDisclosureSubtitle: {
      ...typography.caption,
      fontSize: 12,
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    secondaryDisclosureBody: {
      paddingTop: spacing.md,
      gap: spacing.sm,
    },
    secondarySectionLabel: {
      ...typography.caption,
      fontSize: 12,
      color: theme.textSecondary,
      fontWeight: '600',
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginTop: spacing.xs,
    },
    secondaryMainLiftRow: {
      gap: spacing.xs,
      paddingVertical: spacing.xs,
    },
    secondaryMainLiftDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.borderLight,
      paddingTop: spacing.sm,
    },
    suggestion: { borderBottomColor: theme.borderLight, borderBottomWidth: 1, paddingVertical: spacing.sm },
    severity: { ...typography.caption, color: theme.warning, fontWeight: '700', textTransform: 'uppercase' },
    alert: { color: theme.danger },
    suggestionText: { ...typography.callout, color: theme.textPrimary, marginTop: spacing.xs, lineHeight: 20 },
    empty: { ...typography.callout, color: theme.textSecondary, lineHeight: 20 },
    buttonRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
    buttonRowWide: { maxWidth: 480, width: '100%' },
  });
}
