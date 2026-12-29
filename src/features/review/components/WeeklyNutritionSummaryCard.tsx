import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Card } from '@/src/components/ui/Card';
import type { NutritionEntry, Profile } from '@/src/domain/types';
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
}

const DEFAULT_TOTAL_DAYS = 7;
const MAX_VISIBLE_STATUS_TAGS = 4;

export function WeeklyNutritionSummaryCard({
  entries,
  profile,
  latestBodyweightKg,
  totalDays = DEFAULT_TOTAL_DAYS,
  isZh,
}: WeeklyNutritionSummaryCardProps) {
  const theme = useThemeColors();
  const { t } = useTranslation();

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

  const hasLogs = summary.loggedDays > 0;

  const title = isZh ? '本周营养与蛋白达成' : 'Weekly Nutrition & Protein';
  const badgeText = hasLogs
    ? `${summary.loggedDays}/${summary.totalDays} ${isZh ? '天' : 'd'}`
    : isZh
      ? '未记录'
      : 'No logs';

  const targetPrefix = isZh ? '目标' : 'Target';

  const proteinMain =
    summary.avgProtein !== null ? `${summary.avgProtein}g` : '—';
  const proteinGoalMet =
    summary.avgProtein !== null &&
    fullTargets.proteinTarget > 0 &&
    summary.avgProtein >= fullTargets.proteinTarget;

  const adherenceMain =
    summary.proteinAdherenceRate !== null
      ? `${summary.proteinAdherenceRate}%`
      : '—';

  const caloriesMain =
    summary.avgCalories !== null ? `${summary.avgCalories}` : '—';
  const caloriesUnit = summary.avgCalories !== null ? 'kcal' : '';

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
              ? '本周暂未记录饮食。在首页「今日营养」打卡后，AI 周复盘将结合蛋白达标率与热量给出更精准的恢复建议。'
              : 'No nutrition logged this week. Log your meals in “Today’s Nutrition” on the Home tab, and the AI weekly review will combine protein adherence and calories for sharper recovery guidance.'}
          </Text>
        ) : (
          <>
            <View style={styles.statsRow}>
              <StatCell
                theme={theme}
                label={isZh ? '日均蛋白' : 'Avg Protein'}
                value={proteinMain}
                valueColor={proteinGoalMet ? theme.success : theme.primary}
                sub={`${targetPrefix} ${fullTargets.proteinTarget}g`}
              />
              <StatCell
                theme={theme}
                label={isZh ? '蛋白达标率' : 'Protein Adherence'}
                value={adherenceMain}
                valueColor={theme.textPrimary}
                sub={
                  isZh
                    ? `${summary.proteinGoalDays}/${summary.macroLoggedDays} 天达标`
                    : `${summary.proteinGoalDays}/${summary.macroLoggedDays} days hit`
                }
              />
              <StatCell
                theme={theme}
                label={isZh ? '日均热量' : 'Avg Calories'}
                value={caloriesMain}
                valueColor={theme.textPrimary}
                unit={caloriesUnit}
                sub={
                  summary.avgCarbs !== null && summary.avgFat !== null
                    ? `C${summary.avgCarbs} · F${summary.avgFat}g`
                    : isZh
                      ? '仅标签记录'
                      : 'Tags only'
                }
              />
            </View>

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

              {adherence.fatFloorViolationDays > 0 ? (
                <View
                  style={[
                    styles.warningChip,
                    { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder },
                  ]}
                >
                  <Text style={[styles.warningChipText, { color: theme.warning }]}>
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
  label: string;
  value: string;
  valueColor: string;
  unit?: string;
  sub: string;
}

function StatCell({ theme, label, value, valueColor, unit, sub }: StatCellProps) {
  return (
    <View
      style={[
        styles.statCell,
        { backgroundColor: theme.surfaceMuted, borderColor: theme.borderLight },
      ]}
    >
      <Text
        style={[styles.statLabel, { color: theme.textTertiary }]}
        numberOfLines={1}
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
          <Text style={[styles.statUnit, { color: theme.textSecondary }]} numberOfLines={1}>
            {unit}
          </Text>
        ) : null}
      </View>
      <Text
        style={[styles.statSub, { color: theme.textSecondary }]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.7}
      >
        {sub}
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
    borderRadius: radius.full,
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
  statsRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: spacing.sm,
  },
  statCell: {
    flex: 1,
    minWidth: 0,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
    gap: 2,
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
    fontWeight: '800',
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
    borderRadius: radius.full,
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
