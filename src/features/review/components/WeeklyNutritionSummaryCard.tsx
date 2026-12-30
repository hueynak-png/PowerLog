import React, { useMemo } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Card } from '@/src/components/ui/Card';
import type { NutritionEntry, Profile } from '@/src/domain/types';
import type { AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import {
  computeNutritionAdherenceDetails,
  getStatusTagLabel,
  resolveFullMacroTargets,
  summarizeNutritionPeriod,
} from '@/src/lib/nutrition';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface WeeklyNutritionSummaryCardProps {
  entries: NutritionEntry[];
  profile: Profile | null;
  latestBodyweightKg?: number | null;
  totalDays?: number;
  isZh: boolean;
  adaptiveTdee?: AdaptiveTdeeResult | null;
  trainingDatesSet?: ReadonlySet<string>;
}

const DEFAULT_TOTAL_DAYS = 7;
const MAX_VISIBLE_STATUS_TAGS = 4;
const NARROW_WIDTH_BREAKPOINT = 400;

export function WeeklyNutritionSummaryCard({
  entries,
  profile,
  latestBodyweightKg,
  totalDays = DEFAULT_TOTAL_DAYS,
  isZh,
  adaptiveTdee,
  trainingDatesSet,
}: WeeklyNutritionSummaryCardProps) {
  const theme = useThemeColors();
  const { t } = useTranslation();
  const { width: windowWidth } = useWindowDimensions();
  const isNarrow = windowWidth < NARROW_WIDTH_BREAKPOINT;

  const fullTargets = useMemo(
    () => resolveFullMacroTargets(profile, latestBodyweightKg),
    [profile, latestBodyweightKg],
  );

  const summary = useMemo(
    () => summarizeNutritionPeriod(entries, fullTargets, totalDays),
    [entries, fullTargets, totalDays],
  );

  const adherence = useMemo(
    () => computeNutritionAdherenceDetails(summary, fullTargets.fatFloorGrams),
    [summary, fullTargets.fatFloorGrams],
  );

  const trainingRestCompare = useMemo(() => {
    if (!trainingDatesSet) return null;

    let trainingSum = 0;
    let trainingCount = 0;
    let restSum = 0;
    let restCount = 0;

    for (const point of summary.dailySeries ?? []) {
      if (point.calories <= 0) continue;
      if (trainingDatesSet.has(point.date)) {
        trainingSum += point.calories;
        trainingCount += 1;
      } else {
        restSum += point.calories;
        restCount += 1;
      }
    }

    if (trainingCount === 0 || restCount === 0) return null;

    return {
      trainingAvg: Math.round(trainingSum / trainingCount),
      restAvg: Math.round(restSum / restCount),
    };
  }, [trainingDatesSet, summary.dailySeries]);

  const tdeeInsight = useMemo(() => {
    if (!adaptiveTdee) return null;

    const label = isZh ? 'EWMA 体重速率 & TDEE' : 'EWMA Rate & TDEE';
    const estimate = adaptiveTdee.estimatedTdee;

    if (adaptiveTdee.confidence !== 'insufficient' && estimate !== null) {
      const parts: string[] = [];
      const weeklyKg = adaptiveTdee.weeklyWeightChangeKg;

      if (weeklyKg !== null) {
        parts.push(`${weeklyKg > 0 ? '+' : ''}${weeklyKg} kg/wk`);
      }

      parts.push(`TDEE ${estimate} kcal`);

      if (adaptiveTdee.confidence === 'low') {
        parts.push(isZh ? '低置信' : 'low conf.');
      }

      return { label, value: parts.join(' · ') };
    }

    const missingWeight = adaptiveTdee.missingWeightDaysForHigh;
    const missingNutrition = adaptiveTdee.missingNutritionDaysForHigh;
    const missingParts: string[] = [];

    if (missingWeight > 0) {
      missingParts.push(isZh ? `体重差 ${missingWeight} 天` : `${missingWeight} more weight d`);
    }
    if (missingNutrition > 0) {
      missingParts.push(isZh ? `饮食差 ${missingNutrition} 天` : `${missingNutrition} more log d`);
    }

    const value =
      missingParts.length > 0
        ? isZh
          ? `样本不足 · ${missingParts.join(' / ')}`
          : `Not enough data · ${missingParts.join(' / ')}`
        : isZh
          ? '样本不足 · 继续记录体重与饮食'
          : 'Not enough data · keep logging';

    return { label, value };
  }, [adaptiveTdee, isZh]);

  const hasLogs = summary.loggedDays > 0;

  const title = isZh ? '本周营养与蛋白达成' : 'Weekly Nutrition & Protein';
  const badgeText = hasLogs
    ? `${summary.loggedDays}/${summary.totalDays} ${isZh ? '天' : 'd'}`
    : isZh
      ? '未记录'
      : 'No logs';

  const proteinGoalMet =
    summary.avgProtein !== null &&
    fullTargets.proteinTarget > 0 &&
    summary.avgProtein >= fullTargets.proteinTarget;

  const proteinRate = summary.proteinAdherenceRate;
  const proteinSub =
    proteinRate !== null
      ? isNarrow
        ? isZh
          ? `目标 ${fullTargets.proteinTarget}g · 达标 ${proteinRate}%`
          : `Target ${fullTargets.proteinTarget}g · ${proteinRate}% hit`
        : isZh
          ? `≥${fullTargets.proteinTarget}g · ${proteinRate}%`
          : `≥${fullTargets.proteinTarget}g · ${proteinRate}%`
      : isZh
        ? `目标 ${fullTargets.proteinTarget}g`
        : `Target ${fullTargets.proteinTarget}g`;

  const caloriesSub = isNarrow
    ? isZh
      ? `周均目标 ${fullTargets.calorieTarget} kcal`
      : `Weekly avg ${fullTargets.calorieTarget} kcal`
    : isZh
      ? `周均 ${fullTargets.calorieTarget}`
      : `Wk avg ${fullTargets.calorieTarget}`;

  const fatFloorViolationDays = adherence.fatFloorViolationDays;
  const hasFatViolation = fatFloorViolationDays > 0;
  const fatFloorSub = hasFatViolation
    ? isZh
      ? `⚠ 底线 ≥ ${fullTargets.fatFloorGrams}g`
      : `⚠ Floor ≥ ${fullTargets.fatFloorGrams}g`
    : isZh
      ? `底线 ≥ ${fullTargets.fatFloorGrams}g`
      : `Floor ≥ ${fullTargets.fatFloorGrams}g`;

  const coverageLabel = t('nutrition.loggingCoverage', {
    defaultValue: isZh ? '记录覆盖率' : 'Logging Coverage',
  });
  const coveragePctText =
    adherence.loggingCoverageRate !== null ? `${adherence.loggingCoverageRate}%` : '—';

  const visibleStatusTags = summary.topStatusTags.slice(0, MAX_VISIBLE_STATUS_TAGS);

  return (
    <Card variant="glass" padding={spacing.lg}>
      <View style={styles.content}>
        <View style={styles.header}>
          <Text
            style={[styles.title, { color: theme.textPrimary }]}
            numberOfLines={1}
          >
            {title}
          </Text>
          <View
            style={[
              styles.badge,
              hasLogs
                ? { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder }
                : { backgroundColor: theme.surfaceMuted, borderColor: theme.border },
            ]}
          >
            <Text
              style={[
                styles.badgeText,
                { color: hasLogs ? theme.primary : theme.textSecondary },
              ]}
              numberOfLines={1}
            >
              {badgeText}
            </Text>
          </View>
        </View>

        {!hasLogs ? (
          <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
            {isZh
              ? '本周暂未记录饮食。在首页「今日营养」打卡后，AI 周报将结合蛋白达标率与热量给出更精准的恢复建议。'
              : 'No nutrition logged this week. Log your meals in “Today’s Nutrition” on the Home tab, and the AI weekly review will combine protein adherence and calories for sharper recovery guidance.'}
          </Text>
        ) : (
          <>
            <View style={styles.kpiGrid}>
              <StatCell
                theme={theme}
                isNarrow={isNarrow}
                label={isZh ? '日均热量' : 'Avg Kcal'}
                value={summary.avgCalories !== null ? `${summary.avgCalories}` : '—'}
                unit={summary.avgCalories !== null ? 'kcal' : undefined}
                valueColor={theme.textPrimary}
                sub={caloriesSub}
              />
              <StatCell
                theme={theme}
                isNarrow={isNarrow}
                label={isZh ? '日均蛋白' : 'Avg Protein'}
                value={summary.avgProtein !== null ? `${summary.avgProtein}` : '—'}
                unit={summary.avgProtein !== null ? 'g' : undefined}
                valueColor={proteinGoalMet ? theme.success : theme.primary}
                sub={proteinSub}
                subColor={proteinGoalMet ? theme.success : undefined}
              />
              <StatCell
                theme={theme}
                isNarrow={isNarrow}
                label={isZh ? '日均碳水' : 'Avg Carbs'}
                value={summary.avgCarbs !== null ? `${summary.avgCarbs}` : '—'}
                unit={summary.avgCarbs !== null ? 'g' : undefined}
                valueColor={theme.textPrimary}
                sub={
                  isZh
                    ? `推荐 ${fullTargets.carbTargetGrams}g`
                    : `Rec ${fullTargets.carbTargetGrams}g`
                }
              />
              <StatCell
                theme={theme}
                isNarrow={isNarrow}
                label={isZh ? '日均脂肪' : 'Avg Fat'}
                value={summary.avgFat !== null ? `${summary.avgFat}` : '—'}
                unit={summary.avgFat !== null ? 'g' : undefined}
                valueColor={hasFatViolation ? theme.warning : theme.textPrimary}
                sub={fatFloorSub}
                subColor={hasFatViolation ? theme.warning : undefined}
                tone={hasFatViolation ? 'warning' : 'default'}
              />
            </View>

            {trainingRestCompare ? (
              <InsightRow
                theme={theme}
                label={isZh ? '训练日均 vs 休息日均' : 'Training vs Rest Avg'}
                value={`${trainingRestCompare.trainingAvg} vs ${trainingRestCompare.restAvg} kcal`}
              />
            ) : null}

            {tdeeInsight ? (
              <InsightRow
                theme={theme}
                label={tdeeInsight.label}
                value={tdeeInsight.value}
              />
            ) : null}

            <View style={styles.metaStack}>
              <View
                style={[
                  styles.coverageRow,
                  { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
                ]}
              >
                <Text style={[styles.coverageText, { color: theme.textSecondary }]}>
                  {coverageLabel}
                </Text>
                <Text style={[styles.coverageValue, { color: theme.textPrimary }]}>
                  {`${summary.macroLoggedDays}/${summary.totalDays} ${isZh ? '天' : 'd'} · ${coveragePctText}`}
                </Text>
              </View>

              {adherence.isLowCoverageWarning ? (
                <View
                  style={[
                    styles.warningChip,
                    { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder },
                  ]}
                >
                  <Text style={[styles.warningChipText, { color: theme.warning }]}>
                    {t('nutrition.lowCoverageHint', {
                      logged: summary.macroLoggedDays,
                      total: summary.totalDays,
                      defaultValue: isZh
                        ? `本周仅记录 ${summary.macroLoggedDays}/${summary.totalDays} 天，达标率仅供参考`
                        : `Only ${summary.macroLoggedDays}/${summary.totalDays} days logged — adherence may not reflect full week`,
                    })}
                  </Text>
                </View>
              ) : null}

              {fatFloorViolationDays > 0 ? (
                <View
                  style={[
                    styles.warningChip,
                    { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder },
                  ]}
                >
                  <Text style={[styles.warningChipText, { color: theme.warning }]}>
                    {t('nutrition.fatFloorWarning', {
                      days: fatFloorViolationDays,
                      floor: fullTargets.fatFloorGrams,
                      defaultValue: isZh
                        ? `有 ${fatFloorViolationDays} 天脂肪低于生理底线（${fullTargets.fatFloorGrams}g）`
                        : `Fat fell below physiological floor (${fullTargets.fatFloorGrams}g) on ${fatFloorViolationDays} day(s)`,
                    })}
                  </Text>
                </View>
              ) : null}
            </View>

            {visibleStatusTags.length > 0 ? (
              <View style={styles.tagsRow}>
                {visibleStatusTags.map((item) => (
                  <View
                    key={item.tag}
                    style={[
                      styles.tagChip,
                      {
                        backgroundColor: theme.surfaceMuted,
                        borderColor: theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.tagLabel, { color: theme.textSecondary }]}
                      numberOfLines={1}
                    >
                      {getStatusTagLabel(item.tag, isZh)}
                    </Text>
                    <Text style={[styles.tagCount, { color: theme.textTertiary }]}>
                      {`×${item.count}`}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </>
        )}
      </View>
    </Card>
  );
}

interface StatCellProps {
  theme: ColorPalette;
  isNarrow: boolean;
  label: string;
  value: string;
  valueColor: string;
  unit?: string;
  sub: string;
  subColor?: string;
  tone?: 'default' | 'warning';
}

function StatCell({
  theme,
  isNarrow,
  label,
  value,
  valueColor,
  unit,
  sub,
  subColor,
  tone = 'default',
}: StatCellProps) {
  const isWarningTone = tone === 'warning';

  return (
    <View
      style={[
        styles.statCell,
        isNarrow ? styles.statCellNarrow : styles.statCellWide,
        {
          backgroundColor: isWarningTone ? theme.warningSoft : theme.surfaceMuted,
          borderColor: isWarningTone ? theme.warningBorder : theme.borderLight,
        },
      ]}
    >
      <Text
        style={[styles.statLabel, { color: theme.textTertiary }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.75}
      >
        {label}
      </Text>
      <View style={styles.statValueRow}>
        <Text
          style={[styles.statValue, { color: valueColor }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.7}
        >
          {value}
        </Text>
        {unit ? (
          <Text
            style={[styles.statUnit, { color: theme.textSecondary }]}
            numberOfLines={1}
          >
            {unit}
          </Text>
        ) : null}
      </View>
      <Text
        style={[styles.statSub, { color: subColor ?? theme.textSecondary }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
      >
        {sub}
      </Text>
    </View>
  );
}

interface InsightRowProps {
  theme: ColorPalette;
  label: string;
  value: string;
}

function InsightRow({ theme, label, value }: InsightRowProps) {
  return (
    <View
      style={[
        styles.insightRow,
        { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
      ]}
    >
      <Text
        style={[styles.insightLabel, { color: theme.textSecondary }]}
        numberOfLines={1}
      >
        {label}
      </Text>
      <Text
        style={[styles.insightValue, { color: theme.textPrimary }]}
        numberOfLines={2}
      >
        {value}
      </Text>
    </View>
  );
}

export default WeeklyNutritionSummaryCard;

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  title: {
    ...typography.headline,
    flex: 1,
    flexShrink: 1,
  },
  badge: {
    flexShrink: 0,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radius.xs,
    borderWidth: StyleSheet.hairlineWidth,
  },
  badgeText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  emptyText: {
    ...typography.footnote,
    lineHeight: 20,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'stretch',
    gap: spacing.sm,
  },
  statCell: {
    minWidth: 0,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    gap: 2,
  },
  statCellWide: {
    flexGrow: 1,
    flexBasis: 0,
    flexShrink: 1,
  },
  statCellNarrow: {
    flexGrow: 1,
    flexBasis: '46%',
    flexShrink: 1,
  },
  statLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  statValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 3,
    minWidth: 0,
  },
  statValue: {
    fontSize: 19,
    lineHeight: 24,
    fontWeight: '700',
    letterSpacing: -0.3,
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  statUnit: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
    flexShrink: 0,
  },
  statSub: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  insightRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  insightLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
    flexShrink: 0,
  },
  insightValue: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    textAlign: 'right',
  },
  tagsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs,
  },
  tagChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radius.xs,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '100%',
  },
  tagLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
    flexShrink: 1,
  },
  tagCount: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  metaStack: {
    gap: spacing.xs + 2,
  },
  coverageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  coverageText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  coverageValue: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  warningChip: {
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  warningChipText: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '600',
  },
});
