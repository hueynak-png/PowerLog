import React from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

const RPE_VALUES = [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10] as const;

export interface RpeSelectorProps {
  value: number | null;
  onChange: (rpe: number) => void;
  required?: boolean;
}

export function RpeSelector({ value, onChange, required }: RpeSelectorProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';

  const webChipStyle: ViewStyle | undefined = isWeb
    ? ({
        transition: reducedMotion
          ? 'none'
          : `background-color 240ms ${MOTION_EASE.smooth}, border-color 240ms ${MOTION_EASE.smooth}, transform 240ms ${MOTION_EASE.spring}`,
        cursor: 'pointer',
        userSelect: 'none',
        outlineStyle: 'none',
      } as unknown as ViewStyle)
    : undefined;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text
          style={[
            styles.label,
            { color: required && value == null ? theme.warning : theme.textTertiary },
          ]}
        >
          {required ? t('rpeSelector.rpeRequired') : t('common.rpe')}
        </Text>
        {value != null ? (
          <Text style={[styles.selectedReadout, { color: theme.primary }]}>
            {`RPE ${Number.isInteger(value) ? value : value.toFixed(1)}`}
          </Text>
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rulerContent}
        keyboardShouldPersistTaps="handled"
      >
        {RPE_VALUES.map((rpe) => {
          const isSelected = value === rpe;
          return (
            <Pressable
              key={rpe}
              onPress={() => onChange(rpe)}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={t('rpeSelector.rpeValue', { rpe })}
              style={({ pressed }) => [
                styles.chip,
                {
                  backgroundColor: isSelected ? theme.primary : theme.surfaceMuted,
                  borderColor: isSelected ? theme.primary : theme.borderLight,
                },
                webChipStyle,
                pressed && styles.chipPressed,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  { color: isSelected ? theme.primaryText : theme.textSecondary },
                  isSelected && styles.chipTextSelected,
                ]}
              >
                {Number.isInteger(rpe) ? rpe : rpe.toFixed(1)}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: spacing.xs,
    marginBottom: spacing.xs,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.xs,
  },
  label: {
    ...typography.caption,
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  selectedReadout: {
    ...typography.caption,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  rulerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xs,
    paddingRight: spacing.xs,
  },
  chip: {
    minWidth: 48,
    minHeight: 44,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderWidth: 1,
  },
  chipPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.96 }],
  },
  chipText: {
    ...typography.subhead,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  chipTextSelected: {
    fontWeight: '700',
  },
});
