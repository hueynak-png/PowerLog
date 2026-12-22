import React from 'react';
import { AccessibilityInfo, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { useThemeColors } from '@/src/theme/colors';

interface TabBarProps {
  state: { index: number; routes: ReadonlyArray<{ key: string; name: string }> };
  descriptors: Record<string, { options: { title?: string; href?: string | null } }>;
  navigation: { emit: (...args: any[]) => any; navigate: (name: string) => void };
}

/**
 * Unified 22x22 vector icons (2px-ish crisp strokes on a 22pt grid).
 * Accent color is applied when the tab is focused.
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
  const stroke = {
    stroke: color,
    strokeWidth: focused ? 2.1 : 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };

  switch (name) {
    case 'index':
      // Today — home / house with doorway
      return (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Path
            d="M3 10.1 11 3.5l8 6.6v8.4a1.4 1.4 0 0 1-1.4 1.4H4.4A1.4 1.4 0 0 1 3 18.5z"
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.18 : 0}
          />
          <Path d="M8.7 19.9v-6.1h4.6v6.1" {...stroke} />
        </Svg>
      );

    case 'program':
      // Program — stacked training blocks / clipboard lines
      return (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect
            x={3.4}
            y={3.4}
            width={15.2}
            height={4.4}
            rx={1.6}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.18 : 0}
          />
          <Rect
            x={3.4}
            y={8.9}
            width={15.2}
            height={4.4}
            rx={1.6}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.18 : 0}
          />
          <Rect
            x={3.4}
            y={14.4}
            width={9.2}
            height={4.4}
            rx={1.6}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.18 : 0}
          />
        </Svg>
      );

    case 'calendar':
      // Calendar — grid outline, top pins, date mark
      return (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect
            x={3}
            y={4.6}
            width={16}
            height={14.4}
            rx={2.6}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.1 : 0}
          />
          <Line x1={3} y1={9} x2={19} y2={9} {...stroke} />
          <Line x1={7.3} y1={2.8} x2={7.3} y2={6.2} {...stroke} />
          <Line x1={14.7} y1={2.8} x2={14.7} y2={6.2} {...stroke} />
          <Rect
            x={8.6}
            y={11.7}
            width={4.8}
            height={4.8}
            rx={1.4}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.9 : 0}
          />
        </Svg>
      );

    case 'analytics':
      // Analytics — 3-bar ascending strength chart
      return (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Rect
            x={3}
            y={12.4}
            width={4}
            height={6.6}
            rx={1.6}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.9 : 0}
          />
          <Rect
            x={9}
            y={8.4}
            width={4}
            height={10.6}
            rx={1.6}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.9 : 0}
          />
          <Rect
            x={15}
            y={3}
            width={4}
            height={16}
            rx={1.6}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.9 : 0}
          />
        </Svg>
      );

    case 'settings':
      // Settings — 3 horizontal slider tracks with knobs
      return (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Line x1={2.8} y1={6.4} x2={5.6} y2={6.4} {...stroke} />
          <Line x1={10.8} y1={6.4} x2={19.2} y2={6.4} {...stroke} />
          <Circle
            cx={8.2}
            cy={6.4}
            r={2.4}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.9 : 0}
          />

          <Line x1={2.8} y1={11} x2={11.4} y2={11} {...stroke} />
          <Line x1={16.6} y1={11} x2={19.2} y2={11} {...stroke} />
          <Circle
            cx={14}
            cy={11}
            r={2.4}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.9 : 0}
          />

          <Line x1={2.8} y1={15.6} x2={5.6} y2={15.6} {...stroke} />
          <Line x1={10.8} y1={15.6} x2={19.2} y2={15.6} {...stroke} />
          <Circle
            cx={8.2}
            cy={15.6}
            r={2.4}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.9 : 0}
          />
        </Svg>
      );

    default:
      // Fallback — crisp circle
      return (
        <Svg width={22} height={22} viewBox="0 0 22 22">
          <Circle
            cx={11}
            cy={11}
            r={7.4}
            {...stroke}
            fill={focused ? color : 'none'}
            fillOpacity={focused ? 0.18 : 0}
          />
        </Svg>
      );
  }
}

/**
 * Floating Liquid Glass tab bar.
 * - iOS 26 × Google Gemini floating capsule treatment
 * - expo-blur glass on iOS/Android, CSS backdrop-aware blur on web
 * - Opaque fallback when the OS requests reduced transparency
 * - Safe-area aware, >= 48pt tap targets, WCAG AA label contrast
 */
export function GlassTabBar({ state, descriptors, navigation }: TabBarProps) {
  const colorScheme = useColorScheme();
  const theme = useThemeColors();
  const insets = useSafeAreaInsets();
  const isDark = colorScheme === 'dark';

  const [reduceTransparency, setReduceTransparency] = React.useState(false);
  const [keyboardFocusKey, setKeyboardFocusKey] = React.useState<string | null>(null);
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
      (enabled: boolean) => setReduceTransparency(enabled)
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
  const bottomOffset = insets.bottom > 0 ? Math.max(insets.bottom - 12, 16) : 12;

  const fadeGradient = isDark
    ? 'linear-gradient(to top, rgba(8,11,20,0.88) 0%, rgba(8,11,20,0.48) 42%, rgba(8,11,20,0) 100%)'
    : 'linear-gradient(to top, rgba(243,246,252,0.88) 0%, rgba(243,246,252,0.48) 42%, rgba(243,246,252,0) 100%)';

  const activeBackground = isDark
    ? 'rgba(138, 180, 248, 0.16)'
    : 'rgba(25, 103, 210, 0.11)';

  const webCapsuleStyle =
    Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(24px) saturate(180%)',
          WebkitBackdropFilter: 'blur(24px) saturate(180%)',
          boxShadow: isDark
            ? '0 14px 36px rgba(0, 0, 0, 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
            : '0 12px 34px rgba(15, 23, 42, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.95)',
        } as any)
      : null;

  return (
    <View pointerEvents="box-none" style={[styles.root, { height: bottomOffset + 78 }]}>
      {/* Bottom scroll-edge fade so content dissolves under the floating pill */}
      <View
        pointerEvents="none"
        style={[
          styles.fadeBand,
          { height: bottomOffset + 74 },
          Platform.OS === 'web' ? ({ backgroundImage: fadeGradient } as any) : null,
        ]}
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
              backgroundColor: theme.tabBar,
              borderColor: theme.tabBarBorder,
            },
            webCapsuleStyle,
          ]}
        >
          {!reduceTransparency && Platform.OS !== 'web' ? (
            <BlurView
              intensity={70}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
          ) : null}

          <View style={styles.tabRow}>
            {visibleRoutes.map((route) => {
              const options = descriptors[route.key]?.options ?? {};
              const isFocused = focusedKey === route.key;
              const color = isFocused ? theme.primary : theme.textTertiary;
              const label = options.title ?? route.name;
              const showKeyboardFocus = Platform.OS === 'web' && keyboardFocusKey === route.key;

              const onPress = () => {
                const event = navigation.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                });

                if (!isFocused && !event.defaultPrevented) {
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
                    if (Platform.OS === 'web' && !pointerDownRef.current) {
                      setKeyboardFocusKey(route.key);
                    }
                  }}
                  onBlur={() =>
                    setKeyboardFocusKey((current) => (current === route.key ? null : current))
                  }
                  style={[
                    styles.tabItem,
                    isFocused
                      ? {
                          backgroundColor: activeBackground,
                          borderRadius: 999,
                          paddingVertical: 6,
                        }
                      : null,
                    Platform.OS === 'web'
                      ? ({ outlineStyle: 'none', outlineWidth: 0 } as any)
                      : null,
                    showKeyboardFocus
                      ? ({
                          boxShadow: `0 0 0 2px ${
                            isDark ? 'rgba(245,246,248,0.24)' : 'rgba(25,103,210,0.26)'
                          }`,
                        } as any)
                      : null,
                  ]}
                  accessibilityRole="tab"
                  accessibilityLabel={label}
                  accessibilityState={{ selected: isFocused }}
                  testID={`tab-${route.name}`}
                  {...(Platform.OS === 'web' ? { tabIndex: 0 } : {})}
                >
                  <View style={styles.iconWrapper}>
                    <TabIcon name={route.name} color={color} focused={isFocused} />
                  </View>
                  {options.title ? (
                    <Text style={[styles.label, { color }]} numberOfLines={1}>
                      {options.title}
                    </Text>
                  ) : null}
                  <View
                    style={[
                      styles.indicatorDot,
                      { backgroundColor: isFocused ? theme.accent : 'transparent' },
                    ]}
                  />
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
  },
  tabItem: {
    flex: 1,
    minHeight: 48,
    paddingVertical: 4,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
  },
  iconWrapper: {
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '700',
    marginTop: 2,
  },
  indicatorDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    marginTop: 2,
  },
});
