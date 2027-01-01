import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import type {
  NutritionCyclingMode,
  NutritionDayType,
  NutritionEntry,
} from '@/src/domain/types';
import type { AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { calculateFoodTotals, getStatusTagLabel } from '@/src/lib/nutrition';
import type { WeeklyTrainingNutritionContext } from '@/src/lib/nutritionContext';
import type {
  AutoBoostFactorCode,
  DynamicNutritionPlan,
} from '@/src/lib/nutritionDynamicEngine';
import {
  isAIConfigured,
  requestNutritionCoach,
  type NutritionCoachData,
} from '@/src/services/aiService';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';

/* -------------------------------------------------------------------------- */
/* 1. Token resolution helpers (defensive against theme shape changes)        */
/* -------------------------------------------------------------------------- */

const SPACE_XS = spacing.xs;
const SPACE_SM = spacing.sm;
const SPACE_MD = spacing.md;
const RADIUS_SM = radius.sm;

const FONT_CAPTION = typography.caption.fontSize ?? 12;
const FONT_BODY = typography.subhead.fontSize ?? 14;
const FONT_TITLE = typography.headline.fontSize ?? 16;

/* -------------------------------------------------------------------------- */
/* 2. Pure helpers                                                            */
/* -------------------------------------------------------------------------- */

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
};

const roundKcal = (value: number): number => (Number.isFinite(value) ? Math.round(value) : 0);

const formatSignedKcal = (value: number): string => {
  const rounded = roundKcal(value);
  if (rounded === 0) return '0';
  return `${rounded > 0 ? '+' : '-'}${Math.abs(rounded)}`;
};

const formatBoostPercent = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) return '0';
  return `${Math.round(value * 100)}`;
};

const AUTO_BOOST_FACTOR_LABELS: Record<AutoBoostFactorCode, { zh: string; en: string }> = {
  deload_week: { zh: '减载周收窄', en: 'deload week narrowed' },
  phase_hypertrophy: { zh: '肌肥大期', en: 'hypertrophy phase' },
  phase_strength: { zh: '力量/冲刺期', en: 'strength/peaking phase' },
  heavy_compound: { zh: '下肢/大复合主项', en: 'lower-body / big compound' },
  high_volume: { zh: '高容量(≥20组)', en: 'high volume (≥20 sets)' },
  moderate_high_volume: { zh: '中高容量(15-19组)', en: 'moderate-high volume (15-19 sets)' },
  low_volume: { zh: '轻容量(≤10组)', en: 'low volume (≤10 sets)' },
  long_session: { zh: '长时长(≥85分)', en: 'long session (≥85 min)' },
  short_session: { zh: '短时长(≤45分)', en: 'short session (≤45 min)' },
  high_intensity: { zh: '高强度(RPE≥8.5)', en: 'high intensity (RPE≥8.5)' },
  frequency_capped: { zh: '高频休息日保护限幅', en: 'frequency-capped for rest-day protection' },
  default_plan: { zh: '按周频次自动匹配', en: 'auto-matched by weekly frequency' },
};

export type DayTypeBadgeTone = 'primary' | 'success' | 'neutral';

export interface DayTypeBadgeMeta {
  label: string;
  shortLabel: string;
  tone: DayTypeBadgeTone;
}

/**
 * Resolve the badge copy / tone for a nutrition day type.
 * `flat` cycling always collapses to a neutral "standard day" badge.
 */
export const getDayTypeBadgeMeta = (
  dayType: NutritionDayType,
  cyclingMode: NutritionCyclingMode,
  isZh: boolean,
): DayTypeBadgeMeta => {
  if (cyclingMode === 'flat') {
    return isZh
      ? { label: '常规日', shortLabel: '常规', tone: 'neutral' }
      : { label: 'Standard day', shortLabel: 'Std', tone: 'neutral' };
  }

  if (dayType === 'heavy') {
    return isZh
      ? { label: '重训高碳', shortLabel: '重训', tone: 'primary' }
      : { label: 'Heavy day', shortLabel: 'Heavy', tone: 'primary' };
  }

  if (dayType === 'training') {
    return isZh
      ? { label: '训练日', shortLabel: '训练', tone: 'success' }
      : { label: 'Training day', shortLabel: 'Train', tone: 'success' };
  }

  return isZh
    ? { label: '休息日', shortLabel: '休息', tone: 'neutral' }
    : { label: 'Rest day', shortLabel: 'Rest', tone: 'neutral' };
};

/* -------------------------------------------------------------------------- */
/* 3. Component types                                                         */
/* -------------------------------------------------------------------------- */

