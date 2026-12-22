import { useState } from 'react';
import type * as React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '@/src/components/ui';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';

export interface CollapsibleSettingsCardProps {
  title: string;
  summary?: string | null;
  badge?: string | null;
  badgeTone?: 'default' | 'primary' | 'success' | 'warning' | 'danger';
  defaultExpanded?: boolean;
  expanded?: boolean;
  onToggle?: (nextExpanded: boolean) => void;
  children: React.ReactNode;
}

export function CollapsibleSettingsCard({
  title,
  summary,
  badge,
  badgeTone = 'default',
  defaultExpanded = false,
  expanded,
  onToggle,
  children,
}: CollapsibleSettingsCardProps) {
  const theme = useThemeColors();
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const isExpanded = expanded ?? internalExpanded;

  const handleToggle = () => {
    const nextExpanded = !isExpanded;

    if (expanded === undefined) {
      setInternalExpanded(nextExpanded);
    }

    onToggle?.(nextExpanded);
  };

  const badgePalette = {
    default: {
      backgroundColor: theme.surfaceMuted,
      color: theme.textSecondary,
    },
    primary: {
      backgroundColor: theme.primarySoft,
      color: theme.primary,
    },
    success: {
      backgroundColor: theme.successSoft,
      color: theme.success,
    },
    warning: {
      backgroundColor: theme.warningSoft,
      color: theme.warning,
    },
    danger: {
      backgroundColor: theme.dangerSoft,
      color: theme.danger,
    },
  }[badgeTone];

  return (
    <Card variant="outlined">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: isExpanded }}
        onPress={handleToggle}
        style={({ pressed }) => [styles.header, pressed && styles.headerPressed]}
      >
        <View style={styles.headerLeft}>
          <Text
            style={[styles.title, { color: theme.textPrimary }]}
            numberOfLines={1}
          >
            {title}
          </Text>
          {summary ? (
            <Text
              style={[styles.summary, { color: theme.textSecondary }]}
              numberOfLines={1}
            >
              {summary}
            </Text>
          ) : null}
        </View>

        <View style={styles.headerRight}>
          {badge ? (
            <View
              style={[
                styles.badge,
                { backgroundColor: badgePalette.backgroundColor },
              ]}
            >
              <Text
                style={[styles.badgeText, { color: badgePalette.color }]}
                numberOfLines={1}
              >
                {badge}
              </Text>
            </View>
          ) : null}
          <Text style={[styles.chevron, { color: theme.textTertiary }]}>
            {isExpanded ? '▴' : '▾'}
          </Text>
        </View>
      </Pressable>

      {isExpanded ? (
        <>
          <View style={[styles.divider, { backgroundColor: theme.borderLight }]} />
          <View style={styles.body}>{children}</View>
        </>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  headerPressed: {
    opacity: 0.72,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    ...typography.headline,
  },
  summary: {
    ...typography.footnote,
    marginTop: 2,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0,
  },
  badge: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.full,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  badgeText: {
    ...typography.footnote,
    fontWeight: '600',
  },
  chevron: {
    fontSize: 14,
    lineHeight: 18,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  body: {
    gap: spacing.md,
    paddingTop: spacing.md,
  },
});
