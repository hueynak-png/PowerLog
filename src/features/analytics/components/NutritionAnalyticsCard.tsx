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
import { formatLocalDate } from '@/src/lib/date';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  computeNutritionAdherenceDetails,
  resolveFullMacroTargets,
  summarizeNutritionPeriod,
} from '@/src/lib/nutrition';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

type WindowKey = '7' | '14' | '30';
type NutritionMetric = 'protein' | 'calories';

export interface NutritionAnalyticsCardProps {
  entries: NutritionEntry[];
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  profile: Profile | null;
  latestBodyweightKg?: number | null;
  isZh: boolean;
  cardStyle?: StyleProp<ViewStyle>;
}

const METRIC_OPTIONS: ReadonlyArray<{
  key: NutritionMetric;
  zh: string;
  en: string;
}> = [
  { key: 'protein', zh: '蛋白质', en: 'Protein' },
  { key: 'calories', zh: '热量', en: 'Calories' },
];

const formatWeightDelta = (delta: number): string => {
  if (!Number.isFinite(delta)) return '—';
  const rounded = Math.round(delta * 10) / 10;
  if (Math.abs(rounded) < 0.05) return '0.0 kg';
  const sign = rounded > 0 ? '+' : '-';
  return `${sign}${Math.abs(rounded).toFixed(1)} kg`;
};

interface MetricTileProps {
  label: string;
  value: string;
  sub: string;
}

