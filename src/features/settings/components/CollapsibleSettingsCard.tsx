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

import { useColorScheme } from '@/components/useColorScheme';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';
import { MOTION_EASE, useReducedMotion } from '@/src/theme/motion';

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

const CHEVRON_DURATION_MS = 200;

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
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';

  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const isExpanded = expanded ?? internalExpanded;

  const [webRevealed, setWebRevealed] = useState(isExpanded);
  const chevronAnim = useRef(new Animated.Value(isExpanded ? 1 : 0)).current;
  const bodyAnim = useRef(new Animated.Value(isExpanded ? 1 : 0)).current;

  useEffect(() => {
    if (isWeb) {
      if (!isExpanded) {
        setWebRevealed(false);
        return;
      }
      if (reducedMotion || typeof requestAnimationFrame !== 'function') {
        setWebRevealed(true);
        return;
      }
      let raf1: number | null = null;
      let raf2: number | null = null;
      setWebRevealed(false);
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setWebRevealed(true);
        });
      });
      return () => {
        if (raf1 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
        if (raf2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      };
    }

    if (reducedMotion) {
      chevronAnim.setValue(isExpanded ? 1 : 0);
      bodyAnim.setValue(isExpanded ? 1 : 0);
      return;
    }

    const chevronTiming = Animated.timing(chevronAnim, {
      toValue: isExpanded ? 1 : 0,
      duration: CHEVRON_DURATION_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    chevronTiming.start();

    let bodyTiming: Animated.CompositeAnimation | null = null;
    if (isExpanded) {
      bodyAnim.setValue(0);
      bodyTiming = Animated.timing(bodyAnim, {
        toValue: 1,
        duration: CHEVRON_DURATION_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      });
      bodyTiming.start();
    }

    return () => {
      chevronTiming.stop();
      bodyTiming?.stop();
    };
  }, [bodyAnim, chevronAnim, isExpanded, isWeb, reducedMotion]);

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

  const webIslandShadow: ViewStyle | undefined = isWeb
    ? ({
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255, 255, 255, 0.065), 0 8px 24px rgba(0, 0, 0, 0.34)'
          : '0 6px 20px rgba(15, 23, 42, 0.055), 0 1px 3px rgba(15, 23, 42, 0.03)',
      } as unknown as ViewStyle)
    : undefined;

  const webChevronStyle: ViewStyle | undefined = isWeb
    ? ({
        transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
        transition: reducedMotion ? 'none' : `transform ${CHEVRON_DURATION_MS}ms ${MOTION_EASE.smooth}`,
      } as unknown as ViewStyle)
    : undefined;

  const webBodyRevealStyle: ViewStyle | undefined = isWeb
    ? ({
        opacity: webRevealed ? 1 : 0,
        transform: webRevealed ? 'translate3d(0, 0, 0)' : 'translate3d(0, -4px, 0)',
        transition: reducedMotion
          ? 'none'
          : `opacity ${CHEVRON_DURATION_MS}ms ${MOTION_EASE.smooth}, transform ${CHEVRON_DURATION_MS}ms ${MOTION_EASE.smooth}`,
      } as unknown as ViewStyle)
    : undefined;

  const nativeChevronRotate = chevronAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '90deg'],
  });

  const nativeBodyTranslateY = bodyAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-4, 0],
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
          borderColor: theme.borderLight,
          shadowColor: theme.shadow,
        },
        webIslandShadow,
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

      {isExpanded ? (
        <>
          <View style={[styles.divider, { backgroundColor: theme.divider }]} />
          {isWeb ? (
            <View style={[styles.body, webBodyRevealStyle]}>{children}</View>
          ) : (
            <Animated.View
              style={[
                styles.body,
                {
                  opacity: bodyAnim,
                  transform: [{ translateY: nativeBodyTranslateY }],
                },
              ]}
            >
              {children}
            </Animated.View>
          )}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  island: {
    borderRadius: radius.bento,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 1,
    shadowRadius: 18,
    elevation: 1,
    overflow: 'hidden',
  },
  header: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: 14,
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
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 4,
  },
  badgeText: {
    ...typography.caption,
    fontWeight: '700',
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
