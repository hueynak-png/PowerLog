import { useMemo } from 'react';
import {
  Platform,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { LineChart } from '@/src/components/charts/LineChart';
import { SectionHeader } from '@/src/components/ui';
import type { NutritionEntry, Profile } from '@/src/domain/types';
import { NutritionAnalyticsCard } from '@/src/features/analytics/components/NutritionAnalyticsCard';
import type { AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import { computeBodyweightTrend } from '@/src/lib/nutrition';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

export interface BodyNutritionTabProps {
  bodyweight: Array<{ date: string; bodyweight: number }>;
  recentNutrition: NutritionEntry[];
  profile: Profile | null;
  latestBodyweightKg: number | null;
  adaptiveTdee: AdaptiveTdeeResult | null;
  recentTrainingDates: ReadonlySet<string>;
  activeRangeLabel: string;
  isWideLayout: boolean;
  isChinese: boolean;
}

export function BodyNutritionTab({
  bodyweight,
  recentNutrition,
  profile,
  latestBodyweightKg,
  adaptiveTdee,
  recentTrainingDates,
  activeRangeLabel,
  isWideLayout,
  isChinese,
}: BodyNutritionTabProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const isWeb = Platform.OS === 'web';
  const styles = useMemo(() => createStyles(theme, isDark), [theme, isDark]);

  const bwTrend = useMemo(() => computeBodyweightTrend(bodyweight), [bodyweight]);

  const webCardShadow: ViewStyle | undefined = useMemo(
    () =>
      isWeb
        ? ({
            boxShadow: isDark
              ? 'inset 0 1px 0 rgba(255, 255, 255, 0.06)'
              : '0 4px 16px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.025)',
          } as unknown as ViewStyle)
        : undefined,
    [isDark, isWeb],
  );

  const bodyweightSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined} testID="analytics-bodyweight">
      <SectionHeader
        title={t('analytics.bodyweight')}
        subtitle={t('analytics.bodyweightContext')}
      />
      <View style={[styles.card, webCardShadow]}>
        {bwTrend.recent7dAvg != null ? (
          <View
            style={[
              styles.bwTrendPill,
              {
                backgroundColor:
                  bwTrend.trend === 'losing'
                    ? theme.successSoft
                    : bwTrend.trend === 'gaining'
                      ? theme.warningSoft
                      : theme.surfaceMuted,
                borderColor:
                  bwTrend.trend === 'losing'
                    ? theme.successBorder
                    : bwTrend.trend === 'gaining'
                      ? theme.warningBorder
                      : theme.borderLight,
              },
            ]}
          >
            <Text
              style={[
                styles.bwTrendPillText,
                {
                  color:
                    bwTrend.trend === 'losing'
                      ? theme.success
                      : bwTrend.trend === 'gaining'
                        ? theme.warning
                        : theme.textSecondary,
                },
              ]}
            >
              {bwTrend.trend !== 'insufficient' &&
              bwTrend.weeklyDeltaKg != null &&
              bwTrend.weeklyDeltaPercent != null
                ? t('analytics.bw7dDelta', {
                    recent: bwTrend.recent7dAvg,
                    delta: `${bwTrend.weeklyDeltaKg > 0 ? '+' : ''}${bwTrend.weeklyDeltaKg.toFixed(1)}`,
                    pct: `${bwTrend.weeklyDeltaPercent > 0 ? '+' : ''}${bwTrend.weeklyDeltaPercent}`,
                  })
                : `${t('analytics.bw7dTrend')}: ${bwTrend.recent7dAvg} kg`}
            </Text>
          </View>
        ) : null}
        <LineChart
          title={
            isChinese
              ? `体重趋势（${activeRangeLabel}）`
              : `Bodyweight (${activeRangeLabel})`
          }
          data={bodyweight.map((d) => ({
            label: d.date.slice(5),
            value: d.bodyweight,
          }))}
          color={theme.textPrimary}
          unit="kg"
          emptyMessage={t('chart.logFewBodyweights', {
            defaultValue: '记录几次体重数据以解锁此趋势。',
          })}
        />
      </View>
    </View>
  );

  const nutritionSection = (
    <View style={isWideLayout ? styles.desktopGridCol : undefined} testID="analytics-nutrition">
      <SectionHeader
        title={isChinese ? '营养与恢复趋势' : 'Nutrition & Recovery'}
        subtitle={
          isChinese
            ? '蛋白质达标率、热量摄入与同期体重变化对照'
            : 'Protein adherence, calories, and bodyweight trend'
        }
      />
      <NutritionAnalyticsCard
        entries={recentNutrition}
        bodyweightEntries={bodyweight}
        profile={profile}
        latestBodyweightKg={latestBodyweightKg}
        adaptiveTdee={adaptiveTdee}
        trainingDatesSet={recentTrainingDates}
        isZh={isChinese}
        cardStyle={[styles.card, webCardShadow]}
      />
    </View>
  );

  return isWideLayout ? (
    <View style={styles.desktopGridRow}>
      {bodyweightSection}
      {nutritionSection}
    </View>
  ) : (
    <>
      {bodyweightSection}
      {nutritionSection}
    </>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>, isDark: boolean) =>
  StyleSheet.create({
    desktopGridRow: {
      flexDirection: 'row',
      gap: spacing.lg,
      alignItems: 'flex-start',
    },
    desktopGridCol: {
      flex: 1,
      minWidth: 0,
    },
    card: {
      backgroundColor: theme.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: isDark ? theme.border : theme.borderLight,
      padding: spacing.lg,
      shadowColor: isDark ? 'transparent' : theme.shadow,
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: isDark ? 0 : 1,
      shadowRadius: isDark ? 0 : 12,
      elevation: isDark ? 0 : 1,
    },
    bwTrendPill: {
      alignSelf: 'flex-start',
      borderRadius: radius.xs,
      borderWidth: 1,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      marginBottom: spacing.sm,
    },
    bwTrendPillText: {
      ...typography.caption,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
  });
