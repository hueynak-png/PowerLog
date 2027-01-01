import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useThemeColors } from '@/src/theme/colors';
import { radius } from '@/src/theme/radius';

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
          borderRadius: radius.full,
          borderColor: completed ? theme.success : theme.borderStrong,
          backgroundColor: completed ? theme.success : 'transparent',
        },
      ]}
    >
      {completed ? (
        <Text
          style={[
            styles.check,
            { color: theme.primaryText },
            size === 'sm' && styles.checkSm,
          ]}
        >
          ✓
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  circle: {
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  check: { fontSize: 16, fontWeight: '700' },
  checkSm: { fontSize: 12 },
});
