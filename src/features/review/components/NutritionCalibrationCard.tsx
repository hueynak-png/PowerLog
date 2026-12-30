import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '../../../components/ui/Card';
import type {
  NormalizedNutritionCalibration,
  NormalizedNutritionCalibrationTargets,
} from '../../../lib/aiReportNormalizer';
import { useThemeColors, type ColorPalette } from '../../../theme/colors';

/* -------------------------------------------------------------------------- */
/*                                  常量 / 类型                                 */
/* -------------------------------------------------------------------------- */

const RADIUS_XS = 6;
const RADIUS_MD = 12;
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
  const canApply = needed && hasProposed;
  const badge = getConfidenceBadge(isZh, confidence, theme);
  const showFooter = canApply || canRollback;

  const emptyHint =
    rows.length > 0
      ? ''
      : hasProposed
        ? isZh
          ? '建议值与当前目标一致。'
          : 'Proposed values match your current targets.'
        : !needed
          ? isZh
            ? '本周营养目标无需调整。'
            : 'No nutrition target adjustment needed this week.'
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
    <Card style={styles.card}>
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
              {
                backgroundColor: theme.surfaceSecondary,
                borderColor: theme.borderLight,
              },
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
                        {
                          backgroundColor: theme.surfaceMuted,
                          borderColor: theme.borderLight,
                        },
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

        {/* 空态提示 */}
        {emptyHint ? (
          <Text style={[styles.emptyHint, { color: theme.textTertiary }]}>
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

            <View style={styles.footerRow}>
              {canApply ? (
                <Pressable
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
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: RADIUS_XS,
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
    borderRadius: RADIUS_XS,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  summaryText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  deltaSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 4,
  },
  deltaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    gap: 12,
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
    borderRadius: RADIUS_XS,
    borderWidth: StyleSheet.hairlineWidth,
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
    paddingTop: 12,
    gap: 10,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  applyButton: {
    flex: 1,
    minHeight: BUTTON_MIN_HEIGHT,
    borderRadius: RADIUS_MD,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  applyButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
  rollbackButton: {
    minHeight: BUTTON_MIN_HEIGHT,
    borderRadius: RADIUS_MD,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  rollbackButtonText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
});
