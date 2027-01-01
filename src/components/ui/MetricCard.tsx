import React from 'react';
import { View, Text, StyleSheet, ViewStyle } from 'react-native';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';

interface MetricCardProps {
  label: string;
  value: string;
  unit?: string;
  color?: string;
  detail?: string;
  tone?: 'default' | 'success' | 'warning' | 'danger' | 'coach';
  style?: ViewStyle;
}

export function MetricCard({
  label,
  value,
  unit,
  color,
  detail,
  tone = 'default',
  style,
}: MetricCardProps) {
  const theme = useThemeColors();

  const surfaceColor =
    tone === 'success'
      ? theme.successSoft
      : tone === 'warning'
        ? theme.warningSoft
        : tone === 'danger'
          ? theme.dangerSoft
          : tone === 'coach'
            ? theme.coachSoft
            : theme.surface;

  const toneIndicatorColor =
    tone === 'success'
      ? theme.success
      : tone === 'warning'
        ? theme.warning
        : tone === 'danger'
          ? theme.danger
          : tone === 'coach'
            ? theme.coach
            : theme.primary;

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: surfaceColor, borderColor: theme.border },
        style,
      ]}
    >
      <View style={[styles.accentBar, { backgroundColor: color ?? toneIndicatorColor }]} />

      <Text style={[styles.label, { color: theme.textSecondary }]} numberOfLines={1}>
        {label}
      </Text>

      <View style={styles.valueLine}>
        <Text
          style={[
            styles.value,
            {
              color: theme.textPrimary,
              fontSize: value.length >= 6 ? 16 : 20,
            },
          ]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.72}
        >
          {value}
        </Text>
        {unit ? (
          <Text style={[styles.unit, { color: theme.textSecondary }]}>{unit}</Text>
        ) : null}
      </View>

      {detail ? (
        <Text style={[styles.detail, { color: theme.textTertiary }]} numberOfLines={2}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    borderRadius: radius.lg,
    borderWidth: 1,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    alignItems: 'flex-start',
    minWidth: 0,
    flexShrink: 1,
  },
  accentBar: {
    width: 20,
    height: 3,
    borderRadius: radius.xs,
    marginBottom: spacing.sm,
  },
  label: {
    fontSize: 12,
    fontWeight: '500',
    marginBottom: spacing.xs,
  },
  valueLine: {
    width: '100%',
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'nowrap',
  },
  value: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.6,
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    minWidth: 0,
  },
  unit: {
    fontSize: 12,
    fontWeight: '500',
    marginLeft: spacing.xs,
    flexShrink: 0,
  },
  detail: {
    fontSize: 12,
    fontWeight: '400',
    marginTop: spacing.xs,
  },
});
