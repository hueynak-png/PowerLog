import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '../../../components/ui/Card';
import { ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL } from '../../../lib/adaptiveTdee';
import type {
  NormalizedNutritionCalibration,
  NormalizedNutritionCalibrationTargets,
} from '../../../lib/aiReportNormalizer';
import { radius, spacing } from '../../../theme';
import { useThemeColors, type ColorPalette } from '../../../theme/colors';

/* -------------------------------------------------------------------------- */
/*                                  常量 / 类型                                 */
/* -------------------------------------------------------------------------- */

const BUTTON_MIN_HEIGHT = 44;

export interface NutritionCalibrationCardProps {
  isZh: boolean;
  calibration: NormalizedNutritionCalibration;
  currentTargets: {
    calorieTarget: number;
    proteinTarget: number;
    fatTarget: number;
    carbTarget: number;
    trainingDayCalorieBoostPct?: number;
  };
  /** Optional gate from weeklyDecisionEngine to suppress no-op Apply CTAs */
  hasMeaningfulNutritionChange?: boolean;
  isApplying: boolean;
  appliedJustNow: boolean;
  canRollback: boolean;
  isRollingBack: boolean;
  onApply: () => void;
  onRollback: () => void;
}

interface DeltaRow {
  key: string;
  label: string;
  currentText: string;
  proposedText: string;
  deltaText: string;
}

/* -------------------------------------------------------------------------- */
/*                                  纯函数工具                                  */
/* -------------------------------------------------------------------------- */

const trimNumber = (value: number, decimals: number): string => {
  const fixed = value.toFixed(decimals);
  if (!fixed.includes('.')) return fixed;
  return fixed.replace(/0+$/, '').replace(/\.$/, '');
};

/** 训练日上浮比例：归一化层为 0–0.3 小数，若已是百分数则原样返回 */
const toPercentValue = (value: number): number =>
  Math.abs(value) <= 1 ? value * 100 : value;

