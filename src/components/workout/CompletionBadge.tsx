import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useThemeColors } from '@/src/theme/colors';

interface CompletionBadgeProps {
  completed: boolean;
  size?: 'sm' | 'md';
}

export function CompletionBadge({ completed, size = 'md' }: CompletionBadgeProps) {
  const theme = useThemeColors();
  const dim = size === 'sm' ? 24 : 32;
  return (
    <View
      style={[
        styles.circle,
        {
          width: dim,
          height: dim,
          borderRadius: dim / 2,
          borderColor: completed ? theme.success : theme.borderStrong,
          backgroundColor: completed ? theme.success : 'transparent',
        },
      ]}
    >
      {completed && <Text style={[styles.check, size === 'sm' && styles.checkSm]}>✓</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  circle: {
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  checkSm: { fontSize: 12 },
});