function MetricTile({ label, value, sub }: MetricTileProps) {
  const theme = useThemeColors();

  return (
    <View
      style={[
        styles.tile,
        { backgroundColor: theme.surfaceSecondary, borderColor: theme.borderLight },
      ]}
    >
      <Text style={[styles.tileLabel, { color: theme.textSecondary }]} numberOfLines={1}>
        {label}
      </Text>
      <Text
        style={[styles.tileValue, { color: theme.textPrimary }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.65}
      >
        {value}
      </Text>
      <Text style={[styles.tileSub, { color: theme.textTertiary }]} numberOfLines={1}>
        {sub}
      </Text>
    </View>
  );
}

export function NutritionAnalyticsCard({
  entries,
  bodyweightEntries,
  profile,
  latestBodyweightKg,
  isZh,
  cardStyle,
}: NutritionAnalyticsCardProps) {
  const theme = useThemeColors();
  const { t } = useTranslation();
  const [windowKey, setWindowKey] = React.useState<WindowKey>('14');
  const windowDays = Number(windowKey);
  const [metric, setMetric] = React.useState<NutritionMetric>('protein');

  const fullTargets = React.useMemo(
    () => resolveFullMacroTargets(profile, latestBodyweightKg ?? null),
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

  const chartData = React.useMemo(
    () =>
      metric === 'protein'
        ? summary.dailySeries.map((point) => ({ label: point.label, value: point.protein }))
        : summary.dailySeries.map((point) => ({ label: point.label, value: point.calories })),
    [metric, summary.dailySeries],
  );

  const handleMetricPress = React.useCallback((next: NutritionMetric) => {
    triggerHapticSelection();
    setMetric(next);
  }, []);

  const chartTitle =
    metric === 'protein'
      ? isZh
        ? `每日蛋白质 · 目标 ${fullTargets.proteinTarget}g`
        : `Daily Protein · Target ${fullTargets.proteinTarget}g`
      : isZh
        ? `每日热量 · 目标 ${fullTargets.calorieTarget} kcal`
        : `Daily Calories · Target ${fullTargets.calorieTarget} kcal`;

  const emptyMessage = isZh
    ? `近 ${windowDays} 天暂无饮食宏量记录，可在首页「今日营养」快速记录`
    : `No macros logged in the last ${windowDays} days — quick-log from Today's Nutrition on Home.`;

  const avgProteinValue = summary.avgProtein != null ? `${summary.avgProtein}g` : '—';
  const avgCaloriesValue = summary.avgCalories != null ? `${summary.avgCalories} kcal` : '—';
  const adherenceValue =
    summary.proteinAdherenceRate != null ? `${summary.proteinAdherenceRate}%` : '—';
  const coverageLabel = t('nutrition.loggingCoverage', {
    defaultValue: isZh ? '记录覆盖率' : 'Logging Coverage',
  });
  const coveragePctText =
    adherence.loggingCoverageRate != null ? `${adherence.loggingCoverageRate}%` : '—';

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

      <View style={styles.gridRow}>
        <MetricTile
          label={isZh ? '日均蛋白' : 'Avg Protein'}
          value={avgProteinValue}
          sub={isZh ? `目标 ${fullTargets.proteinTarget}g` : `Target ${fullTargets.proteinTarget}g`}
        />
        <MetricTile
          label={isZh ? '蛋白达标率' : 'Protein Adherence'}
          value={adherenceValue}
          sub={
            isZh
              ? `${summary.proteinGoalDays}/${summary.macroLoggedDays} 天 · 覆盖 ${summary.macroLoggedDays}/${summary.totalDays} (${coveragePctText})`
              : `${summary.proteinGoalDays}/${summary.macroLoggedDays} hit · ${summary.macroLoggedDays}/${summary.totalDays}d (${coveragePctText})`
          }
        />
      </View>

      <View style={styles.gridRow}>
        <MetricTile
          label={isZh ? '日均热量' : 'Avg Calories'}
          value={avgCaloriesValue}
          sub={
            isZh
              ? `目标 ${fullTargets.calorieTarget} kcal`
              : `Target ${fullTargets.calorieTarget} kcal`
          }
        />
        <MetricTile
          label={isZh ? '同期体重变化' : 'Weight Change'}
          value={bodyweightDeltaLabel}
          sub={isZh ? `${windowDays}天趋势` : `${windowDays}-day trend`}
        />
      </View>

      <View style={styles.coverageMetaWrap}>
        <View
          style={[
            styles.coverageRow,
            { backgroundColor: theme.surfaceSecondary, borderColor: theme.borderLight },
          ]}
        >
          <Text style={[styles.coverageLabel, { color: theme.textSecondary }]}>
            {coverageLabel}
          </Text>
          <Text style={[styles.coverageValue, { color: theme.textPrimary }]}>
            {`${summary.macroLoggedDays}/${summary.totalDays}${isZh ? ' 天' : 'd'} · ${coveragePctText}`}
          </Text>
        </View>

        {adherence.isLowCoverageWarning ? (
          <View
            style={[
              styles.warningLine,
              { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder },
            ]}
          >
            <Text style={[styles.warningText, { color: theme.warning }]}>
              {isZh
                ? summary.totalDays === 7
                  ? `本周仅记录 ${summary.macroLoggedDays}/${summary.totalDays} 天，达标率仅供参考`
                  : `近 ${summary.totalDays} 天仅记录 ${summary.macroLoggedDays}/${summary.totalDays} 天，达标率仅供参考`
                : summary.totalDays === 7
                  ? `Only ${summary.macroLoggedDays}/${summary.totalDays} days logged this week; adherence is indicative only`
                  : `Only ${summary.macroLoggedDays}/${summary.totalDays} days logged in the last ${summary.totalDays} days; adherence is indicative only`}
            </Text>
          </View>
        ) : null}

        {adherence.fatFloorViolationDays > 0 ? (
          <View
            style={[
              styles.warningLine,
              { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder },
            ]}
          >
            <Text style={[styles.warningText, { color: theme.warning }]}>
              {t('nutrition.fatFloorWarning', {
                days: adherence.fatFloorViolationDays,
                floor: fullTargets.fatFloorGrams,
                defaultValue: isZh
                  ? `有 ${adherence.fatFloorViolationDays} 天脂肪低于生理底线（${fullTargets.fatFloorGrams}g）`
                  : `Fat fell below physiological floor (${fullTargets.fatFloorGrams}g) on ${adherence.fatFloorViolationDays} day(s)`,
              })}
            </Text>
          </View>
        ) : null}
      </View>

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
                        backgroundColor: theme.surface,
                        borderColor: theme.borderStrong,
                        shadowColor: theme.shadowMedium,
                        shadowOffset: { width: 0, height: 2 },
                        shadowOpacity: 1,
                        shadowRadius: 6,
                        elevation: 1,
                      }
                    : null,
                  pressed ? styles.togglePillPressed : null,
                ]}
              >
                <Text
                  style={[
                    styles.togglePillText,
                    { color: selected ? theme.textPrimary : theme.textSecondary },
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
        title={chartTitle}
        color={metric === 'protein' ? theme.primary : theme.coach}
        unit={metric === 'protein' ? 'g' : ' kcal'}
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
  gridRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  tile: {
    flex: 1,
    minWidth: 0,
    borderRadius: radius.lg,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
  tileLabel: {
    ...typography.caption,
    fontWeight: '600',
  },
  tileValue: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  tileSub: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  coverageMetaWrap: {
    gap: spacing.xs + 2,
    marginBottom: spacing.sm,
  },
  coverageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
  },
  coverageLabel: {
    ...typography.caption,
    fontWeight: '600',
  },
  coverageValue: {
    ...typography.caption,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  warningLine: {
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
  },
  warningText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.xs,
    marginBottom: spacing.md,
  },
  toggleTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    padding: 3,
    gap: 3,
  },
  togglePill: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  togglePillPressed: { opacity: 0.72 },
  togglePillText: {
    ...typography.footnote,
    fontWeight: '700',
  },
});
