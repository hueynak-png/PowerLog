import React from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useThemeColors } from '@/src/theme/colors';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

interface SectionHeaderProps {
  title: string;
  eyebrow?: string;
  subtitle?: string;
  action?: { text: string; onPress: () => void };
  trailing?: React.ReactNode;
}

export function SectionHeader({ title, eyebrow, subtitle, action, trailing }: SectionHeaderProps) {
  const theme = useThemeColors();
  const styles = createStyles(theme);

  return (
    <View style={styles.container}>
      <View style={styles.copy}>
        {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
        <Text style={styles.title}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      <View style={styles.actions}>
        {trailing}
        {action && (
          <Pressable
            onPress={action.onPress}
            accessibilityRole="button"
            style={styles.actionButton}
          >
            <Text style={styles.action}>{action.text}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function createStyles(theme: ReturnType<typeof useThemeColors>) {
  return StyleSheet.create({
    container: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: 0,
      paddingTop: spacing.md,
      paddingBottom: spacing.xs,
    },
    copy: { flex: 1, paddingRight: spacing.md },
    eyebrow: { ...typography.overline, color: theme.textSecondary, marginBottom: 2 },
    title: {
      fontSize: 18,
      lineHeight: 24,
      fontWeight: '600',
      letterSpacing: -0.2,
      color: theme.textPrimary,
    },
    subtitle: { ...typography.footnote, color: theme.textSecondary, marginTop: 2, lineHeight: 18 },
    actionButton: {
      minHeight: 44,
      justifyContent: 'center',
      paddingLeft: spacing.sm,
    },
    action: {
      ...typography.subhead,
      color: theme.primary,
      fontWeight: '600',
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
  });
}
