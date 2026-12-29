import { useEffect, useRef, useState } from 'react';
import type * as React from 'react';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { AnimatedAccordion } from '@/src/components/ui/AnimatedAccordion';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';
import { MOTION_DURATION, MOTION_EASE, useReducedMotion } from '@/src/theme/motion';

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

const CHEVRON_DURATION_MS = 380;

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
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';

  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const isExpanded = expanded ?? internalExpanded;

  const chevronAnim = useRef(new Animated.Value(isExpanded ? 1 : 0)).current;

  useEffect(() => {
    if (isWeb) {
      return;
    }

    if (reducedMotion) {
      chevronAnim.setValue(isExpanded ? 1 : 0);
      return;
    }

    const chevronTiming = Animated.timing(chevronAnim, {
      toValue: isExpanded ? 1 : 0,
      duration: CHEVRON_DURATION_MS,
      easing: Easing.bezier(0.32, 0.72, 0, 1),
      useNativeDriver: true,
    });
    chevronTiming.start();

    return () => {
      chevronTiming.stop();
    };
  }, [chevronAnim, isExpanded, isWeb, reducedMotion]);

  const handleToggle = () => {
    triggerHapticSelection();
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

  const webIslandLayout: ViewStyle | undefined = isWeb
    ? ({
        contain: 'layout style',
      } as unknown as ViewStyle)
    : undefined;

  const webChevronStyle: ViewStyle | undefined = isWeb
    ? ({
        transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
        transition: reducedMotion ? 'none' : `transform ${CHEVRON_DURATION_MS}ms ${MOTION_EASE.smooth}`,
      } as unknown as ViewStyle)
    : undefined;

  const nativeChevronRotate = chevronAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '90deg'],
  });

  const chevronSvg = (
    <Svg width={16} height={16} viewBox="0 0 24 24">
      <Path
        d="M9 6l6 6-6 6"
        stroke={theme.textTertiary}
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </Svg>
  );

  return (
    <View
      style={[
        styles.island,
        {
          backgroundColor: theme.surface,
          borderColor: theme.border,
        },
        webIslandLayout,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded: isExpanded }}
        onPress={handleToggle}
        style={({ pressed }) => [
          styles.header,
          pressed && { backgroundColor: theme.surfaceMuted },
        ]}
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
              numberOfLines={2}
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
          {isWeb ? (
            <View style={[styles.chevronWrap, webChevronStyle]}>
              {chevronSvg}
            </View>
          ) : (
            <Animated.View
              style={[
                styles.chevronWrap,
                { transform: [{ rotate: nativeChevronRotate }] },
              ]}
            >
              {chevronSvg}
            </Animated.View>
          )}
        </View>
      </Pressable>

      <AnimatedAccordion
        expanded={isExpanded}
        openDuration={MOTION_DURATION.accordionOpen}
        closeDuration={MOTION_DURATION.accordionClose}
      >
        <View style={[styles.divider, { backgroundColor: theme.divider }]} />
        <View style={styles.body}>{children}</View>
      </AnimatedAccordion>
    </View>
  );
}

const styles = StyleSheet.create({
  island: {
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    ...typography.headline,
    fontWeight: '600',
  },
  summary: {
    ...typography.footnote,
    fontWeight: '400',
    lineHeight: 18,
    marginTop: 2,
    flexShrink: 1,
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
    borderRadius: radius.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
  },
  badgeText: {
    ...typography.caption,
    fontWeight: '500',
  },
  chevronWrap: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: spacing.lg,
  },
  body: {
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
  },
});
