import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { useTranslation } from 'react-i18next';
import { LineChart } from '@/src/components/charts/LineChart';
import { SegmentedSlider } from '@/src/components/ui';
import type { NutritionEntry, Profile } from '@/src/domain/types';
import type { AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import { formatLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  computeNutritionAdherenceDetails,
  summarizeNutritionPeriod,
} from '@/src/lib/nutrition';
import { resolveBaselineNutritionTargets } from '@/src/services/nutritionTargetsFacade';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

type WindowKey = '7' | '14' | '30';
type NutritionMetric = 'calories' | 'protein' | 'carbs' | 'fat';
type InsightTone = 'neutral' | 'success' | 'warning';

export interface NutritionAnalyticsCardProps {
  entries: NutritionEntry[];
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  profile: Profile | null;
  latestBodyweightKg?: number | null;
  isZh: boolean;
  cardStyle?: StyleProp<ViewStyle>;
  adaptiveTdee?: AdaptiveTdeeResult | null;
  trainingDatesSet?: ReadonlySet<string>;
}

const METRIC_OPTIONS: ReadonlyArray<{
  key: NutritionMetric;
  zh: string;
  en: string;
}> = [
  { key: 'calories', zh: '热量', en: 'Calories' },
  { key: 'protein', zh: '蛋白', en: 'Protein' },
  { key: 'carbs', zh: '碳水', en: 'Carbs' },
  { key: 'fat', zh: '脂肪', en: 'Fat' },
];

const formatWeightDelta = (delta: number): string => {
  if (!Number.isFinite(delta)) return '—';
  const rounded = Math.round(delta * 10) / 10;
  if (Math.abs(rounded) < 0.05) return '0.0 kg';
  const sign = rounded > 0 ? '+' : '-';
  return `${sign}${Math.abs(rounded).toFixed(1)} kg`;
};

const formatSignedPct = (value: number): string => {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(2)}%`;
};

interface KpiCellProps {
  label: string;
  value: string;
  sub: string;
  subTone?: 'tertiary' | 'warning';
}

function KpiCell({ label, value, sub, subTone = 'tertiary' }: KpiCellProps) {
  const theme = useThemeColors();
  const isWarning = subTone === 'warning';

  return (
    <View style={styles.kpiCell}>
      <Text style={[styles.kpiLabel, { color: theme.textSecondary }]} numberOfLines={1}>
        {label}
      </Text>
      <Text
        style={[styles.kpiValue, { color: theme.textPrimary }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
      >
        {value}
      </Text>
      <View style={styles.kpiSubRow}>
        {isWarning ? (
          <View style={[styles.warnDot, { backgroundColor: theme.warning }]}>
            <Text style={[styles.warnDotText, { color: theme.primaryText }]}>!</Text>
          </View>
        ) : null}
        <Text
          style={[
            styles.kpiSub,
            { color: isWarning ? theme.warning : theme.textTertiary },
          ]}
          numberOfLines={1}
        >
          {sub}
        </Text>
      </View>
    </View>
  );
}

interface TdeeInsight {
  label: string;
  headline: string;
  detail: string;
  status: string;
  statusTone: InsightTone;
}

export function NutritionAnalyticsCard({
  entries,
  bodyweightEntries,
  profile,
  latestBodyweightKg,
  isZh,
  cardStyle,
  adaptiveTdee,
  trainingDatesSet,
}: NutritionAnalyticsCardProps) {
  const theme = useThemeColors();
  const { t } = useTranslation();
  const [windowKey, setWindowKey] = React.useState<WindowKey>('14');
  const windowDays = Number(windowKey);
  const [metric, setMetric] = React.useState<NutritionMetric>('protein');

  const fullTargets = React.useMemo(
    () =>
      resolveBaselineNutritionTargets({
        profile,
        latestBodyweightKg: latestBodyweightKg ?? null,
      }).fullTargets,
    [profile, latestBodyweightKg],
  );

  const windowOptions = React.useMemo(
    () => [
      { label: isZh ? '7天' : '7d', value: '7' as WindowKey },
      { label: isZh ? '14天' : '14d', value: '14' as WindowKey },
      { label: isZh ? '30天' : '30d', value: '30' as WindowKey },
    ],
    [isZh],
  );

  const todayDate = formatLocalDate(new Date());
  const startDate = React.useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(today.getTime());
    start.setDate(start.getDate() - (windowDays - 1));
    return formatLocalDate(start);
  }, [windowDays, todayDate]);

  const windowEntries = React.useMemo(
    () => entries.filter((entry) => entry.date >= startDate && entry.date <= todayDate),
    [entries, startDate, todayDate],
  );

  const summary = React.useMemo(
    () => summarizeNutritionPeriod(windowEntries, fullTargets, windowDays),
    [windowEntries, fullTargets, windowDays],
  );

  const adherence = React.useMemo(
    () => computeNutritionAdherenceDetails(summary, fullTargets.fatFloorGrams),
    [summary, fullTargets.fatFloorGrams],
  );

  const bodyweightDelta = React.useMemo<number | null>(() => {
    const byDate = new Map<string, number>();

    for (const entry of bodyweightEntries) {
      if (entry.date < startDate || entry.date > todayDate) continue;
      if (!Number.isFinite(entry.bodyweight) || entry.bodyweight <= 0) continue;
      byDate.set(entry.date, entry.bodyweight);
    }

    if (byDate.size < 2) return null;

    const dates = Array.from(byDate.keys()).sort();
    const first = byDate.get(dates[0]);
    const last = byDate.get(dates[dates.length - 1]);

    if (first === undefined || last === undefined) return null;

    return Math.round((last - first) * 10) / 10;
  }, [bodyweightEntries, startDate, todayDate]);

  const bodyweightDeltaLabel =
    bodyweightDelta === null ? '—' : formatWeightDelta(bodyweightDelta);

  /* --- training vs rest day split ----------------------------------------- */
  const trainingSplit = React.useMemo(() => {
    if (!trainingDatesSet || trainingDatesSet.size === 0) return null;

    let trainingDays = 0;
    let trainingKcal = 0;
    let trainingCarbs = 0;
    let trainingFat = 0;
    let restDays = 0;
    let restKcal = 0;
    let restCarbs = 0;
    let restFat = 0;

    for (const point of summary.dailySeries) {
      if (trainingDatesSet.has(point.date)) {
        trainingDays += 1;
        trainingKcal += point.calories;
        trainingCarbs += point.carbs;
        trainingFat += point.fat;
      } else {
        restDays += 1;
        restKcal += point.calories;
        restCarbs += point.carbs;
        restFat += point.fat;
      }
    }

    if (trainingDays === 0 || restDays === 0) return null;

    return {
      training: {
        kcal: Math.round(trainingKcal / trainingDays),
        carbs: Math.round(trainingCarbs / trainingDays),
        fat: Math.round(trainingFat / trainingDays),
      },
      rest: {
        kcal: Math.round(restKcal / restDays),
        carbs: Math.round(restCarbs / restDays),
        fat: Math.round(restFat / restDays),
      },
    };
  }, [summary.dailySeries, trainingDatesSet]);

  /* --- adaptive TDEE / EWMA insight --------------------------------------- */
  const tdeeInsight = React.useMemo<TdeeInsight | null>(() => {
    if (!adaptiveTdee) return null;

    const label = isZh ? '自适应 TDEE' : 'Adaptive TDEE';

    if (adaptiveTdee.confidence === 'insufficient') {
      return {
        label,
        headline: isZh ? '样本积累中' : 'Collecting sample',
        detail: isZh
          ? `还差 ${adaptiveTdee.missingWeightDaysForHigh} 天体重 / ${adaptiveTdee.missingNutritionDaysForHigh} 天完整饮食`
          : `${adaptiveTdee.missingWeightDaysForHigh} more weight day(s) / ${adaptiveTdee.missingNutritionDaysForHigh} more complete nutrition day(s)`,
        status: '',
        statusTone: 'neutral',
      };
    }

    const confidenceLabel =
      adaptiveTdee.confidence === 'high'
        ? isZh
          ? '高置信'
          : 'High confidence'
        : isZh
          ? '低置信预览'
          : 'Low-confidence preview';

    const tdeeText =
      adaptiveTdee.estimatedTdee !== null && Number.isFinite(adaptiveTdee.estimatedTdee)
        ? `${adaptiveTdee.estimatedTdee} kcal`
        : '—';

    const rateText =
      adaptiveTdee.weeklyWeightChangePct !== null
        ? formatSignedPct(adaptiveTdee.weeklyWeightChangePct)
        : '—';
    const targetRateText = formatSignedPct(adaptiveTdee.targetWeeklyWeightRatePct);

    const detail = isZh
      ? `EWMA 趋势 ${rateText}/周 vs 目标 ${targetRateText}/周`
      : `EWMA trend ${rateText}/wk vs target ${targetRateText}/wk`;

    let status: string;
    let statusTone: InsightTone;

    if (adaptiveTdee.shouldAdjust && adaptiveTdee.recommendedDeltaKcal !== 0) {
      const step = Math.abs(Math.round(adaptiveTdee.recommendedDeltaKcal));
      const isDown = adaptiveTdee.recommendedDeltaKcal < 0;
      const nextTarget = adaptiveTdee.recommendedCalorieTarget;

      if (isZh) {
        status = `${isDown ? '建议下调' : '建议上调'} ${step} kcal${
          nextTarget !== null ? ` → ${nextTarget} kcal` : ''
        }`;
      } else {
        status = `Suggest ${isDown ? '-' : '+'}${step} kcal${
          nextTarget !== null ? ` → ${nextTarget} kcal` : ''
        }`;
      }
      statusTone = 'warning';
    } else if (adaptiveTdee.confidence === 'low') {
      status = isZh ? '低置信预览 · 暂不调整' : 'Low-confidence preview · no change yet';
      statusTone = 'neutral';
    } else {
      status = isZh ? '进度吻合 · 维持当前目标' : 'On track · keep current target';
      statusTone = 'success';
    }

    return {
      label,
      headline: `${tdeeText} · ${confidenceLabel}`,
      detail,
      status,
      statusTone,
    };
  }, [adaptiveTdee, isZh]);

  const tdeeStatusColor =
    tdeeInsight === null
      ? theme.textSecondary
      : tdeeInsight.statusTone === 'success'
        ? theme.success
        : tdeeInsight.statusTone === 'warning'
          ? theme.warning
          : theme.textSecondary;

  /* --- chart series -------------------------------------------------------- */
  const chartData = React.useMemo(() => {
    const series = summary.dailySeries;

    switch (metric) {
      case 'calories':
        return series.map((point) => ({ label: point.label, value: point.calories }));
      case 'carbs':
        return series.map((point) => ({ label: point.label, value: point.carbs }));
      case 'fat':
        return series.map((point) => ({ label: point.label, value: point.fat }));
      case 'protein':
      default:
        return series.map((point) => ({ label: point.label, value: point.protein }));
    }
  }, [metric, summary.dailySeries]);

  const chartMeta = React.useMemo(() => {
    switch (metric) {
      case 'calories':
        return {
          color: theme.coach,
          unit: ' kcal',
          title: isZh
            ? `每日热量 · 目标 ${fullTargets.calorieTarget} kcal`
            : `Daily Calories · Target ${fullTargets.calorieTarget} kcal`,
        };
      case 'carbs':
        return {
          color: theme.accent,
          unit: 'g',
          title: isZh
            ? `每日碳水 · 目标 ${fullTargets.carbTargetGrams}g`
            : `Daily Carbs · Target ${fullTargets.carbTargetGrams}g`,
        };
      case 'fat':
        return {
          color: theme.success,
          unit: 'g',
          title: isZh
            ? `每日脂肪 · 目标 ${fullTargets.fatTargetGrams}g`
            : `Daily Fat · Target ${fullTargets.fatTargetGrams}g`,
        };
      case 'protein':
      default:
        return {
          color: theme.primary,
          unit: 'g',
          title: isZh
            ? `每日蛋白质 · 目标 ${fullTargets.proteinTarget}g`
            : `Daily Protein · Target ${fullTargets.proteinTarget}g`,
        };
    }
  }, [metric, isZh, theme, fullTargets]);

  const handleMetricPress = React.useCallback((next: NutritionMetric) => {
    triggerHapticSelection();
    setMetric(next);
  }, []);

  const emptyMessage = isZh
    ? `近 ${windowDays} 天暂无饮食宏量记录，可在首页「今日营养」快速记录`
    : `No macros logged in the last ${windowDays} days — quick-log from Today's Nutrition on Home.`;

  /* --- KPI values ---------------------------------------------------------- */
  const avgCaloriesValue = summary.avgCalories != null ? `${summary.avgCalories} kcal` : '—';
  const avgProteinValue = summary.avgProtein != null ? `${summary.avgProtein}g` : '—';
  const avgFatValue = summary.avgFat != null ? `${summary.avgFat}g` : '—';
  const avgCarbsValue = summary.avgCarbs != null ? `${summary.avgCarbs}g` : '—';

  const calorieSub = isZh
    ? `目标 ${fullTargets.calorieTarget} kcal`
    : `Target ${fullTargets.calorieTarget} kcal`;

  const proteinRateText =
    summary.proteinAdherenceRate != null ? `${summary.proteinAdherenceRate}%` : '—';
  const proteinSub = isZh
    ? `达标 ${proteinRateText} · 目标 ${fullTargets.proteinTarget}g`
    : `${proteinRateText} hit · target ${fullTargets.proteinTarget}g`;

  const fatFloor = fullTargets.fatFloorGrams;
  const fatViolationDays = adherence.fatFloorViolationDays;
  const fatBelowFloor = summary.avgFat != null && summary.avgFat < fatFloor;
  const fatNeedsWarning = fatViolationDays > 0 || fatBelowFloor;
  const fatViolationSuffix =
    fatViolationDays > 0 ? ` · ${fatViolationDays}${isZh ? '天' : 'd'}` : '';
  const fatSub = fatNeedsWarning
    ? isZh
      ? `低于底线 ${fatFloor}g${fatViolationSuffix}`
      : `Below ${fatFloor}g floor${fatViolationSuffix}`
    : isZh
      ? `生理底线 ≥ ${fatFloor}g`
      : `Floor ≥ ${fatFloor}g`;

  const carbSub = isZh
    ? `目标 ${fullTargets.carbTargetGrams}g · 体重 ${bodyweightDeltaLabel}`
    : `Target ${fullTargets.carbTargetGrams}g · wt ${bodyweightDeltaLabel}`;

  /* --- coverage metadata --------------------------------------------------- */
  const coverageLabel = t('nutrition.loggingCoverage', {
    defaultValue: isZh ? '记录覆盖率' : 'Logging Coverage',
  });
  const coveragePctText =
    adherence.loggingCoverageRate != null ? `${adherence.loggingCoverageRate}%` : '—';

  const lowCoverageText = isZh
    ? summary.totalDays === 7
      ? `本周仅记录 ${summary.macroLoggedDays}/${summary.totalDays} 天，达标率仅供参考`
      : `近 ${summary.totalDays} 天仅记录 ${summary.macroLoggedDays}/${summary.totalDays} 天，达标率仅供参考`
    : summary.totalDays === 7
      ? `Only ${summary.macroLoggedDays}/${summary.totalDays} days logged this week; adherence is indicative only`
      : `Only ${summary.macroLoggedDays}/${summary.totalDays} days logged in the last ${summary.totalDays} days; adherence is indicative only`;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.surface,
          borderColor: theme.glassBorder,
          shadowColor: theme.shadowMedium,
        },
        cardStyle,
      ]}
    >
      <View style={styles.sliderWrap}>
        <SegmentedSlider
          options={windowOptions}
          value={windowKey}
          onChange={setWindowKey}
        />
      </View>

      <View style={styles.kpiRow}>
        <KpiCell
          label={isZh ? '日均热量' : 'Avg Calories'}
          value={avgCaloriesValue}
          sub={calorieSub}
        />
        <KpiCell
          label={isZh ? '日均蛋白' : 'Avg Protein'}
          value={avgProteinValue}
          sub={proteinSub}
        />
      </View>

      <View style={styles.kpiRow}>
        <KpiCell
          label={isZh ? '日均脂肪' : 'Avg Fat'}
          value={avgFatValue}
          sub={fatSub}
          subTone={fatNeedsWarning ? 'warning' : 'tertiary'}
        />
        <KpiCell
          label={isZh ? '日均碳水' : 'Avg Carbs'}
          value={avgCarbsValue}
          sub={carbSub}
        />
      </View>

      <View style={[styles.metaRow, { borderTopColor: theme.divider }]}>
        <Text style={[styles.metaLabel, { color: theme.textSecondary }]}>
          {coverageLabel}
        </Text>
        <Text style={[styles.metaValue, { color: theme.textPrimary }]}>
          {`${summary.macroLoggedDays}/${summary.totalDays}${isZh ? ' 天' : 'd'} · ${coveragePctText}`}
        </Text>
      </View>

      {adherence.isLowCoverageWarning ? (
        <View style={styles.warnRow}>
          <View style={[styles.warnDot, { backgroundColor: theme.warning }]}>
            <Text style={[styles.warnDotText, { color: theme.primaryText }]}>!</Text>
          </View>
          <Text style={[styles.warnText, { color: theme.warning }]}>
            {lowCoverageText}
          </Text>
        </View>
      ) : null}

      {tdeeInsight ? (
        <View
          testID="nutrition-adaptive-tdee"
          style={[styles.insightBar, { borderTopColor: theme.divider }]}
        >
          <View style={styles.insightHeadRow}>
            <Text style={[styles.insightLabel, { color: theme.textSecondary }]}>
              {tdeeInsight.label}
            </Text>
            <Text
              style={[styles.insightValue, { color: theme.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {tdeeInsight.headline}
            </Text>
          </View>
          <Text
            style={[styles.insightDetail, { color: theme.textTertiary }]}
            numberOfLines={2}
          >
            {tdeeInsight.detail}
          </Text>
          {tdeeInsight.status.length > 0 ? (
            <Text
              style={[styles.insightStatus, { color: tdeeStatusColor }]}
              numberOfLines={1}
            >
              {tdeeInsight.status}
            </Text>
          ) : null}
        </View>
      ) : null}

      {trainingSplit ? (
        <View
          testID="nutrition-training-split"
          style={[styles.splitBar, { borderTopColor: theme.divider }]}
        >
          <View style={styles.splitCell}>
            <Text style={[styles.splitLabel, { color: theme.textSecondary }]}>
              {isZh ? '训练日均' : 'Training avg'}
            </Text>
            <Text
              style={[styles.splitValue, { color: theme.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
            >
              {`${trainingSplit.training.kcal} kcal · C ${trainingSplit.training.carbs} / F ${trainingSplit.training.fat}g`}
            </Text>
          </View>
          <View style={[styles.splitDivider, { backgroundColor: theme.divider }]} />
          <View style={styles.splitCell}>
            <Text style={[styles.splitLabel, { color: theme.textSecondary }]}>
              {isZh ? '休息日均' : 'Rest avg'}
            </Text>
            <Text
              style={[styles.splitValue, { color: theme.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
            >
              {`${trainingSplit.rest.kcal} kcal · C ${trainingSplit.rest.carbs} / F ${trainingSplit.rest.fat}g`}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.toggleRow}>
        <View
          style={[
            styles.toggleTrack,
            { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
          ]}
        >
          {METRIC_OPTIONS.map((option) => {
            const selected = metric === option.key;
            const label = isZh ? option.zh : option.en;

            return (
              <Pressable
                key={option.key}
                onPress={() => handleMetricPress(option.key)}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected }}
                testID={`nutrition-metric-${option.key}`}
                style={({ pressed }) => [
                  styles.togglePill,
                  selected
                    ? {
                        backgroundColor: theme.primary,
                        borderColor: theme.primary,
                      }
                    : null,
                  pressed ? styles.togglePillPressed : null,
                ]}
              >
                <Text
                  style={[
                    styles.togglePillText,
                    { color: selected ? theme.primaryText : theme.textSecondary },
                  ]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <LineChart
        data={chartData}
        title={chartMeta.title}
        color={chartMeta.color}
        unit={chartMeta.unit}
        height={168}
        emptyMessage={emptyMessage}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing.lg,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 1,
    shadowRadius: 20,
    elevation: 2,
  },
  sliderWrap: { marginBottom: spacing.md },
  kpiRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginBottom: spacing.sm,
  },
  kpiCell: {
    flex: 1,
    minWidth: 0,
  },
  kpiLabel: {
    ...typography.caption,
    fontWeight: '600',
  },
  kpiValue: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  kpiSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 1,
  },
  kpiSub: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  warnDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  warnDotText: {
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '700',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.sm,
  },
  metaLabel: {
    ...typography.caption,
    fontWeight: '600',
  },
  metaValue: {
    ...typography.caption,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  warnRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    marginTop: spacing.xs + 2,
  },
  warnText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  insightBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
  },
  insightHeadRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xs + 2,
  },
  insightLabel: {
    ...typography.caption,
    fontWeight: '700',
  },
  insightValue: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  insightDetail: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  insightStatus: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  splitBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
  },
  splitCell: {
    flex: 1,
    minWidth: 0,
  },
  splitLabel: {
    ...typography.caption,
    fontWeight: '700',
  },
  splitValue: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  splitDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
  },
  toggleRow: {
    marginTop: spacing.md,
    marginBottom: spacing.md,
  },
  toggleTrack: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderRadius: radius.md,
    borderWidth: 1,
    padding: 3,
    gap: 3,
    minHeight: 44,
  },
  togglePill: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  togglePillPressed: { opacity: 0.72 },
  togglePillText: {
    ...typography.footnote,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