export interface DynamicNutritionPanelProps {
  isZh: boolean;
  todayDate: string;
  totals: { calories: number; protein: number; carbs: number; fat: number };
  dynamicPlan: DynamicNutritionPlan;
  effectiveWeeklyContext: WeeklyTrainingNutritionContext;
  insightEntries: readonly NutritionEntry[];
  latestBodyweightKg?: number | null;
  adaptiveTdee?: AdaptiveTdeeResult | null;
  isPartialLog: boolean;
  onCycleDayTypeOverride: () => void;
  onTogglePartialLog: () => void;
  onOpenTargetSheet: () => void;
}

interface MacroCellModel {
  key: string;
  label: string;
  value: number;
  target: number;
  barColor: string;
  footnote: string;
  footnoteColor: string;
  warningNote: string | null;
}

/* -------------------------------------------------------------------------- */
/* 4. Component                                                               */
/* -------------------------------------------------------------------------- */

export const DynamicNutritionPanel: React.FC<DynamicNutritionPanelProps> = ({
  isZh,
  todayDate,
  totals,
  dynamicPlan,
  effectiveWeeklyContext,
  insightEntries,
  latestBodyweightKg,
  adaptiveTdee,
  isPartialLog,
  onCycleDayTypeOverride,
  onTogglePartialLog,
  onOpenTargetSheet,
}) => {
  const theme = useThemeColors();
  const [isFormulaExpanded, setIsFormulaExpanded] = useState(false);
  const [coachLoading, setCoachLoading] = useState(false);
  const [coachError, setCoachError] = useState<string | null>(null);
  const [coachData, setCoachData] = useState<NutritionCoachData | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setCoachData(null);
    setCoachError(null);
  }, [todayDate]);

  const onDismissCoach = useCallback(() => {
    setCoachData(null);
    setCoachError(null);
  }, []);

  const onRequestCoach = useCallback(
    async (bypassCache = false) => {
      if (coachLoading) return;
      if (!isAIConfigured()) {
        setCoachError(
          isZh ? 'AI 服务尚未配置，请先在设置中完成连接。' : 'AI service is not configured yet.',
        );
        return;
      }
      triggerHapticSelection();
      setCoachLoading(true);
      setCoachError(null);
      try {
        const todayCtx = effectiveWeeklyContext.days[todayDate];
        const recentDays = insightEntries
          .filter((entry) => entry.date <= todayDate)
          .slice(0, 7)
          .map((entry) => {
            const m = calculateFoodTotals(entry.foodItems ?? []);
            return {
              date: entry.date,
              calories: entry.totalCalories && entry.totalCalories > 0 ? entry.totalCalories : m.calories,
              protein: entry.totalProtein && entry.totalProtein > 0 ? entry.totalProtein : m.protein,
              carbs: entry.totalCarbs && entry.totalCarbs > 0 ? entry.totalCarbs : m.carbs,
              fat: entry.totalFat && entry.totalFat > 0 ? entry.totalFat : m.fat,
              dayType: entry.dayTypeOverride ?? effectiveWeeklyContext.days[entry.date]?.effectiveDayType,
              statusTags: (entry.statusTags ?? []).map((tag) => getStatusTagLabel(tag, isZh)),
              isPartialLog: Boolean(entry.isPartialLog),
            };
          });
        const res = await requestNutritionCoach(
          {
            date: todayDate,
            locale: isZh ? 'zh-CN' : 'en',
            goal: dynamicPlan.goal,
            dayType: dynamicPlan.dayType,
            cyclingMode: dynamicPlan.cyclingMode,
            rolloverMode: dynamicPlan.rolloverMode,
            bodyweightKg: latestBodyweightKg && latestBodyweightKg > 0 ? latestBodyweightKg : undefined,
            todayTotals: totals,
            todayTargets: {
              calories: dynamicPlan.effectiveTargets.calories,
              protein: dynamicPlan.effectiveTargets.protein,
              carbs: dynamicPlan.effectiveTargets.carbs,
              fat: dynamicPlan.effectiveTargets.fat,
              fatFloor: dynamicPlan.effectiveTargets.fatFloor,
              fatSoftCap: dynamicPlan.effectiveTargets.fatSoftCap,
            },
            breakdown: {
              baseAvgCalories: dynamicPlan.breakdown.baseAvgCalories,
              dayTypeDeltaKcal: dynamicPlan.breakdown.dayTypeDeltaKcal,
              rolloverDeltaKcal: dynamicPlan.breakdown.rolloverDeltaKcal,
              priorCumulativeDeviationKcal: dynamicPlan.breakdown.priorCumulativeDeviationKcal,
              guardrailsTriggered: dynamicPlan.breakdown.guardrailsTriggered,
            },
            weeklyBudget: {
              weeklyBudgetCalories: dynamicPlan.weeklyBudget.weeklyBudgetCalories,
              weeklyConsumedCalories: dynamicPlan.weeklyBudget.weeklyConsumedCalories,
              weeklyRemainingCalories: dynamicPlan.weeklyBudget.weeklyRemainingCalories,
            },
            todayTrainingSummary: todayCtx
              ? {
                  programDayTitle: todayCtx.programDayTitle,
                  hasCompletedWorkout: todayCtx.hasCompletedWorkout,
                  hasActiveWorkout: todayCtx.hasActiveWorkout,
                  completedVolume: todayCtx.completedVolume,
                  isDeloadWeek: effectiveWeeklyContext.isDeloadWeek,
                }
              : undefined,
            recentDays,
            adaptiveTdee: adaptiveTdee
              ? {
                  confidence: adaptiveTdee.confidence,
                  estimatedTdee: adaptiveTdee.estimatedTdee,
                  weeklyWeightChangePct: adaptiveTdee.weeklyWeightChangePct,
                  targetWeeklyWeightRatePct: adaptiveTdee.targetWeeklyWeightRatePct,
                }
              : undefined,
          },
          { bypassCache },
        );
        if (isMountedRef.current) setCoachData(res.data);
      } catch (err) {
        if (isMountedRef.current) {
          setCoachError(
            err instanceof Error
              ? err.message
              : isZh
                ? 'AI 营养教练暂不可用，请稍后重试。'
                : 'AI nutrition coach is unavailable right now.',
          );
        }
      } finally {
        if (isMountedRef.current) setCoachLoading(false);
      }
    },
    [adaptiveTdee, coachLoading, dynamicPlan, effectiveWeeklyContext, insightEntries, isZh, latestBodyweightKg, todayDate, totals],
  );

  const palette = useMemo(
    () => ({
      divider: theme.divider,
      surfaceSecondary: theme.surfaceSecondary,
      text: theme.textPrimary,
      textSecondary: theme.textSecondary,
      primary: theme.primary,
      primaryText: theme.primaryText,
      primarySoft: theme.primarySoft,
      success: theme.success,
      warning: theme.warning,
    }),
    [theme],
  );

  /* --- derived plan values ------------------------------------------------- */
  const badge = getDayTypeBadgeMeta(dynamicPlan.dayType, dynamicPlan.cyclingMode, isZh);
  const targets = dynamicPlan.effectiveTargets;
  const breakdown = dynamicPlan.breakdown;
  const weekly = dynamicPlan.weeklyBudget;
  const ignoredCount = breakdown.ignoredPartialDates.length;

  const toneAccent =
    badge.tone === 'primary'
      ? palette.primary
      : badge.tone === 'success'
        ? palette.success
        : palette.textSecondary;
  const toneText =
    badge.tone === 'primary'
      ? palette.primary
      : badge.tone === 'success'
        ? palette.success
        : palette.text;

  const showFormulaBar =
    breakdown.dayTypeDeltaKcal !== 0 ||
    breakdown.rolloverDeltaKcal !== 0 ||
    dynamicPlan.deloadMaintenanceAdvisory ||
    ignoredCount > 0;

  const formulaSummary = useMemo(() => {
    const segments: string[] = [
      `${isZh ? '基准' : 'Base'} ${roundKcal(breakdown.baseAvgCalories)}`,
    ];

    if (breakdown.dayTypeDeltaKcal !== 0) {
      const isRestDay = dynamicPlan.dayType === 'rest';
      const showAutoBoost =
        !isRestDay && breakdown.isAutoBoost && breakdown.appliedBoostPct > 0;
      const showManualBoost =
        !isRestDay && !breakdown.isAutoBoost && breakdown.appliedBoostPct > 0;

      if (showAutoBoost || showManualBoost) {
        const boostPct = formatBoostPercent(breakdown.appliedBoostPct);
        const boostTag = showAutoBoost
          ? isZh
            ? `(+${boostPct}% 自动)`
            : ` (+${boostPct}% auto)`
          : isZh
            ? `(+${boostPct}%)`
            : ` (+${boostPct}%)`;
        segments.push(
          `${badge.label}${boostTag} ${formatSignedKcal(breakdown.dayTypeDeltaKcal)}`,
        );
      } else {
        segments.push(`${badge.label} ${formatSignedKcal(breakdown.dayTypeDeltaKcal)}`);
      }
    }
    if (breakdown.rolloverDeltaKcal !== 0) {
      segments.push(
        `${isZh ? '周结转' : 'Rollover'} ${formatSignedKcal(breakdown.rolloverDeltaKcal)}`,
      );
    }
    if (ignoredCount > 0) {
      segments.push(
        isZh ? `忽略 ${ignoredCount} 天未记全` : `${ignoredCount} partial day(s) ignored`,
      );
    }
    if (dynamicPlan.deloadMaintenanceAdvisory) {
      segments.push(isZh ? '减载周维持' : 'Deload maintain');
    }

    return `${segments.join(' · ')} = ${roundKcal(breakdown.effectiveCalories)} kcal`;
  }, [
    isZh,
    badge.label,
    dynamicPlan.dayType,
    dynamicPlan.deloadMaintenanceAdvisory,
    breakdown.baseAvgCalories,
    breakdown.dayTypeDeltaKcal,
    breakdown.rolloverDeltaKcal,
    breakdown.effectiveCalories,
    breakdown.isAutoBoost,
    breakdown.appliedBoostPct,
    ignoredCount,
  ]);

  const formulaDetails = useMemo(() => {
    const lines: string[] = [];
    const guardrails = breakdown.guardrailsTriggered;

    if (
      breakdown.isAutoBoost &&
      breakdown.boostFactors.length > 0 &&
      dynamicPlan.cyclingMode !== 'flat'
    ) {
      const boostPct = formatBoostPercent(breakdown.appliedBoostPct);
      const factorLabels = breakdown.boostFactors.map((factor) => {
        const label = AUTO_BOOST_FACTOR_LABELS[factor];
        if (!label) return factor;
        return isZh ? label.zh : label.en;
      });
      lines.push(
        isZh
          ? `课表自动上浮 +${boostPct}%（依据：${factorLabels.join(' · ')}）`
          : `Auto schedule boost +${boostPct}% (factors: ${factorLabels.join(' · ')})`,
      );
    }

    if (guardrails.includes('protein_locked')) {
      lines.push(
        isZh
          ? `蛋白锁定在 ${roundKcal(targets.protein)}g，不随热量结转缩放`
          : `Protein locked at ${roundKcal(targets.protein)}g and never scaled by rollover`,
      );
    }
    if (breakdown.rolloverDeltaKcal !== 0 || guardrails.includes('daily_cap_clamped')) {
      lines.push(
        isZh
          ? '单日结转按 ±12%（且 ≤280 kcal）封顶'
          : 'Daily rollover is capped at ±12% (and ≤280 kcal)',
      );
    }
    if (guardrails.includes('heavy_day_protected')) {
      lines.push(
        isZh
          ? '重训日结转吸收比例减半，优先保证训练日热量'
          : 'Heavy days absorb at most half of the rollover cap',
      );
    }
    if (targets.fatFloor > 0) {
      lines.push(
        isZh
          ? `脂肪底线 ≥ ${roundKcal(targets.fatFloor)}g 受保护`
          : `Fat floor protected at ≥ ${roundKcal(targets.fatFloor)}g`,
      );
    }
    if (guardrails.includes('carb_floor_protected')) {
      lines.push(
        isZh
          ? `碳水底线 ≥ ${roundKcal(targets.carbFloor)}g 受保护`
          : `Carb floor protected at ≥ ${roundKcal(targets.carbFloor)}g`,
      );
    }
    if (ignoredCount > 0) {
      lines.push(
        isZh
          ? `已忽略 ${ignoredCount} 天未记全记录，不计入结转与 TDEE`
          : `${ignoredCount} partial-log day(s) ignored for rollover and TDEE`,
      );
    }
    if (dynamicPlan.deloadMaintenanceAdvisory) {
      lines.push(
        isZh
          ? '减载周热量维持提示：训练量下降，热量不再额外削减'
          : 'Deload week advisory: keep calories at maintenance instead of cutting',
      );
    }

    return lines;
  }, [
    isZh,
    dynamicPlan.cyclingMode,
    dynamicPlan.deloadMaintenanceAdvisory,
    breakdown.guardrailsTriggered,
    breakdown.rolloverDeltaKcal,
    breakdown.isAutoBoost,
    breakdown.appliedBoostPct,
    breakdown.boostFactors,
    targets.protein,
    targets.fatFloor,
    targets.carbFloor,
    ignoredCount,
  ]);

  /* --- calories / weekly pool --------------------------------------------- */
  const calorieTarget = Math.max(0, roundKcal(targets.calories));
  const calorieRatio = calorieTarget > 0 ? totals.calories / calorieTarget : 0;
  const calorieBarColor = calorieRatio > 1.1 ? palette.warning : palette.primary;
  const calorieOver = Math.max(0, roundKcal(totals.calories) - calorieTarget);

  const weeklyBudgetKcal = Math.max(0, roundKcal(weekly.weeklyBudgetCalories));
  const weeklyConsumedKcal = Math.max(0, roundKcal(weekly.weeklyConsumedCalories));
  const weeklyRemainingKcal = Math.max(0, roundKcal(weekly.weeklyRemainingCalories));

  /* --- macro cells --------------------------------------------------------- */
  const bodyweightKg =
    typeof latestBodyweightKg === 'number' &&
    Number.isFinite(latestBodyweightKg) &&
    latestBodyweightKg > 0
      ? latestBodyweightKg
      : null;

  const proteinPerKg = bodyweightKg !== null ? totals.protein / bodyweightKg : null;
  const proteinRemaining = roundKcal(targets.protein - totals.protein);
  const carbRemaining = roundKcal(targets.carbs - totals.carbs);

  const fatBelowFloor = totals.calories > 0 && totals.fat < targets.fatFloor;
  const fatAboveSoftCap = totals.fat > targets.fatSoftCap;
  const fatWarning = fatBelowFloor
    ? isZh
      ? '低于底线'
      : 'Below floor'
    : fatAboveSoftCap
      ? isZh
        ? '偏高'
        : 'Above soft cap'
      : null;

  const proteinFootnote =
    proteinPerKg !== null
      ? `${proteinPerKg.toFixed(1)} g/kg`
      : proteinRemaining >= 0
        ? isZh
          ? `剩余 ${proteinRemaining}g`
          : `${proteinRemaining}g left`
        : isZh
          ? `超出 ${Math.abs(proteinRemaining)}g`
          : `${Math.abs(proteinRemaining)}g over`;

  const carbFootnote =
    carbRemaining >= 0
      ? isZh
        ? `剩余 ${carbRemaining}g`
        : `${carbRemaining}g left`
      : isZh
        ? `超出 ${Math.abs(carbRemaining)}g`
        : `${Math.abs(carbRemaining)}g over`;

  const macroCells: MacroCellModel[] = [
    {
      key: 'protein',
      label: isZh ? '蛋白' : 'Protein',
      value: totals.protein,
      target: targets.protein,
      barColor: palette.primary,
      footnote: proteinFootnote,
      footnoteColor: palette.textSecondary,
      warningNote: null,
    },
    {
      key: 'carbs',
      label: isZh ? '碳水' : 'Carbs',
      value: totals.carbs,
      target: targets.carbs,
      barColor: palette.primary,
      footnote: carbFootnote,
      footnoteColor: carbRemaining < 0 ? palette.warning : palette.textSecondary,
      warningNote: null,
    },
    {
      key: 'fat',
      label: isZh ? '脂肪' : 'Fat',
      value: totals.fat,
      target: targets.fat,
      barColor: fatWarning ? palette.warning : palette.primary,
      footnote: isZh
        ? `底线 ≥${roundKcal(targets.fatFloor)}g`
        : `Floor ≥${roundKcal(targets.fatFloor)}g`,
      footnoteColor: fatWarning ? palette.warning : palette.textSecondary,
      warningNote: fatWarning,
    },
  ];

  /* --- coach --------------------------------------------------------------- */
  const showCoachSection = coachLoading || Boolean(coachError) || Boolean(coachData);
  const coachActions =
    coachData && Array.isArray(coachData.mealActionPlan)
      ? coachData.mealActionPlan.slice(0, 3)
      : [];

  const dividerTop = { borderTopWidth: 1, borderTopColor: palette.divider };

  /* ---------------------------------------------------------------------- */
  /* Render                                                                 */
  /* ---------------------------------------------------------------------- */

  return (
    <View style={styles.root}>
      {/* 1. Top action row ------------------------------------------------- */}
      <View style={styles.topRow}>
        <Pressable
          onPress={onCycleDayTypeOverride}
          accessibilityRole="button"
          accessibilityLabel={
            isZh ? `切换今日日型，当前${badge.label}` : `Switch today's day type, current ${badge.label}`
          }
          style={({ pressed }) => [
            styles.pill,
            {
              backgroundColor: palette.surfaceSecondary,
              borderRadius: RADIUS_SM,
              opacity: pressed ? 0.65 : 1,
            },
          ]}
        >
          <View style={[styles.dot, { backgroundColor: toneAccent }]} />
          <Text style={[styles.pillText, { color: toneText }]} numberOfLines={1}>
            {badge.label}
            {dynamicPlan.isManualDayTypeOverride ? (isZh ? '·手动' : ' · Manual') : ''}
          </Text>
        </Pressable>

        <View style={styles.topRight}>
          <Pressable
            onPress={onOpenTargetSheet}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.actionButton,
              {
                backgroundColor: palette.surfaceSecondary,
                borderRadius: RADIUS_SM,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Text style={[styles.actionText, { color: palette.text }]}>
              {isZh ? '目标' : 'Targets'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => onRequestCoach()}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.actionButton,
              styles.actionButtonSpacing,
              {
                backgroundColor: palette.primarySoft,
                borderRadius: RADIUS_SM,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Text
              style={[styles.actionText, { color: palette.primary }]}
              numberOfLines={1}
            >
              {coachLoading ? (isZh ? '加载中…' : 'Loading…') : isZh ? 'AI 教练' : 'AI Coach'}
            </Text>
          </Pressable>
        </View>
      </View>

      {/* 2. Transparent formula bar ---------------------------------------- */}
      {showFormulaBar ? (
        <View style={[styles.section, dividerTop]}>
          <Pressable
            onPress={() => setIsFormulaExpanded((prev) => !prev)}
            accessibilityRole="button"
            accessibilityState={{ expanded: isFormulaExpanded }}
            style={styles.formulaButton}
          >
            <Text
              style={[styles.formulaText, { color: palette.text }]}
              numberOfLines={isFormulaExpanded ? 2 : 1}
            >
              {formulaSummary}
            </Text>
            <Text style={[styles.formulaChevron, { color: palette.textSecondary }]}>
              {isFormulaExpanded ? (isZh ? '收起' : 'Less') : isZh ? '明细' : 'Detail'}
            </Text>
          </Pressable>

          {isFormulaExpanded && formulaDetails.length > 0 ? (
            <View style={styles.formulaDetails}>
              {formulaDetails.map((line, index) => (
                <View key={`formula-detail-${index}`} style={styles.formulaDetailRow}>
                  <Text style={[styles.formulaDetailBullet, { color: palette.textSecondary }]}>
                    ·
                  </Text>
                  <Text style={[styles.formulaDetailText, { color: palette.textSecondary }]}>
                    {line}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* 3. Calories bar + weekly pool ------------------------------------- */}
      <View style={[styles.section, dividerTop]}>
        <View style={styles.calorieHeader}>
          <Text style={[styles.sectionLabel, { color: palette.textSecondary }]}>
            {isZh ? '今日热量' : 'Calories'}
          </Text>
          <Text style={[styles.calorieValue, { color: palette.text }]}>
            {roundKcal(totals.calories)} / {calorieTarget} kcal
          </Text>
        </View>

        <View style={[styles.barTrack, { backgroundColor: palette.surfaceSecondary }]}>
          <View
            style={[
              styles.barFill,
              { flex: clamp01(calorieRatio), backgroundColor: calorieBarColor },
            ]}
          />
          <View style={{ flex: 1 - clamp01(calorieRatio) }} />
        </View>

        {calorieOver > 0 ? (
          <Text style={[styles.overHint, { color: palette.warning }]}>
            {isZh ? `超出目标 ${calorieOver} kcal` : `${calorieOver} kcal over target`}
          </Text>
        ) : null}

        <Text style={[styles.weeklyLine, { color: palette.textSecondary }]}>
          {isZh
            ? `本周预算 已用 ${weeklyConsumedKcal} / ${weeklyBudgetKcal} kcal · 剩余 ${weeklyRemainingKcal} kcal`
            : `Weekly budget used ${weeklyConsumedKcal} / ${weeklyBudgetKcal} kcal · ${weeklyRemainingKcal} kcal left`}
        </Text>
      </View>

      {/* 4. Three flat macro columns --------------------------------------- */}
      <View style={[styles.section, dividerTop]}>
        <View style={styles.macroRow}>
          {macroCells.map((cell, index) => {
            const ratio = cell.target > 0 ? cell.value / cell.target : 0;
            return (
              <View
                key={cell.key}
                style={[
                  styles.macroCell,
                  index > 0 ? styles.macroCellSpacing : null,
                  { backgroundColor: palette.surfaceSecondary, borderRadius: RADIUS_SM },
                ]}
              >
                <Text
                  style={[styles.macroLabel, { color: palette.textSecondary }]}
                  numberOfLines={1}
                >
                  {cell.label}
                </Text>
                <Text style={[styles.macroValue, { color: palette.text }]} numberOfLines={1}>
                  {roundKcal(cell.value)}/{roundKcal(cell.target)}g
                </Text>

                <View style={[styles.barTrack, { backgroundColor: palette.divider }]}>
                  <View
                    style={[
                      styles.barFill,
                      { flex: clamp01(ratio), backgroundColor: cell.barColor },
                    ]}
                  />
                  <View style={{ flex: 1 - clamp01(ratio) }} />
                </View>

                <Text
                  style={[styles.macroFootnote, { color: cell.footnoteColor }]}
                  numberOfLines={1}
                >
                  {cell.footnote}
                </Text>

                {cell.warningNote ? (
                  <Text style={[styles.macroWarning, { color: palette.warning }]} numberOfLines={1}>
                    {cell.warningNote}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      </View>

      {/* 5. Partial-log toggle --------------------------------------------- */}
      <Pressable
        onPress={onTogglePartialLog}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isPartialLog }}
        style={[styles.toggleRow, dividerTop]}
      >
        <View
          style={[
            styles.checkbox,
            {
              borderColor: isPartialLog ? palette.primary : palette.divider,
              backgroundColor: isPartialLog ? palette.primary : 'transparent',
            },
          ]}
        >
          {isPartialLog ? (
            <Text style={[styles.checkboxTick, { color: palette.primaryText }]}>✓</Text>
          ) : null}
        </View>

        <View style={styles.toggleTextWrap}>
          <Text style={[styles.toggleLabel, { color: palette.text }]}>
            {isZh ? '今日未记全' : 'Partial log today'}
          </Text>
          <Text
            style={[
              styles.toggleHint,
              { color: isPartialLog ? palette.text : palette.textSecondary },
            ]}
            numberOfLines={2}
          >
            {isPartialLog
              ? isZh
                ? '不计入明日结转与 TDEE'
                : 'Excluded from tomorrow rollover and TDEE'
              : isZh
                ? '勾选后不计入明日结转与 TDEE'
                : 'Tick to exclude it from rollover and TDEE'}
          </Text>
        </View>
      </Pressable>

      {/* 6. Inline AI nutrition coach -------------------------------------- */}
      {showCoachSection ? (
        <View style={[styles.section, dividerTop]}>
          <View style={styles.coachHeader}>
            <Text style={[styles.coachTitle, { color: palette.text }]} numberOfLines={1}>
              {isZh ? 'AI 营养教练' : 'AI Nutrition Coach'}
            </Text>

            <View style={styles.coachActions}>
              <Pressable
                onPress={() => onRequestCoach(true)}
                disabled={coachLoading}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.coachActionButton,
                  { opacity: coachLoading ? 0.4 : pressed ? 0.6 : 1 },
                ]}
              >
                <Text style={[styles.coachActionText, { color: palette.primary }]}>
                  {isZh ? '刷新' : 'Refresh'}
                </Text>
              </Pressable>

              <Pressable
                onPress={onDismissCoach}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.coachActionButton,
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Text style={[styles.coachActionText, { color: palette.textSecondary }]}>
                  {isZh ? '收起' : 'Hide'}
                </Text>
              </Pressable>
            </View>
          </View>

          {coachLoading ? (
            <View style={styles.coachLoadingRow}>
              <ActivityIndicator size="small" color={palette.primary} />
              <Text style={[styles.coachMuted, { color: palette.textSecondary }]}>
                {isZh ? '正在生成今日建议…' : 'Generating today’s guidance…'}
              </Text>
            </View>
          ) : null}

          {!coachLoading && coachError ? (
            <Text style={[styles.coachError, { color: palette.warning }]}>{coachError}</Text>
          ) : null}

          {!coachLoading && !coachError && coachData ? (
            <View>
              {coachData.headline ? (
                <Text style={[styles.coachHeadline, { color: palette.text }]}>
                  {coachData.headline}
                </Text>
              ) : null}

              {coachData.diagnosis ? (
                <Text style={[styles.coachBody, { color: palette.textSecondary }]}>
                  {coachData.diagnosis}
                </Text>
              ) : null}

              {coachActions.length > 0 ? (
                <View style={styles.coachPlanList}>
                  {coachActions.map((action, index) => (
                    <View key={`coach-action-${index}`} style={styles.coachPlanRow}>
                      <Text
                        style={[styles.coachPlanTag, { color: palette.primary }]}
                        numberOfLines={1}
                      >
                        {action.timing}
                      </Text>
                      <Text style={[styles.coachPlanText, { color: palette.text }]}>
                        {action.suggestion}
                        {action.approxMacros ? ` · ${action.approxMacros}` : ''}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {coachData.tomorrowGuidance ? (
                <View style={styles.coachBlock}>
                  <Text style={[styles.coachBlockLabel, { color: palette.textSecondary }]}>
                    {isZh ? '明日建议' : 'Tomorrow'}
                  </Text>
                  <Text style={[styles.coachBody, { color: palette.text }]}>
                    {coachData.tomorrowGuidance}
                  </Text>
                </View>
              ) : null}

              {coachData.guardrailReminder ? (
                <Text style={[styles.coachGuardrail, { color: palette.warning }]}>
                  {coachData.guardrailReminder}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
};

/* -------------------------------------------------------------------------- */
/* 5. Styles                                                                  */
/* -------------------------------------------------------------------------- */

const styles = StyleSheet.create({
  root: {
    width: '100%',
  },
  section: {
    paddingVertical: SPACE_MD,
  },

  /* --- top action row ---------------------------------------------------- */
  topRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACE_SM,
    paddingVertical: SPACE_SM,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
  },
  pill: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACE_MD,
    paddingVertical: SPACE_SM,
    flexShrink: 0,
  },
  pillText: {
    fontSize: FONT_BODY,
    fontWeight: '600',
    marginLeft: SPACE_SM,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: radius.full,
  },
  actionButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: SPACE_MD,
  },
  actionButtonSpacing: {
    marginLeft: SPACE_SM,
  },
  actionText: {
    fontSize: FONT_BODY,
    fontWeight: '600',
  },

  /* --- formula bar ------------------------------------------------------- */
  formulaButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: SPACE_SM,
  },
  formulaText: {
    flex: 1,
    fontSize: FONT_CAPTION,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    marginRight: SPACE_SM,
  },
  formulaChevron: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
  },
  formulaDetails: {
    paddingLeft: SPACE_XS,
  },
  formulaDetailRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: SPACE_XS,
  },
  formulaDetailBullet: {
    width: 12,
    fontSize: FONT_CAPTION,
    lineHeight: FONT_CAPTION + 6,
  },
  formulaDetailText: {
    flex: 1,
    fontSize: FONT_CAPTION,
    lineHeight: FONT_CAPTION + 6,
  },

  /* --- calorie bar ------------------------------------------------------- */
  calorieHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: SPACE_SM,
  },
  sectionLabel: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
  },
  calorieValue: {
    fontSize: FONT_TITLE,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  barTrack: {
    height: 6,
    borderRadius: radius.xs,
    overflow: 'hidden',
    flexDirection: 'row',
  },
  barFill: {
    height: '100%',
  },
  overHint: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
    marginTop: SPACE_XS,
    fontVariant: ['tabular-nums'],
  },
  weeklyLine: {
    fontSize: FONT_CAPTION,
    marginTop: SPACE_SM,
    fontVariant: ['tabular-nums'],
  },

  /* --- macro columns ----------------------------------------------------- */
  macroRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  macroCell: {
    flex: 1,
    paddingVertical: SPACE_SM,
    paddingHorizontal: SPACE_SM,
  },
  macroCellSpacing: {
    marginLeft: SPACE_SM,
  },
  macroLabel: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
    marginBottom: SPACE_XS,
  },
  macroValue: {
    fontSize: FONT_BODY,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginBottom: SPACE_XS,
  },
  macroFootnote: {
    fontSize: FONT_CAPTION,
    marginTop: SPACE_XS,
    fontVariant: ['tabular-nums'],
  },
  macroWarning: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
    marginTop: SPACE_XS,
  },

  /* --- partial log toggle ------------------------------------------------ */
  toggleRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: SPACE_SM,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: radius.xs,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxTick: {
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 14,
  },
  toggleTextWrap: {
    flex: 1,
    marginLeft: SPACE_MD,
  },
  toggleLabel: {
    fontSize: FONT_BODY,
    fontWeight: '600',
  },
  toggleHint: {
    fontSize: FONT_CAPTION,
    marginTop: 2,
  },

  /* --- AI coach ---------------------------------------------------------- */
  coachHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  coachTitle: {
    fontSize: FONT_BODY,
    fontWeight: '600',
    flexShrink: 1,
  },
  coachActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  coachActionButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: SPACE_MD,
  },
  coachActionText: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
  },
  coachLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: SPACE_SM,
  },
  coachMuted: {
    fontSize: FONT_CAPTION,
    marginLeft: SPACE_SM,
    flex: 1,
  },
  coachError: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
    marginTop: SPACE_SM,
  },
  coachHeadline: {
    fontSize: FONT_BODY,
    fontWeight: '600',
    marginTop: SPACE_SM,
  },
  coachBody: {
    fontSize: FONT_CAPTION,
    lineHeight: FONT_CAPTION + 6,
    marginTop: SPACE_XS,
  },
  coachPlanList: {
    marginTop: SPACE_SM,
  },
  coachPlanRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: SPACE_XS,
  },
  coachPlanTag: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
    width: 66,
  },
  coachPlanText: {
    flex: 1,
    fontSize: FONT_CAPTION,
    lineHeight: FONT_CAPTION + 6,
  },
  coachBlock: {
    marginTop: SPACE_SM,
  },
  coachBlockLabel: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
  },
  coachGuardrail: {
    fontSize: FONT_CAPTION,
    fontWeight: '600',
    lineHeight: FONT_CAPTION + 6,
    marginTop: SPACE_SM,
  },
});
