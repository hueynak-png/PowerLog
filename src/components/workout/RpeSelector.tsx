import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useThemeColors, type ColorPalette } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';
import { radius } from '@/src/theme/radius';

const RPE_VALUES = [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10] as const;

interface RpeSelectorProps {
  value: number | null;
  onChange: (rpe: number) => void;
  required?: boolean;
}

function getRpeColor(rpe: number, theme: ColorPalette): string {
  if (rpe <= 7) return theme.rpeLow;
  if (rpe <= 8.5) return theme.rpeMedium;
  return theme.rpeHigh;
}

export function RpeSelector({ value, onChange, required }: RpeSelectorProps) {
  const { t } = useTranslation();
  const theme = useThemeColors();
  return (
    <View style={styles.container}>
      <Text style={[styles.label, { color: required ? theme.warning : theme.textSecondary }]}>
        {required ? t('rpeSelector.rpeRequired') : t('common.rpe')}
      </Text>
      <View style={styles.grid}>
        {RPE_VALUES.map((rpe) => {
          const isSelected = value === rpe;
          const rpeColor = getRpeColor(rpe, theme);
          return (
            <Pressable
              key={rpe}
              onPress={() => onChange(rpe)}
              hitSlop={4}
              accessibilityLabel={t('rpeSelector.rpeValue', { rpe })}
              style={[
                styles.chip,
                {
                  backgroundColor: isSelected ? rpeColor : theme.surfaceMuted,
                  borderColor: isSelected ? rpeColor : theme.borderLight,
                },
              ]}
            >
              <Text style={[styles.chipText, { color: isSelected ? '#FFFFFF' : theme.textPrimary }, isSelected && styles.chipTextSelected]}>
                {Number.isInteger(rpe) ? rpe : rpe.toFixed(1)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginVertical: spacing.sm },
  label: { ...typography.footnote, marginBottom: spacing.xs, fontWeight: '700' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  chip: {
    minWidth: 44,
    height: 40,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderWidth: 1,
  },
  chipText: { ...typography.subhead, fontWeight: '600', fontVariant: ['tabular-nums'] },
  chipTextSelected: { fontWeight: '700' },
});