const formatDelta = (delta: number, unit: string, decimals: number): string => {
  const rounded =
    decimals === 0 ? Math.round(delta) : Math.round(delta * 10) / 10;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${trimNumber(rounded, decimals)}${unit}`;
};

const computeLocalMeaningfulDelta = (
  current: NutritionCalibrationCardProps['currentTargets'],
  proposed: NormalizedNutritionCalibrationTargets | undefined,
): boolean => {
  if (!proposed) return false;
  if (
    typeof proposed.calorieTarget === 'number' &&
    Number.isFinite(proposed.calorieTarget) &&
    Math.abs(proposed.calorieTarget - current.calorieTarget) >=
      ADAPTIVE_TDEE_MIN_ACTIONABLE_DELTA_KCAL
  ) {
    return true;
  }
  if (
    typeof proposed.proteinTarget === 'number' &&
    Number.isFinite(proposed.proteinTarget) &&
    Math.abs(proposed.proteinTarget - current.proteinTarget) >= 1
  ) {
    return true;
  }
  if (
    typeof proposed.fatTarget === 'number' &&
    Number.isFinite(proposed.fatTarget) &&
    Math.abs(proposed.fatTarget - current.fatTarget) >= 1
  ) {
    return true;
  }
  if (
    typeof proposed.carbTarget === 'number' &&
    Number.isFinite(proposed.carbTarget) &&
    Math.abs(proposed.carbTarget - current.carbTarget) >= 1
  ) {
    return true;
  }
  if (
    typeof proposed.trainingDayCalorieBoostPct === 'number' &&
    Number.isFinite(proposed.trainingDayCalorieBoostPct)
  ) {
    const curBoost =
      current.trainingDayCalorieBoostPct === undefined
        ? 0
        : toPercentValue(current.trainingDayCalorieBoostPct);
    const nextBoost = toPercentValue(proposed.trainingDayCalorieBoostPct);
    if (Math.abs(nextBoost - curBoost) >= 0.5) {
      return true;
    }
  }
  return false;
};

const buildDeltaRows = (
  isZh: boolean,
  current: NutritionCalibrationCardProps['currentTargets'],
  proposed: NormalizedNutritionCalibrationTargets | undefined,
): DeltaRow[] => {
  if (!proposed) return [];
  const rows: DeltaRow[] = [];

  const push = (
    key: string,
    labelZh: string,
    labelEn: string,
    currentValue: number | undefined,
    proposedValue: number | undefined,
    unit: string,
    decimals: number,
  ) => {
    if (proposedValue === undefined || !Number.isFinite(proposedValue)) return;
    const hasCurrent =
      currentValue !== undefined && Number.isFinite(currentValue);
    if (hasCurrent && Math.abs(proposedValue - (currentValue as number)) < 1e-6) {
      return;
    }
    rows.push({
      key,
      label: isZh ? labelZh : labelEn,
      currentText: hasCurrent
        ? `${trimNumber(currentValue as number, decimals)}${unit}`
        : '—',
      proposedText: `${trimNumber(proposedValue, decimals)}${unit}`,
      deltaText: hasCurrent
        ? formatDelta(proposedValue - (currentValue as number), unit, decimals)
        : '',
    });
  };

  push(
    'calorieTarget',
    '热量',
    'Calories',
    current.calorieTarget,
    proposed.calorieTarget,
    ' kcal',
    0,
  );
  push(
    'proteinTarget',
    '蛋白质',
    'Protein',
    current.proteinTarget,
    proposed.proteinTarget,
    ' g',
    0,
  );
  push(
    'fatTarget',
    '脂肪',
    'Fat',
    current.fatTarget,
    proposed.fatTarget,
    ' g',
    0,
  );
  push(
    'carbTarget',
    '碳水',
    'Carbs',
    current.carbTarget,
    proposed.carbTarget,
    ' g',
    0,
  );

  const currentBoost =
    current.trainingDayCalorieBoostPct === undefined
      ? undefined
      : toPercentValue(current.trainingDayCalorieBoostPct);
  const proposedBoost =
    proposed.trainingDayCalorieBoostPct === undefined
      ? undefined
      : toPercentValue(proposed.trainingDayCalorieBoostPct);
  push(
    'trainingDayCalorieBoostPct',
    '训练日上浮',
    'Training-day boost',
    currentBoost,
    proposedBoost,
    '%',
    1,
  );

  return rows;
};

const getConfidenceBadge = (
  isZh: boolean,
  confidence: NormalizedNutritionCalibration['confidence'],
  theme: ColorPalette,
): { label: string; fg: string; bg: string; border: string } => {
  if (confidence === 'high') {
    return {
      label: isZh ? '高置信' : 'High confidence',
      fg: theme.success,
      bg: theme.successSoft,
      border: theme.successBorder,
    };
  }
  if (confidence === 'medium') {
    return {
      label: isZh ? '参考' : 'Reference',
      fg: theme.warning,
      bg: theme.warningSoft,
      border: theme.warningBorder,
    };
  }
  return {
    label: isZh ? '低置信' : 'Low confidence',
    fg: theme.textSecondary,
    bg: theme.surfaceMuted,
    border: theme.border,
  };
};

/* -------------------------------------------------------------------------- */
/*                                   组件                                       */
/* -------------------------------------------------------------------------- */

export function NutritionCalibrationCard({
  isZh,
  calibration,
  currentTargets,
  hasMeaningfulNutritionChange,
  isApplying,
  appliedJustNow,
  canRollback,
  isRollingBack,
  onApply,
  onRollback,
}: NutritionCalibrationCardProps) {
  const theme = useThemeColors();

  const { needed, confidence, reasoning, summaryDeltaText, proposedTargets } =
    calibration;

  const rows = buildDeltaRows(isZh, currentTargets, proposedTargets);
  const hasProposed =
    !!proposedTargets && Object.keys(proposedTargets).length > 0;
  const localMeaningful = computeLocalMeaningfulDelta(
    currentTargets,
    proposedTargets,
  );
  const isMeaningful =
    hasMeaningfulNutritionChange !== undefined
      ? hasMeaningfulNutritionChange && rows.length > 0
      : localMeaningful && rows.length > 0;
  const canApply = needed && hasProposed && isMeaningful;
  const badge = getConfidenceBadge(isZh, confidence, theme);
  const showFooter = canApply || canRollback || appliedJustNow;

  const emptyHint =
    !canApply && !appliedJustNow
      ? !needed
        ? isZh
          ? '本周营养目标无需调整。'
          : 'No nutrition target adjustment needed this week.'
        : hasProposed && rows.length === 0
          ? isZh
            ? '建议值与当前目标一致，暂无需重复应用。'
            : 'Proposed values match your current targets — no change needed.'
          : hasProposed && !isMeaningful
            ? isZh
              ? '当前变化幅度或 TDEE 置信度尚未达到调整阈值，保持现有目标更稳妥。'
              : 'Proposed change is below the actionable threshold or TDEE confidence — keeping current targets.'
            : ''
      : '';

  const applyLabel = appliedJustNow
    ? isZh
      ? '已应用'
      : 'Applied'
    : isApplying
      ? isZh
        ? '应用中…'
        : 'Applying…'
      : isZh
        ? '应用到下周目标'
        : 'Apply to next week';

  const rollbackLabel = isRollingBack
    ? isZh
      ? '撤销中…'
      : 'Rolling back…'
    : isZh
      ? '撤销上次校准'
      : 'Undo last calibration';

  return (
    <Card style={styles.card} testID="nutrition-calibration-card">
      <View style={styles.content}>
        {/* 标题行 + 置信度微标 */}
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: theme.textPrimary }]}>
            {isZh ? 'AI 营养校准提案' : 'AI Nutrition Calibration'}
          </Text>
          <View
            style={[
              styles.badge,
              { backgroundColor: badge.bg, borderColor: badge.border },
            ]}
          >
            <Text style={[styles.badgeText, { color: badge.fg }]}>
              {badge.label}
            </Text>
          </View>
        </View>

        {/* 推理说明 */}
        {reasoning ? (
          <Text style={[styles.reasoning, { color: theme.textSecondary }]}>
            {reasoning}
          </Text>
        ) : null}

        {/* 摘要变更文案 */}
        {summaryDeltaText ? (
          <View
            style={[
              styles.summaryBox,
              { backgroundColor: theme.surfaceMuted },
            ]}
          >
            <Text style={[styles.summaryText, { color: theme.textSecondary }]}>
              {summaryDeltaText}
            </Text>
          </View>
        ) : null}

        {/* 目标对照行 */}
        {rows.length > 0 ? (
          <View
            style={[styles.deltaSection, { borderTopColor: theme.divider }]}
          >
            {rows.map((row, index) => (
              <View
                key={row.key}
                style={[
                  styles.deltaRow,
                  index > 0 && styles.rowDivider,
                  index > 0 && { borderTopColor: theme.divider },
                ]}
              >
                <Text style={[styles.deltaLabel, { color: theme.textSecondary }]}>
                  {row.label}
                </Text>
                <View style={styles.deltaValues}>
                  <Text
                    style={[styles.deltaCurrent, { color: theme.textTertiary }]}
                  >
                    {row.currentText}
                  </Text>
                  <Text style={[styles.deltaArrow, { color: theme.textTertiary }]}>
                    →
                  </Text>
                  <Text
                    style={[styles.deltaProposed, { color: theme.textPrimary }]}
                  >
                    {row.proposedText}
                  </Text>
                  {row.deltaText ? (
                    <View
                      style={[
                        styles.deltaChip,
                        { backgroundColor: theme.surfaceMuted },
                      ]}
                    >
                      <Text
                        style={[
                          styles.deltaChipText,
                          { color: theme.textSecondary },
                        ]}
                      >
                        {row.deltaText}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {/* 无效 / 无需变更提示 */}
        {emptyHint ? (
          <Text
            testID="nutrition-calibration-noop-hint"
            style={[styles.emptyHint, { color: theme.textSecondary }]}
          >
            {emptyHint}
          </Text>
        ) : null}

        {/* 底部操作区 */}
        {showFooter ? (
          <View style={[styles.footer, { borderTopColor: theme.divider }]}>
            {appliedJustNow ? (
              <View style={styles.statusRow}>
                <View
                  style={[styles.statusDot, { backgroundColor: theme.success }]}
                />
                <Text style={[styles.statusText, { color: theme.success }]}>
                  {isZh
                    ? '已应用到下周目标'
                    : 'Applied to next week targets'}
                </Text>
              </View>
            ) : null}

            {canApply || canRollback ? (
              <View style={styles.footerRow}>
                {canApply ? (
                  <Pressable
                    testID="nutrition-calibration-apply-btn"
                    onPress={onApply}
                    disabled={isApplying || appliedJustNow}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.applyButton,
                      {
                        backgroundColor: appliedJustNow
                          ? theme.successSoft
                          : isApplying
                            ? theme.disabledBg
                            : theme.primary,
                        borderColor: appliedJustNow
                          ? theme.successBorder
                          : theme.primary,
                        opacity: pressed ? 0.86 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.applyButtonText,
                        {
                          color: appliedJustNow
                            ? theme.success
                            : isApplying
                              ? theme.disabledText
                              : theme.primaryText,
                        },
                      ]}
                    >
                      {applyLabel}
                    </Text>
                  </Pressable>
                ) : null}

                {canRollback ? (
                  <Pressable
                    testID="nutrition-calibration-rollback-btn"
                    onPress={onRollback}
                    disabled={isRollingBack}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.rollbackButton,
                      {
                        backgroundColor: isRollingBack
                          ? theme.disabledBg
                          : theme.surfaceSecondary,
                        borderColor: isRollingBack
                          ? theme.disabledBorder
                          : theme.border,
                        opacity: pressed ? 0.86 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.rollbackButtonText,
                        {
                          color: isRollingBack
                            ? theme.disabledText
                            : theme.textSecondary,
                        },
                      ]}
                    >
                      {rollbackLabel}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </Card>
  );
}

export default NutritionCalibrationCard;

/* -------------------------------------------------------------------------- */
/*                                   样式                                       */
/* -------------------------------------------------------------------------- */

const styles = StyleSheet.create({
  card: {
    padding: 0,
  },
  content: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md + 2,
    gap: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    borderRadius: radius.xs,
    borderWidth: StyleSheet.hairlineWidth,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  reasoning: {
    fontSize: 13,
    lineHeight: 19,
  },
  summaryBox: {
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  summaryText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  deltaSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.xs,
  },
  deltaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: spacing.sm,
    gap: spacing.md,
  },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  deltaLabel: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  deltaValues: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  deltaCurrent: {
    fontSize: 12.5,
    fontVariant: ['tabular-nums'],
  },
  deltaArrow: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  deltaProposed: {
    fontSize: 12.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  deltaChip: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radius.xs,
  },
  deltaChipText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  emptyHint: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.md,
    gap: spacing.sm + 2,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: radius.full,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
  },
  applyButton: {
    flex: 1,
    minHeight: BUTTON_MIN_HEIGHT,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md + 2,
  },
  applyButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
  rollbackButton: {
    minHeight: BUTTON_MIN_HEIGHT,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md + 2,
  },
  rollbackButtonText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
});
