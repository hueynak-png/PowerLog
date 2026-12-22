import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useThemeColors } from '@/src/theme/colors';
import { typography } from '@/src/theme/typography';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';

interface TimerPillProps {
  elapsedSeconds: number;
  isRunning: boolean;
}

function formatTimer(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function TimerPill({ elapsedSeconds, isRunning }: TimerPillProps) {
  const theme = useThemeColors();
  return (
    <View
      style={[
        styles.pill,
        {
          backgroundColor: isRunning ? theme.accentSoft : theme.surfaceMuted,
          borderColor: isRunning ? theme.accentBorder : theme.borderLight,
        },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: isRunning ? theme.accent : theme.textTertiary }]} />
      <Text style={[styles.text, { color: theme.textPrimary }]}>{formatTimer(elapsedSeconds)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderWidth: 1,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { ...typography.subhead, fontWeight: '700', fontVariant: ['tabular-nums'] },
});
