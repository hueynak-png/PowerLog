import React from 'react';
import {
  AccessibilityInfo,
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { BlurView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_DURATION, MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { ActiveWorkoutMiniBar } from './ActiveWorkoutMiniBar';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';

interface TabBarProps {
  state: { index: number; routes: ReadonlyArray<{ key: string; name: string }> };
  descriptors: Record<string, { options: { title?: string; href?: string | null } }>;
  navigation: { emit: (...args: any[]) => any; navigate: (name: string) => void };
}

const GEAR_OUTLINE_PATH =
  'M9.6 4.7 9.85 2.75 Q11 2.45 12.15 2.75 L12.4 4.7 14.1 5.4 15.9 4.4 Q16.95 5.05 17.6 6.1 L16.6 7.9 17.3 9.6 19.25 9.85 Q19.55 11 19.25 12.15 L17.3 12.4 16.6 14.1 17.6 15.9 Q16.95 16.95 15.9 17.6 L14.1 16.6 12.4 17.3 12.15 19.25 Q11 19.55 9.85 19.25 L9.6 17.3 7.9 16.6 6.1 17.6 Q5.05 16.95 4.4 15.9 L5.4 14.1 4.7 12.4 2.75 12.15 Q2.45 11 2.75 9.85 L4.7 9.6 5.4 7.9 4.4 6.1 Q5.05 5.05 6.1 4.4 L7.9 5.4 Z';

const GEAR_FILLED_PATH = `${GEAR_OUTLINE_PATH} M11 7.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 1 0 0-6.4Z`;

/**
 * Apple HIG dual-state 22x22 vector icons:
 * - Unfocused: crisp 1.85px stroke outline
 * - Focused: solid filled silhouette with clean negative-space cutouts
 */
function TabIcon({
  name,
  color,
  focused,
}: {
  name: string;
  color: string;
  focused: boolean;
}) {
  const outline = {
    stroke: color,
    strokeWidth: 1.85,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };

  switch (name) {
    case 'index':
      // Today / Home — house outline vs solid filled house with doorway cutout
      return focused ? (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Path
            d="M10.35 3.1a1 1 0 0 1 1.3 0l7.5 6.45a.95.95 0 0 1-.62 1.67h-.83v6.68a1.6 1.6 0 0 1-1.6 1.6h-2.8v-5.3a1.3 1.3 0 0 0-1.3-1.3h-2a1.3 1.3 0 0 0-1.3 1.3v5.3H5.9a1.6 1.6 0 0 1-1.6-1.6v-6.68h-.83a.95.95 0 0 1-.62-1.67l7.5-6.45Z"
            fill={color}
          />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Path
            d="M3.2 10.2 11 3.4l7.8 6.8v7.6a1.6 1.6 0 0 1-1.6 1.6H4.8a1.6 1.6 0 0 1-1.6-1.6v-7.6Z"
            {...outline}
          />
          <Path d="M8.6 19.4v-5.2a1.4 1.4 0 0 1 1.4-1.4h2a1.4 1.4 0 0 1 1.4 1.4v5.2" {...outline} />
        </Svg>
      );

    case 'program':
      // Program — structured training clipboard outline vs solid filled with negative-space rows
      return focused ? (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect x={7.5} y={2.0} width={7} height={2.5} rx={1.25} fill={color} />
          <Path
            d="M5.9 5.1h10.2a2.3 2.3 0 0 1 2.3 2.3v10a2.3 2.3 0 0 1-2.3 2.3H5.9a2.3 2.3 0 0 1-2.3-2.3v-10a2.3 2.3 0 0 1 2.3-2.3ZM7.8 8.9a.8.8 0 1 0 0 1.6h6.4a.8.8 0 1 0 0-1.6H7.8Zm0 3.2a.8.8 0 1 0 0 1.6h6.4a.8.8 0 1 0 0-1.6H7.8Zm0 3.2a.8.8 0 1 0 0 1.6h3.9a.8.8 0 1 0 0-1.6H7.8Z"
            fill={color}
            fillRule="evenodd"
          />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Path
            d="M7.7 4.2H5.8a2 2 0 0 0-2 2v11.2a2 2 0 0 0 2 2h10.4a2 2 0 0 0 2-2V6.2a2 2 0 0 0-2-2h-1.9"
            {...outline}
          />
          <Rect x={7.7} y={2.4} width={6.6} height={3.2} rx={1.4} {...outline} />
          <Line x1={7.3} y1={9.6} x2={14.7} y2={9.6} {...outline} />
          <Line x1={7.3} y1={12.8} x2={14.7} y2={12.8} {...outline} />
          <Line x1={7.3} y1={16.0} x2={12.1} y2={16.0} {...outline} />
        </Svg>
      );

    case 'calendar':
      // Calendar — grid outline vs solid filled calendar with header slot & date badge cutouts
      return focused ? (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect x={6.4} y={2.2} width={1.9} height={3.5} rx={0.95} fill={color} />
          <Rect x={13.7} y={2.2} width={1.9} height={3.5} rx={0.95} fill={color} />
          <Path
            d="M5.7 4.6h10.6a2.8 2.8 0 0 1 2.8 2.8v9.2a2.8 2.8 0 0 1-2.8 2.8H5.7a2.8 2.8 0 0 1-2.8-2.8V7.4a2.8 2.8 0 0 1 2.8-2.8Zm-.25 3.8a.65.65 0 1 0 0 1.3h11.1a.65.65 0 1 0 0-1.3H5.45Zm4.45 3.2a1.2 1.2 0 0 0-1.2 1.2v2.2a1.2 1.2 0 0 0 1.2 1.2h2.2a1.2 1.2 0 0 0 1.2-1.2v-2.2a1.2 1.2 0 0 0-1.2-1.2H9.9Z"
            fill={color}
            fillRule="evenodd"
          />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect x={3.1} y={4.7} width={15.8} height={14.4} rx={2.6} {...outline} />
          <Line x1={3.1} y1={9.0} x2={18.9} y2={9.0} {...outline} />
          <Line x1={7.3} y1={2.7} x2={7.3} y2={5.9} {...outline} />
          <Line x1={14.7} y1={2.7} x2={14.7} y2={5.9} {...outline} />
          <Rect x={8.8} y={11.7} width={4.4} height={4.4} rx={1.1} {...outline} />
        </Svg>
      );

    case 'analytics':
      // Analytics — 3-bar ascending strength chart outline vs solid filled bars
      return focused ? (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect x={2.8} y={11.8} width={4.6} height={7.6} rx={1.6} fill={color} />
          <Rect x={8.7} y={7.6} width={4.6} height={11.8} rx={1.6} fill={color} />
          <Rect x={14.6} y={2.8} width={4.6} height={16.6} rx={1.6} fill={color} />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect x={3.2} y={12.4} width={4.1} height={6.8} rx={1.4} {...outline} />
          <Rect x={8.95} y={8.2} width={4.1} height={11.0} rx={1.4} {...outline} />
          <Rect x={14.7} y={3.2} width={4.1} height={16.0} rx={1.4} {...outline} />
        </Svg>
      );

    case 'settings':
      // Settings — Apple HIG gear outline vs solid filled gear with circular center cutout
      return focused ? (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Path d={GEAR_FILLED_PATH} fill={color} fillRule="evenodd" />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Path d={GEAR_OUTLINE_PATH} {...outline} />
          <Circle cx={11} cy={11} r={2.8} {...outline} />
        </Svg>
      );

    default:
      // Fallback — crisp circle outline vs filled circle
      return focused ? (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Circle cx={11} cy={11} r={7.6} fill={color} />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Circle cx={11} cy={11} r={7.4} {...outline} />
        </Svg>
      );
  }
}

/**
 * Floating Liquid Glass tab bar (exclusive functional glass layer per Apple HIG).
 * - expo-blur glass on iOS/Android, CSS backdrop-aware blur on web
 * - Smooth sliding active capsule behind tabs
 * - Opaque fallback when the OS requests reduced transparency
 * - Safe-area aware, >= 48pt tap targets, WCAG AA label contrast
 */
export function GlassTabBar({ state, descriptors, navigation }: TabBarProps) {
  const colorScheme = useColorScheme();
  const theme = useThemeColors();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const isDark = colorScheme === 'dark';
  const isWeb = Platform.OS === 'web';
  const hasActiveWorkout = useActiveWorkoutStore((s) =>
    Boolean(s.isActive && s.session && !s.session.endedAt),
  );

  const [reduceTransparency, setReduceTransparency] = React.useState(false);
  const [keyboardFocusKey, setKeyboardFocusKey] = React.useState<string | null>(null);
  const [tabRowWidth, setTabRowWidth] = React.useState(0);
  const pointerDownRef = React.useRef(false);

  React.useEffect(() => {
    if (Platform.OS === 'web') {
      const win = typeof window !== 'undefined' ? (window as any) : null;
      const mq = win?.matchMedia?.('(prefers-reduced-transparency: reduce)');
      if (!mq) {
        return;
      }
      setReduceTransparency(!!mq.matches);
      const onChange = (event: any) => setReduceTransparency(!!event.matches);
      if (mq.addEventListener) {
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
      }
      if (mq.addListener) {
        mq.addListener(onChange);
        return () => mq.removeListener(onChange);
      }
      return;
    }

    let cancelled = false;
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((enabled) => {
        if (!cancelled) {
          setReduceTransparency(enabled);
        }
      })
      .catch(() => {});

    const subscription = AccessibilityInfo.addEventListener(
      'reduceTransparencyChanged',
      (enabled: boolean) => setReduceTransparency(enabled),
    );

    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  // Hide non-tab routes without ever shifting the focused index.
  const visibleRoutes = state.routes.filter((route) => {
    const options = descriptors[route.key]?.options;
    if (options?.href === null) {
      return false;
    }
    if (route.name === 'workout') {
      return false;
    }
    return true;
  });

  const focusedKey = state.routes[state.index]?.key;
  const tabCount = Math.max(visibleRoutes.length, 1);
  const foundActiveIndex = visibleRoutes.findIndex((route) => route.key === focusedKey);
  const activeIndex = foundActiveIndex >= 0 ? foundActiveIndex : 0;

  const nativeSlideAnim = React.useRef(new Animated.Value(activeIndex)).current;

  React.useEffect(() => {
    if (isWeb) {
      return;
    }
    if (reducedMotion) {
      nativeSlideAnim.setValue(activeIndex);
      return;
    }
    const anim = Animated.spring(nativeSlideAnim, {
      toValue: activeIndex,
      useNativeDriver: true,
      damping: 20,
      stiffness: 240,
      mass: 0.85,
    });
    anim.start();
    return () => anim.stop();
  }, [activeIndex, isWeb, nativeSlideAnim, reducedMotion]);

  const handleTabRowLayout = React.useCallback((event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.width;
    if (measured > 0) {
      setTabRowWidth(measured);
    }
  }, []);

  const bottomOffset = insets.bottom > 0 ? Math.max(insets.bottom - 12, 16) : 12;

  const fadeGradient = isDark
    ? 'linear-gradient(to top, rgba(8,10,15,0.90) 0%, rgba(8,10,15,0.50) 42%, rgba(8,10,15,0) 100%)'
    : 'linear-gradient(to top, rgba(245,246,250,0.90) 0%, rgba(245,246,250,0.50) 42%, rgba(245,246,250,0) 100%)';

  const activeBackground = isDark
    ? 'rgba(96, 165, 250, 0.16)'
    : 'rgba(29, 78, 216, 0.10)';

  const glassSurfaceBg = reduceTransparency ? theme.surface : theme.tabBar;

  const webCapsuleStyle = isWeb
    ? ({
        ...(reduceTransparency
          ? {}
          : {
              backdropFilter: 'blur(24px) saturate(180%)',
              WebkitBackdropFilter: 'blur(24px) saturate(180%)',
            }),
        boxShadow: isDark
          ? '0 14px 36px rgba(0, 0, 0, 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
          : '0 12px 34px rgba(15, 23, 42, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.95)',
      } as any)
    : null;

  const tabSlotWidth = tabRowWidth > 0 ? tabRowWidth / tabCount : 0;

  return (
    <View
      pointerEvents="box-none"
      style={[styles.root, { height: bottomOffset + (hasActiveWorkout ? 138 : 78) }]}
    >
      {/* Bottom scroll-edge fade so content dissolves under the floating pill */}
      <View
        pointerEvents="none"
        style={[
          styles.fadeBand,
          { height: bottomOffset + 74 },
          isWeb ? ({ backgroundImage: fadeGradient } as any) : null,
        ]}
      />

      <ActiveWorkoutMiniBar
        bottomOffset={bottomOffset + 74}
        reduceTransparency={reduceTransparency}
      />

      <View
        pointerEvents="box-none"
        style={[
          styles.shadowWrapper,
          {
            bottom: bottomOffset,
            shadowColor: isDark ? '#000000' : '#0B1020',
            shadowOpacity: isDark ? 0.42 : 0.14,
          },
        ]}
      >
        <View
          style={[
            styles.glass,
            {
              backgroundColor: glassSurfaceBg,
              borderColor: theme.tabBarBorder,
            },
            webCapsuleStyle,
          ]}
        >
          {!reduceTransparency && !isWeb ? (
            <BlurView
              intensity={70}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
          ) : null}

          <View style={styles.tabRow} onLayout={handleTabRowLayout}>
            {/* Sliding active pill capsule behind the tabs */}
            {isWeb ? (
              <View
                pointerEvents="none"
                style={[
                  styles.activePill,
                  {
                    backgroundColor: activeBackground,
                    width: `${100 / tabCount}%`,
                    transform: `translate3d(${activeIndex * 100}%, 0, 0)`,
                    transition: reducedMotion
                      ? 'none'
                      : `transform ${MOTION_DURATION.sheet}ms ${MOTION_EASE.spring}`,
                  } as any,
                ]}
              />
            ) : tabSlotWidth > 0 ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.activePill,
                  {
                    backgroundColor: activeBackground,
                    width: tabSlotWidth,
                    transform: [
                      {
                        translateX: nativeSlideAnim.interpolate({
                          inputRange: [0, Math.max(tabCount - 1, 1)],
                          outputRange: [0, tabSlotWidth * Math.max(tabCount - 1, 1)],
                        }),
                      },
                    ],
                  },
                ]}
              />
            ) : null}

            {visibleRoutes.map((route) => {
              const options = descriptors[route.key]?.options ?? {};
              const isFocused = focusedKey === route.key;
              const color = isFocused ? theme.primary : theme.textTertiary;
              const label = options.title ?? route.name;
              const showKeyboardFocus = isWeb && keyboardFocusKey === route.key;

              const onPress = () => {
                const event = navigation.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                });

                if (!isFocused && !event.defaultPrevented) {
                  triggerHapticSelection();
                  navigation.navigate(route.name);
                }
              };

              return (
                <Pressable
                  key={route.key}
                  onPress={onPress}
                  onPressIn={() => {
                    pointerDownRef.current = true;
                    setKeyboardFocusKey((current) => (current === route.key ? null : current));
                  }}
                  onPressOut={() => {
                    pointerDownRef.current = false;
                  }}
                  onFocus={() => {
                    if (isWeb && !pointerDownRef.current) {
                      setKeyboardFocusKey(route.key);
                    }
                  }}
                  onBlur={() =>
                    setKeyboardFocusKey((current) => (current === route.key ? null : current))
                  }
                  style={({ pressed }) => [
                    styles.tabItem,
                    isWeb
                      ? ({
                          outlineStyle: 'none',
                          outlineWidth: 0,
                          cursor: 'pointer',
                          transition: reducedMotion
                            ? 'none'
                            : `transform ${MOTION_DURATION.press}ms ${MOTION_EASE.spring}, opacity ${MOTION_DURATION.press}ms ease`,
                        } as any)
                      : null,
                    pressed ? styles.tabItemPressed : null,
                    showKeyboardFocus
                      ? ({
                          boxShadow: `0 0 0 2px ${
                            isDark ? 'rgba(245,246,248,0.24)' : 'rgba(29,78,216,0.26)'
                          }`,
                        } as any)
                      : null,
                  ]}
                  accessibilityRole="tab"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: isFocused }}
                  testID={`tab-${route.name}`}
                  {...(isWeb ? { tabIndex: 0 } : {})}
                >
                  <View
                    style={[
                      styles.iconWrapper,
                      isWeb
                        ? ({
                            transform: isFocused && !reducedMotion ? 'scale(1.08)' : 'scale(1)',
                            transition: reducedMotion
                              ? 'none'
                              : `transform 240ms ${MOTION_EASE.spring}`,
                          } as any)
                        : isFocused && !reducedMotion
                          ? { transform: [{ scale: 1.08 }] }
                          : null,
                    ]}
                  >
                    <TabIcon name={route.name} color={color} focused={isFocused} />
                  </View>
                  {options.title ? (
                    <Text style={[styles.label, { color }]} numberOfLines={1}>
                      {options.title}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  fadeBand: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  shadowWrapper: {
    position: 'absolute',
    left: 16,
    right: 16,
    borderRadius: 999,
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 18,
    elevation: 6,
  },
  glass: {
    borderRadius: 999,
    height: 64,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderWidth: 1,
    overflow: 'hidden',
  },
  tabRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'stretch',
    position: 'relative',
  },
  activePill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRadius: 999,
  },
  tabItem: {
    flex: 1,
    minHeight: 48,
    paddingVertical: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    zIndex: 1,
  },
  tabItemPressed: {
    opacity: 0.78,
    transform: [{ scale: 0.95 }],
  },
  iconWrapper: {
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 12,
    lineHeight: 14,
    fontWeight: '700',
    marginTop: 3,
  },
});
