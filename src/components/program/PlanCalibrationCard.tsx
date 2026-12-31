import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Card } from '@/src/components/ui/Card';
import type { PlanAdjustmentHistoryEntry, PlanAdjustmentScope } from '@/src/domain/types';
import type {
  PlanAdjustmentProposal,
  ReadinessLevel,
} from '@/src/services/planAdjustment';
import { radius, spacing, useThemeColors, type ColorPalette } from '@/src/theme';

export interface PlanCalibrationCardProps {
  isZh: boolean;
  titleZh: string;
  titleEn: string;
  proposal: PlanAdjustmentProposal | null;
  latestApplied: PlanAdjustmentHistoryEntry | null;
  isRollingBack?: boolean;
  onOpenModal: () => void;
  onRollback?: () => void;
}

const BUTTON_MIN_HEIGHT = 44;

const getReadinessBadge = (
  isZh: boolean,
  level: ReadinessLevel,
  theme: ColorPalette,
): { label: string; fg: string; bg: string; border: string } => {
  switch (level) {
    case 'red':
      return {
        label: isZh ? '高疲劳预警' : 'High Fatigue',
        fg: theme.danger,
        bg: theme.dangerSoft,
        border: theme.dangerBorder,
      };
    case 'yellow':
      return {
        label: isZh ? '疲劳关注' : 'Fatigue Watch',
        fg: theme.warning,
        bg: theme.warningSoft,
        border: theme.warningBorder,
      };
    case 'fresh':
      return {
        label: isZh ? '恢复充沛' : 'Fresh',
        fg: theme.primary,
        bg: theme.primarySoft,
        border: theme.primaryBorder,
      };
    case 'green':
    default:
      return {
        label: isZh ? '状态稳定' : 'On Track',
        fg: theme.success,
        bg: theme.successSoft,
        border: theme.successBorder,
      };
  }
};

const getScopeLabel = (scope: PlanAdjustmentScope, isZh: boolean): string => {
  switch (scope) {
    case 'intra_week':
      return isZh ? '本周剩余' : 'This Week';
    case 'next_week':
      return isZh ? '下周校准' : 'Next Week';
    case 'macro_tm':
      return isZh ? '大周期 TM' : 'Macro TM';
    case 'insert_deload':
      return isZh ? '插入减载周' : '+ Deload';
  }
};

const formatAppliedDate = (iso: string): string => {
  if (!iso) return '';
  return iso.length >= 10 ? iso.slice(0, 10) : iso;
};

