import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import type { DayTypeBadgeMeta } from '@/src/features/home/components/DynamicNutritionPanel';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

export interface MacroTotals {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

export interface AutoSaveBadgeMeta {
  label: string;
  bg: string;
  border: string;
  color: string;
}

export interface TodayNutritionHeaderProps {
  title: string;
  isZh: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  dayTypeBadge: DayTypeBadgeMeta;
  autoSaveBadge: AutoSaveBadgeMeta | null;
  latestBodyweightKg?: number | null;
  streakDays: number;
  totals: MacroTotals;
  calorieTarget: number;
  proteinTarget: number;
  carbsTarget: number;
  fatTarget: number;
  fatFloor: number;
  fatSoftCap: number;
  emptySummaryText: string;
}

const formatBodyweight = (value: number): string => {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
};

export interface CollapsedMacroTelemetryProps {
  isZh: boolean;
  totals: MacroTotals;
  calorieTarget: number;
  proteinTarget: number;
  carbsTarget: number;
  fatTarget: number;
  fatFloor: number;
  fatSoftCap: number;
  emptySummaryText: string;
}

export const buildNutritionAccessibilitySummary = (
  params: {
    isZh: boolean;
    totals: MacroTotals;
    calorieTarget: number;
    proteinTarget: number;
    carbsTarget: number;
    fatTarget: number;
    emptySummaryText: string;
  },
): string => {
  const { isZh, totals, emptySummaryText } = params;
  const hasLogged =
    totals.calories > 0 || totals.protein > 0 || totals.carbs > 0 || totals.fat > 0;
  if (!hasLogged) return emptySummaryText;
  const calTarget = Math.max(0, Math.round(params.calorieTarget));
  const proTarget = Math.max(0, Math.round(params.proteinTarget));
  const carbTarget = Math.max(0, Math.round(params.carbsTarget));
  const fatTarget = Math.max(0, Math.round(params.fatTarget));
  return isZh
    ? `${Math.round(totals.calories)} / ${calTarget} 千卡，蛋白质 ${Math.round(totals.protein)}/${proTarget}克，碳水 ${Math.round(totals.carbs)}/${carbTarget}克，脂肪 ${Math.round(totals.fat)}/${fatTarget}克`
    : `${Math.round(totals.calories)} / ${calTarget} kcal, Protein ${Math.round(totals.protein)}/${proTarget}g, Carbs ${Math.round(totals.carbs)}/${carbTarget}g, Fat ${Math.round(totals.fat)}/${fatTarget}g`;
};

export const CollapsedMacroTelemetry = React.memo(function CollapsedMacroTelemetry({
  isZh,
  totals,
  calorieTarget,
  proteinTarget,
  carbsTarget,
  fatTarget,
  fatFloor,
  fatSoftCap,
  emptySummaryText,
}: CollapsedMacroTelemetryProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const hasLoggedMacros =
    totals.calories > 0 || totals.protein > 0 || totals.carbs > 0 || totals.fat > 0;
  const calorieTargetRounded = Math.max(0, Math.round(calorieTarget));
  const proteinTargetRounded = Math.max(0, Math.round(proteinTarget));
  const carbsTargetRounded = Math.max(0, Math.round(carbsTarget));
  const fatTargetRounded = Math.max(0, Math.round(fatTarget));

  const calorieRatio = calorieTargetRounded > 0 ? totals.calories / calorieTargetRounded : 0;
  const caloriePct = Math.round(calorieRatio * 100);
  const calorieOverKcal = Math.max(0, Math.round(totals.calories) - calorieTargetRounded);
  const isCalorieOver = calorieRatio > 1.1 && calorieOverKcal > 0;
  const isCalorieInTargetZone = calorieRatio >= 0.9 && calorieRatio <= 1.05;
  const clampedCalorieFill = Math.min(1, Math.max(0, calorieRatio));
  const calorieBarColor = isCalorieOver ? theme.warning : theme.primary;

  const proteinRatio = proteinTargetRounded > 0 ? totals.protein / proteinTargetRounded : 0;
  const proteinHit = proteinRatio >= 1;
  const carbsRatio = carbsTargetRounded > 0 ? totals.carbs / carbsTargetRounded : 0;
  const fatRatio = fatTargetRounded > 0 ? totals.fat / fatTargetRounded : 0;
  const isFatBelowFloor = totals.calories > 0 && totals.fat < fatFloor;
  const isFatAboveSoftCap = totals.fat > fatSoftCap;

  const macroCells = useMemo(
    () => [
      {
        key: 'protein',
        label: isZh ? '蛋白质' : 'Protein',
        value: Math.round(totals.protein),
        target: proteinTargetRounded,
        ratio: Math.min(1, Math.max(0, proteinRatio)),
        barColor: proteinHit ? theme.success : theme.primary,
        statusCue: proteinHit ? '✓' : null,
        statusColor: theme.success,
      },
      {
        key: 'carbs',
        label: isZh ? '碳水' : 'Carbs',
        value: Math.round(totals.carbs),
        target: carbsTargetRounded,
        ratio: Math.min(1, Math.max(0, carbsRatio)),
        barColor: theme.primary,
        statusCue: null,
        statusColor: theme.textSecondary,
      },
      {
        key: 'fat',
        label: isZh ? '脂肪' : 'Fat',
        value: Math.round(totals.fat),
        target: fatTargetRounded,
        ratio: Math.min(1, Math.max(0, fatRatio)),
        barColor: isFatBelowFloor || isFatAboveSoftCap ? theme.warning : theme.primary,
        statusCue: isFatBelowFloor
          ? isZh
            ? '低'
            : 'Low'
          : isFatAboveSoftCap
            ? isZh
              ? '高'
              : 'High'
            : null,
        statusColor: theme.warning,
      },
    ],
    [
      carbsRatio,
      carbsTargetRounded,
      fatRatio,
      fatTargetRounded,
      isFatAboveSoftCap,
      isFatBelowFloor,
      isZh,
      proteinHit,
      proteinRatio,
      proteinTargetRounded,
      theme.primary,
      theme.success,
      theme.textSecondary,
      theme.warning,
      totals.carbs,
      totals.fat,
      totals.protein,
    ],
  );

  if (!hasLoggedMacros) {
    return (
      <View style={styles.collapsedEmptyRow}>
        <Text style={styles.collapsedEmptyText} numberOfLines={1}>
          {emptySummaryText}
        </Text>
        {calorieTargetRounded > 0 ? (
          <Text style={styles.collapsedEmptyTarget} numberOfLines={1}>
            {isZh
              ? `目标 ${calorieTargetRounded} kcal`
              : `Target ${calorieTargetRounded} kcal`}
          </Text>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.collapsedTelemetry}>
      <View style={styles.collapsedCalorieBlock}>
        <View style={styles.collapsedCalorieRow}>
          <View style={styles.collapsedCalorieMain}>
            <Text style={styles.collapsedCalorieValue} numberOfLines={1}>
              {Math.round(totals.calories)}
            </Text>
            <Text style={styles.collapsedCalorieUnit} numberOfLines={1}>
              {`/ ${calorieTargetRounded} kcal`}
            </Text>
          </View>
          <Text
            style={[
              styles.collapsedCalorieStatus,
              {
                color: isCalorieOver
                  ? theme.warning
                  : isCalorieInTargetZone
                    ? theme.success
                    : theme.textSecondary,
              },
            ]}
            numberOfLines={1}
          >
            {isCalorieOver
              ? isZh
                ? `超出 +${calorieOverKcal}`
                : `+${calorieOverKcal} over`
              : `${caloriePct}%`}
          </Text>
        </View>

        <View style={styles.collapsedCalorieTrack}>
          {clampedCalorieFill > 0 ? (
            <View
              style={[
                styles.collapsedBarFill,
                { flex: clampedCalorieFill, backgroundColor: calorieBarColor },
              ]}
            />
          ) : null}
          <View style={{ flex: Math.max(0, 1 - clampedCalorieFill) }} />
        </View>
      </View>

      <View style={styles.collapsedMacroGrid}>
        {macroCells.map((cell) => (
          <View key={cell.key} style={styles.collapsedMacroCol}>
            <View style={styles.collapsedMacroHeader}>
              <Text style={styles.collapsedMacroLabel} numberOfLines={1}>
                {cell.label}
              </Text>
              {cell.statusCue ? (
                <Text
                  style={[styles.collapsedMacroCue, { color: cell.statusColor }]}
                  numberOfLines={1}
                >
                  {cell.statusCue}
                </Text>
              ) : null}
            </View>

            <Text
              style={styles.collapsedMacroValue}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.84}
            >
              {cell.value}
              <Text style={styles.collapsedMacroTarget}>{`/${cell.target}g`}</Text>
            </Text>

            <View style={styles.collapsedMacroTrack}>
              {cell.ratio > 0 ? (
                <View
                  style={[
                    styles.collapsedBarFill,
                    { flex: cell.ratio, backgroundColor: cell.barColor },
                  ]}
                />
              ) : null}
              <View style={{ flex: Math.max(0, 1 - cell.ratio) }} />
            </View>
          </View>
        ))}
      </View>
    </View>
  );
});

export const TodayNutritionHeader = React.memo(function TodayNutritionHeader({
  title,
  isZh,
  expanded,
  onToggleExpanded,
  dayTypeBadge,
  autoSaveBadge,
  latestBodyweightKg,
  streakDays,
  totals,
  calorieTarget,
  proteinTarget,
  carbsTarget,
  fatTarget,
  fatFloor,
  fatSoftCap,
  emptySummaryText,
}: TodayNutritionHeaderProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const hasBodyweightMeta = latestBodyweightKg != null && latestBodyweightKg > 0;
  const hasStreakMeta = streakDays >= 2;
  const accessibilitySummary = buildNutritionAccessibilitySummary({
    isZh,
    totals,
    calorieTarget,
    proteinTarget,
    carbsTarget,
    fatTarget,
    emptySummaryText,
  });

  return (
    <Pressable
      onPress={onToggleExpanded}
      style={({ pressed }) => [styles.headerContainer, pressed && styles.headerPressed]}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={
        isZh
          ? `今日营养，${accessibilitySummary}`
          : `Today's nutrition, ${accessibilitySummary}`
      }
    >
      <View style={styles.headerTopRow}>
        <View style={styles.headerTitleGroup}>
          <View style={styles.titleRow}>
            <Text style={styles.titleText} numberOfLines={1}>
              {title}
            </Text>
            <View
              style={[
                styles.dayTypeTag,
                dayTypeBadge.tone === 'primary'
                  ? { backgroundColor: theme.primarySoft, borderColor: theme.primaryBorder }
                  : dayTypeBadge.tone === 'success'
                    ? { backgroundColor: theme.successSoft, borderColor: theme.successBorder }
                    : null,
              ]}
            >
              <Text
                style={[
                  styles.dayTypeTagText,
                  dayTypeBadge.tone === 'primary'
                    ? { color: theme.primary }
                    : dayTypeBadge.tone === 'success'
                      ? { color: theme.success }
                      : null,
                ]}
                numberOfLines={1}
              >
                {dayTypeBadge.label}
              </Text>
            </View>

            {autoSaveBadge ? (
              <View
                testID="nutrition-autosave-status"
                style={[
                  styles.badge,
                  { backgroundColor: autoSaveBadge.bg, borderColor: autoSaveBadge.border },
                ]}
              >
                <Text style={[styles.badgeText, { color: autoSaveBadge.color }]} numberOfLines={1}>
                  {autoSaveBadge.label}
                </Text>
              </View>
            ) : null}
          </View>

          {hasBodyweightMeta || hasStreakMeta ? (
            <View style={styles.headerMetaRow}>
              {hasBodyweightMeta ? (
                <Text style={styles.headerMetaText} numberOfLines={1}>
                  {isZh
                    ? `体重 ${formatBodyweight(latestBodyweightKg)} kg`
                    : `${formatBodyweight(latestBodyweightKg)} kg`}
                </Text>
              ) : null}
              {hasBodyweightMeta && hasStreakMeta ? (
                <Text style={styles.headerMetaDot} aria-hidden>
                  ·
                </Text>
              ) : null}
              {hasStreakMeta ? (
                <Text style={styles.headerStreakText} numberOfLines={1}>
                  {isZh ? `连续 ${streakDays} 天` : `${streakDays}d streak`}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>

        <View style={styles.headerActionControl}>
          <Text style={styles.headerActionText} numberOfLines={1}>
            {expanded ? (isZh ? '收起' : 'Collapse') : isZh ? '记录' : 'Log'}
          </Text>
          <View style={[styles.arrowWrap, expanded && styles.arrowExpanded]}>
            <Svg width={12} height={12} viewBox="0 0 12 12">
              <Path
                d="M2.5 4.5L6 8L9.5 4.5"
                stroke={theme.textSecondary}
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </Svg>
          </View>
        </View>
      </View>

      {!expanded ? (
        <CollapsedMacroTelemetry
          isZh={isZh}
          totals={totals}
          calorieTarget={calorieTarget}
          proteinTarget={proteinTarget}
          carbsTarget={carbsTarget}
          fatTarget={fatTarget}
          fatFloor={fatFloor}
          fatSoftCap={fatSoftCap}
          emptySummaryText={emptySummaryText}
        />
      ) : null}
    </Pressable>
  );
});

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    headerContainer: { minHeight: 44, justifyContent: 'center' },
    headerPressed: { opacity: 0.86, transform: [{ scale: 0.996 }] },
    headerTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
    },
    headerTitleGroup: { flex: 1, minWidth: 0, gap: spacing.xs },
    titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm, minWidth: 0 },
    titleText: { ...typography.headline, fontWeight: '600', color: theme.textPrimary, flexShrink: 1 },
    dayTypeTag: {
      minHeight: 24,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    dayTypeTagText: { ...typography.caption, color: theme.textSecondary, fontWeight: '500' },
    badge: {
      minHeight: 24,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    badgeText: { ...typography.caption, fontWeight: '500' },
    headerMetaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs },
    headerMetaText: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    headerMetaDot: { ...typography.caption, fontWeight: '400', color: theme.textTertiary },
    headerStreakText: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    headerActionControl: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.surfaceMuted,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.borderLight,
      flexShrink: 0,
    },
    headerActionText: { ...typography.footnote, fontWeight: '500', color: theme.textSecondary },
    arrowWrap: { width: 14, height: 14, alignItems: 'center', justifyContent: 'center' },
    arrowExpanded: { transform: [{ rotate: '180deg' }] },
    collapsedTelemetry: { marginTop: spacing.md, gap: spacing.md },
    collapsedCalorieBlock: { gap: spacing.sm },
    collapsedCalorieRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    collapsedCalorieMain: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: spacing.xs,
      flexShrink: 1,
      minWidth: 0,
    },
    collapsedCalorieValue: {
      fontSize: 22,
      lineHeight: 26,
      fontWeight: '700',
      letterSpacing: -0.3,
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    collapsedCalorieUnit: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    collapsedCalorieStatus: {
      ...typography.footnote,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
    collapsedCalorieTrack: {
      height: 4,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      flexDirection: 'row',
      overflow: 'hidden',
    },
    collapsedBarFill: { height: '100%', borderRadius: radius.xs },
    collapsedMacroGrid: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
    collapsedMacroCol: { flex: 1, minWidth: 0, gap: spacing.xs },
    collapsedMacroHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    collapsedMacroLabel: { ...typography.caption, fontWeight: '500', color: theme.textSecondary },
    collapsedMacroCue: { fontSize: 11, lineHeight: 14, fontWeight: '600' },
    collapsedMacroValue: {
      ...typography.callout,
      fontWeight: '700',
      color: theme.textPrimary,
      fontVariant: ['tabular-nums'],
    },
    collapsedMacroTarget: {
      ...typography.caption,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    collapsedMacroTrack: {
      height: 3,
      borderRadius: radius.xs,
      backgroundColor: theme.surfaceMuted,
      flexDirection: 'row',
      overflow: 'hidden',
    },
    collapsedEmptyRow: {
      marginTop: spacing.sm,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    collapsedEmptyText: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      flex: 1,
      minWidth: 0,
    },
    collapsedEmptyTarget: {
      ...typography.caption,
      fontWeight: '500',
      color: theme.textTertiary,
      fontVariant: ['tabular-nums'],
      flexShrink: 0,
    },
  });
