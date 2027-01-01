import { createElement, useMemo } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import {
  AnimatedDialog,
  Button,
  SegmentedSlider,
  SheetHeader,
  TextField,
} from '@/src/components/ui';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import { spacing, typography } from '@/src/theme';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';

export type RescheduleScope = 'single' | 'cascade';

export interface CalendarRescheduleDialogProps {
  visible: boolean;
  onClose: () => void;
  dayLabel: string;
  originalDate: string;
  targetDate: string;
  onChangeTargetDate: (date: string) => void;
  scope: RescheduleScope;
  onChangeScope: (scope: RescheduleScope) => void;
  trainingDaysPerWeek: number;
  onConfirm: () => void;
}

const shiftDateByDays = (dateStr: string, deltaDays: number): string => {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + deltaDays);
  return formatLocalDate(d);
};

export function CalendarRescheduleDialog({
  visible,
  onClose,
  dayLabel,
  originalDate,
  targetDate,
  onChangeTargetDate,
  scope,
  onChangeScope,
  trainingDaysPerWeek,
  onConfirm,
}: CalendarRescheduleDialogProps) {
  const { t, i18n } = useTranslation();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  const quickShifts = [
    {
      label: t('calendar.shiftMinus1', { defaultValue: isZh ? '提前 1 天' : '-1 Day' }),
      delta: -1,
    },
    {
      label: t('calendar.shiftPlus1', { defaultValue: isZh ? '延后 1 天' : '+1 Day' }),
      delta: 1,
    },
    {
      label: t('calendar.shiftPlus2', { defaultValue: isZh ? '延后 2 天' : '+2 Days' }),
      delta: 2,
    },
  ];

  const scopeOptions: Array<{ value: RescheduleScope; label: string }> = [
    {
      value: 'single',
      label: t('calendar.rescheduleSingle', { defaultValue: isZh ? '仅调这一天' : 'This Day Only' }),
    },
    {
      value: 'cascade',
      label: t('calendar.rescheduleCascade', {
        defaultValue: isZh ? '联动后续课次' : 'Shift Following',
      }),
    },
  ];

  const targetDateLabel = t('calendar.targetDate', {
    defaultValue: isZh ? '目标日期' : 'Target Date',
  });

  return (
    <AnimatedDialog visible={visible} onClose={onClose} contentStyle={styles.card}>
      <SheetHeader
        title={t('calendar.rescheduleTitle', {
          defaultValue: isZh ? '调整训练日期' : 'Reschedule Workout',
        })}
        onClose={onClose}
        closeLabel={t('common.cancel')}
        testID="reschedule-dialog-header"
      />

      <View style={styles.contextBox}>
        <Text style={styles.contextTitle}>{dayLabel}</Text>
        <Text style={styles.contextMeta}>
          {t('calendar.originalDate', {
            date: originalDate,
            defaultValue: isZh ? `原定日期：${originalDate}` : `Original date: ${originalDate}`,
          })}
        </Text>
      </View>

      {originalDate ? (
        <View style={styles.quickShiftRow}>
          {quickShifts.map(({ label, delta }) => {
            const shifted = shiftDateByDays(originalDate, delta);
            const active = targetDate === shifted;
            return (
              <Pressable
                key={delta}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.quickShiftChip,
                  active && styles.quickShiftChipActive,
                  pressed && styles.pressed,
                ]}
                onPress={() => onChangeTargetDate(shifted)}
              >
                <Text
                  style={[styles.quickShiftChipText, active && styles.quickShiftChipTextActive]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {Platform.OS === 'web' ? (
        <View style={styles.fieldGroup}>
          <Text style={styles.formLabel}>{targetDateLabel}</Text>
          {createElement('input', {
            type: 'date',
            value: targetDate,
            onChange: (e: { target: { value: string } }) => onChangeTargetDate(e.target.value),
            style: {
              width: '100%',
              boxSizing: 'border-box',
              minHeight: 44,
              padding: 12,
              borderRadius: radius.md,
              border: `1px solid ${theme.borderLight}`,
              backgroundColor: theme.background,
              color: theme.textPrimary,
              fontSize: 16,
            },
          } as any)}
        </View>
      ) : (
        <TextField
          label={targetDateLabel}
          value={targetDate}
          onChangeText={onChangeTargetDate}
          placeholder="2026-07-01"
        />
      )}

      <View style={styles.fieldGroup}>
        <Text style={styles.formLabel}>
          {t('calendar.rescheduleMode', { defaultValue: isZh ? '调整方式' : 'Reschedule Mode' })}
        </Text>
        <SegmentedSlider
          testID="reschedule-scope"
          value={scope}
          onChange={onChangeScope}
          options={scopeOptions}
        />
      </View>

      <Text style={styles.scopeHint}>
        {scope === 'single'
          ? t('calendar.rescheduleSingleHint', {
              defaultValue: isZh
                ? '只修改本课次日期，其余训练日保持原排期不变。'
                : 'Updates only this session date. Other scheduled sessions remain unchanged.',
            })
          : t('calendar.rescheduleCascadeHint', {
              days: trainingDaysPerWeek,
              defaultValue: isZh
                ? `按每周 ${trainingDaysPerWeek} 练节奏，自动重排本课次及后续未完成训练。`
                : `Automatically shifts this session and all remaining incomplete workouts at ${trainingDaysPerWeek} days/week.`,
            })}
      </Text>

      <Button
        title={t('calendar.confirmReschedule', {
          defaultValue: isZh ? '确认调期' : 'Confirm Reschedule',
        })}
        onPress={onConfirm}
        fullWidth
      />
    </AnimatedDialog>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    card: {
      padding: spacing.lg,
      gap: spacing.md,
    },
    contextBox: {
      backgroundColor: theme.primarySoft,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.primaryBorder,
      padding: spacing.sm + 2,
      gap: 2,
    },
    contextTitle: {
      ...typography.callout,
      color: theme.textPrimary,
      fontWeight: '600',
    },
    contextMeta: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    quickShiftRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
    },
    quickShiftChip: {
      minHeight: 44,
      paddingHorizontal: spacing.md,
      borderRadius: radius.sm,
      backgroundColor: theme.primarySoft,
      borderWidth: 1,
      borderColor: 'transparent',
      alignItems: 'center',
      justifyContent: 'center',
    },
    quickShiftChipActive: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    quickShiftChipText: {
      ...typography.footnote,
      color: theme.primary,
      fontWeight: '500',
    },
    quickShiftChipTextActive: {
      color: theme.primaryText,
      fontWeight: '600',
    },
    fieldGroup: {
      gap: spacing.xs,
    },
    formLabel: {
      ...typography.footnote,
      color: theme.textSecondary,
      fontWeight: '500',
    },
    scopeHint: {
      ...typography.footnote,
      fontWeight: '400',
      color: theme.textSecondary,
      lineHeight: 18,
    },
    pressed: {
      opacity: 0.82,
      transform: [{ scale: 0.98 }],
    },
  });