export function PlanCalibrationCard({
  isZh,
  titleZh,
  titleEn,
  proposal,
  latestApplied,
  isRollingBack = false,
  onOpenModal,
  onRollback,
}: PlanCalibrationCardProps) {
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const readinessLevel: ReadinessLevel = proposal?.readinessLevel ?? 'green';
  const badge = getReadinessBadge(isZh, readinessLevel, theme);

  const headline = proposal
    ? (isZh ? proposal.signals.headlineZh : proposal.signals.headlineEn) ||
      (isZh ? proposal.titleZh : proposal.titleEn)
    : isZh
      ? '动态周期计划校准已就绪'
      : 'Dynamic plan calibration ready';

  const reasons = proposal
    ? (isZh ? proposal.signals.reasonsZh : proposal.signals.reasonsEn).slice(0, 2)
    : [];

  const summaryText = proposal
    ? isZh
      ? proposal.summaryZh
      : proposal.summaryEn
    : '';

  const operationCount = proposal?.operations.length ?? 0;
  const affectedSetsCount = proposal
    ? proposal.operations.filter(
        (op) => op.kind === 'update_set' || op.kind === 'remove_set',
      ).length
    : 0;

  const completionPct =
    proposal && proposal.signals.analyzedSessionCount > 0
      ? Math.round(proposal.signals.recentCompletionRate * 100)
      : null;

  const rpeDelta = proposal?.signals.overallAvgRpeDeviation ?? null;
  const rpeDeltaText =
    rpeDelta !== null
      ? `${rpeDelta >= 0 ? '+' : ''}${rpeDelta.toFixed(1)}`
      : null;

  const scopeLabel = proposal ? getScopeLabel(proposal.scope, isZh) : null;
  const showRollback = Boolean(latestApplied && onRollback);
  const ctaLabel = isZh ? '查看并校准计划' : 'Review & Adjust Plan';
  const rollbackLabel = isRollingBack
    ? isZh
      ? '撤销中…'
      : 'Undoing…'
    : isZh
      ? '撤销上次调整'
      : 'Undo Last';

  return (
    <Card style={styles.card} padding={0}>
      <View style={styles.content}>
        {/* Header + Dual-coded readiness badge */}
        <View style={styles.headerRow}>
          <View style={styles.titleRow}>
            <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
              <Path
                d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"
                stroke={theme.textSecondary}
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
            <Text style={styles.title} numberOfLines={1}>
              {isZh ? titleZh : titleEn}
            </Text>
          </View>
          {proposal ? (
            <View
              style={[
                styles.badge,
                { backgroundColor: badge.bg, borderColor: badge.border },
              ]}
            >
              <View style={[styles.badgeDot, { backgroundColor: badge.fg }]} />
              <Text style={[styles.badgeText, { color: badge.fg }]}>
                {badge.label}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Headline & top 1-2 reasons */}
        <View style={styles.bodyBlock}>
          <Text style={styles.headline}>{headline}</Text>
          {reasons.length > 0 ? (
            <View style={styles.reasonList}>
              {reasons.map((reason, idx) => (
                <View key={`${idx}-${reason}`} style={styles.reasonRow}>
                  <View style={styles.reasonDot} />
                  <Text style={styles.reasonText}>{reason}</Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        {/* Affected scope / metrics strip */}
        {proposal ? (
          <View style={styles.summaryStrip}>
            {summaryText ? (
              <Text style={styles.summaryText}>{summaryText}</Text>
            ) : null}
            <View style={styles.metaRow}>
              {scopeLabel ? (
                <Text style={styles.metaScopeText}>{scopeLabel}</Text>
              ) : null}
              <Text style={styles.metaMetric}>
                {affectedSetsCount > 0
                  ? isZh
                    ? `· ${affectedSetsCount} 组待调整`
                    : `· ${affectedSetsCount} set(s)`
                  : isZh
                    ? `· ${operationCount} 项变更`
                    : `· ${operationCount} change(s)`}
              </Text>
              {completionPct !== null ? (
                <Text style={styles.metaMetric}>
                  {isZh ? `· 完成率 ${completionPct}%` : `· Comp ${completionPct}%`}
                </Text>
              ) : null}
              {rpeDeltaText !== null ? (
                <Text style={styles.metaMetric}>
                  {isZh ? `· RPE 偏差 ${rpeDeltaText}` : `· RPE ${rpeDeltaText}`}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Applied history notice */}
        {latestApplied ? (
          <View style={styles.appliedRow}>
            <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
              <Path
                d="M20 6L9 17l-5-5"
                stroke={theme.success}
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
            <View style={styles.appliedTextWrap}>
              <Text style={styles.appliedTitle} numberOfLines={1}>
                {isZh
                  ? `已应用 · ${getScopeLabel(latestApplied.scope, true)} (${formatAppliedDate(latestApplied.createdAt)})`
                  : `Applied · ${getScopeLabel(latestApplied.scope, false)} (${formatAppliedDate(latestApplied.createdAt)})`}
              </Text>
              {latestApplied.summaryText ? (
                <Text style={styles.appliedSummary} numberOfLines={2}>
                  {latestApplied.summaryText}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Footer actions */}
        <View style={styles.footer}>
          <Pressable
            onPress={onOpenModal}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.primaryButton,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.primaryButtonText} numberOfLines={1}>
              {ctaLabel}
            </Text>
          </Pressable>

          {showRollback ? (
            <Pressable
              onPress={onRollback}
              disabled={isRollingBack}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.secondaryButton,
                isRollingBack && styles.secondaryButtonDisabled,
                pressed && !isRollingBack && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.secondaryButtonText,
                  isRollingBack && styles.secondaryButtonTextDisabled,
                ]}
                numberOfLines={1}
              >
                {rollbackLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Card>
  );
}

export default PlanCalibrationCard;

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    card: {
      padding: 0,
    },
    content: {
      padding: spacing.lg,
      gap: spacing.md,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    titleRow: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    title: {
      flex: 1,
      fontSize: 16,
      lineHeight: 22,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    badge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.xs,
      borderWidth: StyleSheet.hairlineWidth,
      flexShrink: 0,
    },
    badgeDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
    },
    badgeText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
    },
    bodyBlock: {
      gap: spacing.xs,
    },
    headline: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    reasonList: {
      gap: spacing.xs,
      marginTop: spacing.xs,
    },
    reasonRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
    },
    reasonDot: {
      width: 6,
      height: 6,
      borderRadius: radius.full,
      backgroundColor: theme.textTertiary,
      marginTop: 7,
      flexShrink: 0,
    },
    reasonText: {
      flex: 1,
      fontSize: 13,
      lineHeight: 19,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    summaryStrip: {
      backgroundColor: theme.surfaceSecondary,
      borderRadius: radius.sm,
      padding: spacing.md,
      gap: spacing.xs,
    },
    summaryText: {
      fontSize: 13,
      lineHeight: 19,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    metaRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.xs,
    },
    metaScopeText: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    metaMetric: {
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    appliedRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      paddingTop: spacing.md,
    },
    appliedTextWrap: {
      flex: 1,
      minWidth: 0,
      gap: spacing.xs,
    },
    appliedTitle: {
      fontSize: 12,
      lineHeight: 17,
      fontWeight: '500',
      color: theme.success,
      fontVariant: ['tabular-nums'],
    },
    appliedSummary: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '400',
      color: theme.textSecondary,
    },
    footer: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      paddingTop: spacing.md,
    },
    primaryButton: {
      flexGrow: 1,
      flexBasis: 200,
      maxWidth: 560,
      minHeight: BUTTON_MIN_HEIGHT,
      borderRadius: radius.md,
      backgroundColor: theme.primary,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
    },
    primaryButtonText: {
      fontSize: 14,
      lineHeight: 20,
      fontWeight: '600',
      color: theme.primaryText,
    },
    secondaryButton: {
      minHeight: BUTTON_MIN_HEIGHT,
      borderRadius: radius.md,
      backgroundColor: theme.surfaceSecondary,
      borderWidth: 1,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.lg,
    },
    secondaryButtonDisabled: {
      backgroundColor: theme.disabledBg,
      borderColor: theme.disabledBorder,
    },
    secondaryButtonText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: theme.textSecondary,
    },
    secondaryButtonTextDisabled: {
      color: theme.disabledText,
    },
    pressed: {
      opacity: 0.84,
    },
  });
