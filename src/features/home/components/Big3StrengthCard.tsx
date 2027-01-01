import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { LineChart } from '@/src/components/charts/LineChart';
import { Card, SegmentedSlider } from '@/src/components/ui';
import { BarbellPlateVisualizer } from '@/src/components/workout/BarbellPlateVisualizer';
import {
  getLiftFamilyLabel,
  type BigThreeLiftFamily,
} from '@/src/lib/domainLabels';
import { triggerHapticSelection } from '@/src/lib/haptics';
import {
  calculateStrengthScores,
  getAthleteSex,
  setAthleteSex,
  type AthleteSex,
} from '@/src/lib/strengthScore';
import { radius, spacing, typography } from '@/src/theme';
import { useThemeColors } from '@/src/theme/colors';

export type BigLiftKey = BigThreeLiftFamily;

export interface LiftTrendPoint {
  date: string;
  e1rm: number;
}

export interface Big3StrengthCardProps {
  liftValues: Record<BigLiftKey, number | null>;
  liftTrends: Record<BigLiftKey, LiftTrendPoint[]>;
  latestBodyweightKg: number | null;
  sbdTotal?: number | null;
  isZh: boolean;
  noDataLabel?: string;
  onConfigureMax: () => void;
  initialLift?: BigLiftKey;
  style?: StyleProp<ViewStyle>;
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

function formatKg(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function Big3StrengthCard({
  liftValues,
  liftTrends,
  latestBodyweightKg,
  sbdTotal: sbdTotalProp,
  isZh,
  noDataLabel,
  onConfigureMax,
  initialLift = 'bench',
  style,
}: Big3StrengthCardProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [selectedLift, setSelectedLift] = useState<BigLiftKey>(initialLift);
  const [weightOffset, setWeightOffset] = useState(0);
  const [athleteSex, setAthleteSexState] = useState<AthleteSex>(() => getAthleteSex());

  useEffect(() => {
    setWeightOffset(0);
  }, [selectedLift]);

  const sbdTotal = useMemo(() => {
    if (sbdTotalProp !== undefined) return sbdTotalProp;
    if (liftValues.squat == null || liftValues.bench == null || liftValues.deadlift == null) {
      return null;
    }
    return Math.round((liftValues.squat + liftValues.bench + liftValues.deadlift) * 10) / 10;
  }, [liftValues, sbdTotalProp]);

  const strengthScore = useMemo(() => {
    if (!sbdTotal || !latestBodyweightKg) return null;
    return calculateStrengthScores(sbdTotal, latestBodyweightKg, athleteSex);
  }, [sbdTotal, latestBodyweightKg, athleteSex]);

  const handleToggleAthleteSex = useCallback(() => {
    triggerHapticSelection();
    const next: AthleteSex = athleteSex === 'male' ? 'female' : 'male';
    setAthleteSex(next);
    setAthleteSexState(next);
  }, [athleteSex]);

  const selectedLiftLabel = useMemo(
    () => getLiftFamilyLabel(selectedLift, isZh),
    [selectedLift, isZh],
  );

  const liftSegmentOptions = useMemo(
    () => [
      { value: 'squat' as BigLiftKey, label: getLiftFamilyLabel('squat', isZh) },
      { value: 'bench' as BigLiftKey, label: getLiftFamilyLabel('bench', isZh) },
      { value: 'deadlift' as BigLiftKey, label: getLiftFamilyLabel('deadlift', isZh) },
    ],
    [isZh],
  );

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

  const offsetSubtitle =
    weightOffset !== 0
      ? `${weightOffset > 0 ? '+' : ''}${formatKg(weightOffset)}kg`
      : undefined;

  const resolvedNoDataLabel = noDataLabel ?? (isZh ? '暂无数据' : 'No data');

  return (
    <Card
      radius="xl"
      variant="default"
      padding={spacing.lg}
      style={[styles.card, style]}
      testID="big3-strength-card"
    >
      <View style={styles.strengthHeaderRow}>
        <View style={styles.strengthHeaderLeft}>
          <Text style={styles.strengthLabel} numberOfLines={1}>
            {isZh ? `${selectedLiftLabel}预估 1RM` : `${selectedLiftLabel} Est. 1RM`}
          </Text>
          <View style={styles.strengthValueRow}>
            <Text
              style={[
                styles.strengthHeroValue,
                baseWeight == null && styles.strengthHeroValueEmpty,
                { color: baseWeight == null ? theme.textSecondary : theme.textPrimary },
              ]}
              numberOfLines={1}
              testID="big3-hero-e1rm"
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
                    ? { backgroundColor: theme.successSoft }
                    : { backgroundColor: theme.surfaceMuted },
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
              <View style={[styles.trendPill, { backgroundColor: theme.primarySoft }]}>
                <Text style={[styles.trendText, { color: theme.primary }]}>
                  {isZh ? '当前基准' : 'Baseline'}
                </Text>
              </View>
            ) : (
              <View style={[styles.trendPill, { backgroundColor: theme.surfaceMuted }]}>
                <Text style={[styles.trendText, { color: theme.textSecondary }]}>
                  {isZh ? '试算示例' : 'Preview'}
                </Text>
              </View>
            )}
          </View>
        </View>

        {sbdTotal != null ? (
          <View style={styles.sbdTotalPill} testID="big3-sbd-total">
            <Text style={styles.sbdTotalText} numberOfLines={1}>
              {isZh ? '总计 ' : 'Total '}
              <Text style={styles.sbdTotalValue}>{`${formatKg(sbdTotal)} kg`}</Text>
            </Text>
          </View>
        ) : (
          <Pressable
            onPress={onConfigureMax}
            style={({ pressed }) => [styles.configureMaxPill, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '录入 1RM' : 'Set 1RM'}
            testID="big3-configure-max-btn"
          >
            <Text style={styles.configureMaxText}>
              {isZh ? '录入 1RM ›' : 'Set 1RM ›'}
            </Text>
          </Pressable>
        )}
      </View>

      {strengthScore ? (
        <View style={styles.strengthScoreStrip} testID="big3-strength-scores">
          <View style={styles.scoreBadge}>
            <Text style={styles.scoreBadgeLabel}>DOTS</Text>
            <Text style={styles.scoreBadgeValue} testID="big3-dots-value">
              {strengthScore.dots.toFixed(1)}
            </Text>
          </View>
          <View style={styles.scoreBadge}>
            <Text style={styles.scoreBadgeLabel}>IPF GL</Text>
            <Text style={styles.scoreBadgeValue} testID="big3-ipfgl-value">
              {strengthScore.ipfGl.toFixed(1)}
            </Text>
          </View>
          <View style={styles.scoreBadge}>
            <Text style={styles.scoreBadgeLabel}>{isZh ? '体重比' : 'Rel'}</Text>
            <Text style={styles.scoreBadgeValue} testID="big3-relative-value">
              {`${strengthScore.relativeRatio.toFixed(2)}×`}
            </Text>
          </View>
          <Pressable
            onPress={handleToggleAthleteSex}
            style={({ pressed }) => [styles.sexTogglePill, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={isZh ? '切换 DOTS/IPF 性别公式' : 'Toggle DOTS/IPF sex formula'}
            testID="big3-sex-toggle"
          >
            <Text style={styles.sexToggleText}>
              {athleteSex === 'male' ? (isZh ? '男' : 'M') : (isZh ? '女' : 'F')}
            </Text>
            <Svg width={12} height={12} viewBox="0 0 16 16" fill="none">
              {athleteSex === 'male' ? (
                <>
                  <Circle cx={6.6} cy={9.4} r={3.8} stroke={theme.primary} strokeWidth={1.75} />
                  <Path
                    d="M9.4 6.6L13.5 2.5M10.2 2.5H13.5V5.8"
                    stroke={theme.primary}
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              ) : (
                <>
                  <Circle cx={8} cy={6.2} r={3.8} stroke={theme.primary} strokeWidth={1.75} />
                  <Path
                    d="M8 10V14.5M5.8 12.6H10.2"
                    stroke={theme.primary}
                    strokeWidth={1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </>
              )}
            </Svg>
          </Pressable>
        </View>
      ) : null}

      {selectedTrendChartData.length === 0 ? (
        <View style={styles.trendEmptyBox} testID="big3-trend-empty">
          <View style={styles.trendEmptyHeader}>
            <Text style={styles.trendEmptyTitle} numberOfLines={1}>
              {isZh ? `${selectedLiftLabel} 1RM 走势` : `${selectedLiftLabel} 1RM Trend`}
            </Text>
            <View style={styles.noDataBadge}>
              <Text style={styles.noDataBadgeText} numberOfLines={1}>
                {resolvedNoDataLabel}
              </Text>
            </View>
          </View>
          <Text style={styles.trendEmptyMessage}>
            {isZh
              ? '完成含主项 RPE 的训练组后，自动绘制 1RM 走势曲线。'
              : 'Log main-lift sets with RPE to plot your 1RM trend.'}
          </Text>
        </View>
      ) : (
        <View style={styles.sparklineWrap}>
          <LineChart
            title={isZh ? `${selectedLiftLabel} 1RM 走势` : `${selectedLiftLabel} 1RM Trend`}
            data={selectedTrendChartData}
            color={selectedLiftColor}
            height={128}
            unit="kg"
          />
        </View>
      )}

      <SegmentedSlider
        options={liftSegmentOptions}
        value={selectedLift}
        onChange={handleSelectLift}
        testID="big3-lift-slider"
      />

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
            accessibilityLabel={isZh ? '减少 2.5 kg' : 'Decrease by 2.5 kg'}
            onPress={() => handleAdjustWeightOffset(-2.5)}
            style={({ pressed }) => [styles.offsetButton, pressed && styles.pressed]}
            testID="big3-offset-minus"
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
            testID="big3-offset-reset"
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
            accessibilityLabel={isZh ? '增加 2.5 kg' : 'Increase by 2.5 kg'}
            onPress={() => handleAdjustWeightOffset(2.5)}
            style={({ pressed }) => [styles.offsetButton, pressed && styles.pressed]}
            testID="big3-offset-plus"
          >
            <Text style={styles.offsetText}>+2.5 kg</Text>
          </Pressable>
        </View>
      </View>
    </Card>
  );
}

const createStyles = (theme: ReturnType<typeof useThemeColors>) =>
  StyleSheet.create({
    card: {
      gap: spacing.md,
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
      fontWeight: '500',
      letterSpacing: 0.2,
    },
    strengthValueRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    strengthHeroValue: {
      fontSize: 30,
      lineHeight: 36,
      fontWeight: '700',
      letterSpacing: -0.8,
      fontVariant: ['tabular-nums'],
    },
    strengthHeroValueEmpty: {
      fontSize: 18,
      lineHeight: 24,
      fontWeight: '600',
      letterSpacing: -0.2,
    },
    trendPill: {
      borderRadius: radius.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    trendText: {
      ...typography.caption,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    sbdTotalPill: {
      alignSelf: 'flex-start',
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    sbdTotalText: {
      ...typography.caption,
      color: theme.textSecondary,
      fontWeight: '400',
      fontVariant: ['tabular-nums'],
    },
    sbdTotalValue: {
      color: theme.textPrimary,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    configureMaxPill: {
      alignSelf: 'flex-start',
      minHeight: 44,
      justifyContent: 'center',
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.md,
    },
    configureMaxText: {
      ...typography.caption,
      color: theme.primary,
      fontWeight: '600',
    },
    strengthScoreStrip: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
    },
    scoreBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
    },
    scoreBadgeLabel: {
      fontSize: 11,
      lineHeight: 15,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    scoreBadgeValue: {
      ...typography.caption,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    sexTogglePill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: 44,
      minHeight: 44,
      gap: spacing.xs,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      paddingHorizontal: spacing.sm,
    },
    sexToggleText: {
      ...typography.caption,
      fontWeight: '600',
      color: theme.primary,
    },
    sparklineWrap: {
      marginBottom: -spacing.xs,
    },
    trendEmptyBox: {
      backgroundColor: theme.surfaceMuted,
      borderRadius: radius.sm,
      padding: spacing.md,
      gap: spacing.xs,
    },
    trendEmptyHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    trendEmptyTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
      flex: 1,
      minWidth: 0,
    },
    noDataBadge: {
      borderRadius: radius.xs,
      backgroundColor: theme.surface,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      flexShrink: 0,
    },
    noDataBadgeText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    trendEmptyMessage: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    plateSection: {
      gap: spacing.sm,
    },
    offsetRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    offsetButton: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.borderLight,
      backgroundColor: theme.surfaceMuted,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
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
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    pressed: {
      opacity: 0.85,
      transform: [{ scale: 0.99 }],
    },
  });
