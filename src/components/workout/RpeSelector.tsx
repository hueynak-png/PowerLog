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
        <Text style={[styles.label, { color: required && value == null ? theme.warning : theme.textTertiary }]}>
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
              hitSlop={6}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={t('rpeSelector.rpeValue', { rpe })}
              style={({ pressed }) => [
                styles.pill,
                {
                  backgroundColor: isSelected ? theme.primary : theme.surfaceMuted,
                  borderColor: isSelected ? theme.primary : theme.borderLight,
                },
                webChipStyle,
                pressed && styles.pillPressed,
              ]}
            >
              <Text
                style={[
                  styles.pillText,
                  { color: isSelected ? theme.primaryText : theme.textSecondary },
                  isSelected && styles.pillTextSelected,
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
    marginBottom: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
    paddingHorizontal: 2,
  },
  label: {
    ...typography.caption,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  selectedReadout: {
    ...typography.caption,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  rulerContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
    paddingRight: spacing.xs,
  },
  pill: {
    minWidth: 40,
    height: 34,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderWidth: 1,
  },
  pillPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.96 }],
  },
  pillText: {
    ...typography.footnote,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  pillTextSelected: {
    fontWeight: '800',
  },
});
