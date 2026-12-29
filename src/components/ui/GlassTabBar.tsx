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
import { useColorScheme } from '@/components/useColorScheme';
import { triggerHapticSelection } from '@/src/lib/haptics';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_DURATION, MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { ActiveWorkoutMiniBar } from './ActiveWorkoutMiniBar';
import { NavIcon } from './NavIcons';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';

interface TabBarProps {
  state: { index: number; routes: ReadonlyArray<{ key: string; name: string }> };
  descriptors: Record<string, { options: { title?: string; href?: string | null } }>;
  navigation: { emit: (...args: any[]) => any; navigate: (name: string) => void };
}

/**
 * Floating Liquid Glass tab bar (exclusive functional glass layer per Apple HIG).
 * - expo-blur glass on iOS/Android, CSS backdrop-aware blur on web
 * - Smooth sliding active capsule behind tabs (own compositor layer, zero-overshoot curve)
 * - Backdrop blur decoupled from the sliding pill for 120Hz ProMotion smoothness
 * - Optimistic pill launch + concurrent navigation transition
 * - Opaque fallback when the OS requests reduced transparency
 * - Safe-area aware, >= 48pt tap targets, WCAG AA label contrast
 * - iOS 26 style 1:1 finger-draggable Liquid Glass selection capsule on web
 */
export const GlassTabBar = React.memo(function GlassTabBar({
  state,
  descriptors,
  navigation,
}: TabBarProps) {
  const colorScheme = useColorScheme();
  const theme = useThemeColors();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const { isTablet } = useResponsiveLayout();
  const isDark = colorScheme === 'dark';
  const isWeb = Platform.OS === 'web';
  const hasActiveWorkout = useActiveWorkoutStore((s) =>
    Boolean(s.isActive && s.session && !s.session.endedAt),
  );

  const currentRouteName = state.routes[state.index]?.name ?? '';
  const hideMiniBarOnRoute = currentRouteName === 'index' || currentRouteName === 'workout';
  const showMiniBar = hasActiveWorkout && !hideMiniBarOnRoute;

  const [reduceTransparency, setReduceTransparency] = React.useState(false);
  const [keyboardFocusKey, setKeyboardFocusKey] = React.useState<string | null>(null);
  const [tabRowWidth, setTabRowWidth] = React.useState(0);
  const [optimisticIndex, setOptimisticIndex] = React.useState<number | null>(null);
  const lastInputWasKeyboardRef = React.useRef(false);

  // --- Liquid Glass draggable & tap-gliding capsule state (web) ---
  const [isDraggingPill, setIsDraggingPill] = React.useState(false);
  const [isGlidingPill, setIsGlidingPill] = React.useState(false);
  const [dragHoverIndex, setDragHoverIndex] = React.useState<number | null>(null);
  const glideTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveTransformRef = React.useRef<string | null>(null);
  const suppressNextClickRef = React.useRef(false);
  const dragMetaRef = React.useRef({
    active: false,
    engaged: false,
    pointerId: -1,
    startClientX: 0,
    lastClientX: 0,
    rowLeft: 0,
    slotW: 0,
    grabOffset: 0,
    hoverIdx: 0,
  });
  const tabRowRef = React.useRef<View | null>(null);
  const pillRef = React.useRef<View | null>(null);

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
    if (route.name === 'workout' || route.name === 'settings') {
      return false;
    }
    return true;
  });

  const focusedKey = state.routes[state.index]?.key;
  const tabCount = Math.max(visibleRoutes.length, 1);
  const foundActiveIndex = visibleRoutes.findIndex((route) => route.key === focusedKey);
  const activeIndex = foundActiveIndex >= 0 ? foundActiveIndex : 0;
  const hasVisibleActiveTab =
    dragHoverIndex !== null || optimisticIndex !== null || foundActiveIndex >= 0;

  // Keep latest navigation/routes in refs so window drag listeners stay stable while
  // switching tabs live mid-drag.
  const visibleRoutesRef = React.useRef(visibleRoutes);
  visibleRoutesRef.current = visibleRoutes;
  const focusedKeyRef = React.useRef(focusedKey);
  focusedKeyRef.current = focusedKey;
  const navigationRef = React.useRef(navigation);
  navigationRef.current = navigation;

  React.useEffect(() => {
    return () => {
      if (glideTimerRef.current) {
        clearTimeout(glideTimerRef.current);
      }
    };
  }, []);

  // Track whether the most recent user interaction was keyboard vs pointer/touch so
  // iOS Safari's delayed post-tap `focus` event never draws a keyboard focus ring.
  React.useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        lastInputWasKeyboardRef.current = true;
      }
    };
    const onPointerInput = () => {
      lastInputWasKeyboardRef.current = false;
      setKeyboardFocusKey(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerInput, true);
    window.addEventListener('touchstart', onPointerInput, { capture: true, passive: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerInput, true);
      window.removeEventListener('touchstart', onPointerInput, true);
    };
  }, [isWeb]);

  // Clear the optimistic pill position as soon as navigation settles.
  React.useEffect(() => {
    setOptimisticIndex(null);
  }, [focusedKey]);

  const displayIndex = dragHoverIndex ?? optimisticIndex ?? activeIndex;

  const nativeSlideAnim = React.useRef(new Animated.Value(displayIndex)).current;

  React.useEffect(() => {
    if (isWeb) {
      return;
    }
    if (reducedMotion) {
      nativeSlideAnim.setValue(displayIndex);
      return;
    }
    const anim = Animated.spring(nativeSlideAnim, {
      toValue: displayIndex,
      useNativeDriver: true,
      damping: 20,
      stiffness: 240,
      mass: 0.85,
    });
    anim.start();
    return () => anim.stop();
  }, [displayIndex, isWeb, nativeSlideAnim, reducedMotion]);

  const handleTabRowLayout = React.useCallback((event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.width;
    if (measured > 0) {
      setTabRowWidth(measured);
    }
  }, []);

  // --- Web pointer drag handlers (1:1 finger tracking, zero React re-renders per move) ---
  const handlePointerDown = React.useCallback(
    (e: any) => {
      if (!isWeb) {
        return;
      }
      if (!(e.button === 0 || e.pointerType !== 'mouse')) {
        return;
      }
      const rect = (tabRowRef.current as unknown as HTMLElement | null)?.getBoundingClientRect();
      if (!rect || rect.width <= 0) {
        return;
      }
      const slotW = rect.width / tabCount;
      const currentVisualIdx = optimisticIndex ?? activeIndex;
      const pointerInRow = e.clientX - rect.left;
      const tappedSlot = Math.max(0, Math.min(tabCount - 1, Math.floor(pointerInRow / slotW)));
      const startedOnActive = tappedSlot === currentVisualIdx;
      const grabOffset = startedOnActive ? pointerInRow - currentVisualIdx * slotW : slotW / 2;
      dragMetaRef.current = {
        active: true,
        engaged: false,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        lastClientX: e.clientX,
        rowLeft: rect.left,
        slotW,
        grabOffset,
        hoverIdx: currentVisualIdx,
      };
    },
    [isWeb, tabCount, optimisticIndex, activeIndex],
  );

  const handlePointerMove = React.useCallback(
    (e: any) => {
      const meta = dragMetaRef.current;
      if (!meta.active || e.pointerId !== meta.pointerId) {
        return;
      }

      if (!meta.engaged) {
        // Wait until the gesture is clearly a drag so normal taps remain instant taps.
        if (Math.abs(e.clientX - meta.startClientX) < 6) {
          return;
        }
        meta.engaged = true;
        suppressNextClickRef.current = true;
        try {
          (e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
        } catch {}
        if (glideTimerRef.current) {
          clearTimeout(glideTimerRef.current);
          glideTimerRef.current = null;
        }
        setIsGlidingPill(false);
        setIsDraggingPill(true);
        triggerHapticSelection();
        const pillEl = pillRef.current as unknown as HTMLElement | null;
        if (pillEl) {
          pillEl.style.transition = 'none';
        }
      }

      // Apple edge rubber-band clamping (±5px max cushion so overflow: hidden never clips).
      const maxX = (tabCount - 1) * meta.slotW;
      const rawX = e.clientX - meta.rowLeft - meta.grabOffset;
      let visualX = rawX;
      if (rawX < 0) {
        visualX = Math.max(-5, rawX * 0.22);
      } else if (rawX > maxX) {
        visualX = Math.min(maxX + 5, maxX + (rawX - maxX) * 0.22);
      }

      // Subtle velocity-based Liquid Glass micro-stretch.
      const dx = Math.max(-18, Math.min(18, e.clientX - meta.lastClientX));
      meta.lastClientX = e.clientX;
      const scaleX = reducedMotion ? 1 : 1.04 + Math.min(Math.abs(dx) * 0.0035, 0.055);
      const scaleY = reducedMotion ? 1 : 1.06 - Math.min(Math.abs(dx) * 0.0018, 0.025);
      const nextTransform = `translate3d(${visualX.toFixed(2)}px, 0, 0) scale(${scaleX.toFixed(3)}, ${scaleY.toFixed(3)})`;
      liveTransformRef.current = nextTransform;

      // Directly mutate the DOM for 0-lag 120Hz tracking (no React re-render).
      const pillEl = pillRef.current as unknown as HTMLElement | null;
      if (pillEl) {
        pillEl.style.transition = 'none';
        pillEl.style.transform = nextTransform;
      }

      // Per-slot detent feedback + live icon highlight + instant interruptible tab switch
      // while hovering mid-drag (before releasing the finger).
      const nextHover = Math.max(0, Math.min(tabCount - 1, Math.round(rawX / meta.slotW)));
      if (nextHover !== meta.hoverIdx) {
        meta.hoverIdx = nextHover;
        triggerHapticSelection();
        setDragHoverIndex(nextHover);

        const nextRoute = visibleRoutesRef.current[nextHover];
        if (nextRoute && nextRoute.key !== focusedKeyRef.current) {
          const nav = navigationRef.current;
          const event = nav.emit({
            type: 'tabPress',
            target: nextRoute.key,
            canPreventDefault: true,
          });
          if (!event.defaultPrevented) {
            React.startTransition(() => {
              nav.navigate(nextRoute.name);
            });
          }
        }
      }
    },
    [tabCount, reducedMotion],
  );

  const finishDrag = React.useCallback(
    (e: any, cancelled = false) => {
      const meta = dragMetaRef.current;
      if (!meta.active) {
        return;
      }
      const wasEngaged = meta.engaged;
      // Compute final slot from release coordinates when available (catches fast flicks),
      // and ALWAYS commit the user's dragged tab even if iOS fired pointercancel near the
      // bottom home indicator once a drag was engaged.
      let targetIdx = meta.hoverIdx;
      if (wasEngaged && !cancelled && e && typeof e.clientX === 'number' && e.clientX > 0 && meta.slotW > 0) {
        const finalRawX = e.clientX - meta.rowLeft - meta.grabOffset;
        targetIdx = Math.max(0, Math.min(tabCount - 1, Math.round(finalRawX / meta.slotW)));
      } else if (cancelled && !wasEngaged) {
        targetIdx = activeIndex;
      }
      meta.active = false;
      meta.engaged = false;
      try {
        (e?.currentTarget as HTMLElement | null)?.releasePointerCapture?.(meta.pointerId);
      } catch {}
      if (!wasEngaged) {
        // Never engaged: let the normal Pressable onPress handle the tap cleanly.
        return;
      }

      liveTransformRef.current = null;

      const pillEl = pillRef.current as unknown as HTMLElement | null;
      if (pillEl) {
        pillEl.style.transition = reducedMotion
          ? 'none'
          : `transform 360ms ${MOTION_EASE.smooth}, box-shadow 260ms ${MOTION_EASE.smooth}, background-color 260ms ${MOTION_EASE.smooth}`;
        pillEl.style.transform = `translate3d(${(targetIdx * meta.slotW).toFixed(2)}px, 0, 0) scale(1, 1)`;
      }

      setIsDraggingPill(false);
      setDragHoverIndex(null);
      setOptimisticIndex(targetIdx);

      const targetRoute = visibleRoutes[targetIdx];
      if (targetRoute && targetRoute.key !== focusedKey) {
        const event = navigation.emit({
          type: 'tabPress',
          target: targetRoute.key,
          canPreventDefault: true,
        });
        if (!event.defaultPrevented) {
          navigation.navigate(targetRoute.name);
        }
      }

      // Ignore the trailing synthetic click right after pointerup; later taps work immediately.
      setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 80);
    },
    [activeIndex, tabCount, reducedMotion, visibleRoutes, focusedKey, navigation],
  );

  // Window-level pointer tracking + non-passive touchmove guard so iOS Safari never
  // hijacks horizontal Dock scrubbing into scroll or fires pointercancel mid-drag.
  React.useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return;
    const onMove = (e: PointerEvent) => handlePointerMove(e);
    const onUp = (e: PointerEvent) => finishDrag(e, false);
    const onCancel = (e: PointerEvent) => finishDrag(e, true);
    const onTouchMove = (e: TouchEvent) => {
      if (dragMetaRef.current.active && e.cancelable) {
        e.preventDefault();
      }
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    const rowEl = tabRowRef.current as unknown as HTMLElement | null;
    rowEl?.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      rowEl?.removeEventListener('touchmove', onTouchMove);
    };
  }, [isWeb, handlePointerMove, finishDrag]);

  const bottomOffset = insets.bottom > 0 ? Math.max(insets.bottom - 12, 16) : 12;

  const fadeGradient = isDark
    ? 'linear-gradient(to top, rgba(8,10,15,0.90) 0%, rgba(8,10,15,0.50) 42%, rgba(8,10,15,0) 100%)'
    : 'linear-gradient(to top, rgba(245,246,250,0.90) 0%, rgba(245,246,250,0.50) 42%, rgba(245,246,250,0) 100%)';

  const activeBackground = isDark
    ? 'rgba(96, 165, 250, 0.18)'
    : 'rgba(219, 234, 254, 0.56)';
  const isLensElevated = isDraggingPill || isGlidingPill;

  const glassSurfaceBg = reduceTransparency ? theme.surface : theme.tabBar;

  // Only apply native shadow props off-web so RN Web never leaks a huge dark shadow.
  const nativeShadowStyle = !isWeb
    ? {
        shadowColor: isDark ? '#000000' : '#0B1020',
        shadowOpacity: isDark ? 0.42 : 0.14,
        shadowOffset: { width: 0, height: 8 },
        shadowRadius: 18,
        elevation: 6,
      }
    : null;

  // Crisp Liquid Glass shell (border + shadow stay on the container; blur/background
  // live on a dedicated backdrop layer so the sliding pill never re-rasterizes blur).
  const webCapsuleStyle = isWeb
    ? ({
        boxShadow: isDark
          ? '0 8px 24px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.10)'
          : '0 6px 20px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.92)',
      } as any)
    : null;

  const webBackdropFilterStyle =
    isWeb && !reduceTransparency
      ? ({
          backdropFilter: 'blur(24px) saturate(180%)',
          WebkitBackdropFilter: 'blur(24px) saturate(180%)',
        } as any)
      : null;

  const webBackdropLayerTransform = isWeb
    ? ({ transform: 'translate3d(0, 0, 0)' } as any)
    : null;

  const webRootStyle = isWeb
    ? ({ contain: 'layout style', transform: 'translate3d(0, 0, 0)' } as any)
    : null;

  const webShadowWrapperStyle = isWeb
    ? ({
        contain: 'layout style',
        transform: 'translate3d(0, 0, 0)',
        // Promote the dock shell to its own compositing layer, isolated from page
        // scroll / accordion layout above it.
        willChange: 'transform',
      } as any)
    : null;

  const webGlassIsolationStyle = isWeb ? ({ isolation: 'isolate' } as any) : null;

  // Tablet (834px) must not stretch the dock pill across ~800px — cap & center it.
  const tabletDockConstraintStyle = isTablet
    ? ({ width: '100%', maxWidth: 480, alignSelf: 'center' } as any)
    : null;

  const tabSlotWidth = tabRowWidth > 0 ? tabRowWidth / tabCount : 0;

  const webTabRowInteractionStyle = isWeb
    ? ({
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      } as any)
    : null;

  const webTabRowPointerProps = isWeb
    ? ({
        onPointerDown: handlePointerDown,
      } as any)
    : {};

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.root,
        webRootStyle,
        { height: bottomOffset + (showMiniBar ? 138 : 78) },
      ]}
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

      {showMiniBar ? (
        <ActiveWorkoutMiniBar
          bottomOffset={bottomOffset + 74}
          reduceTransparency={reduceTransparency}
        />
      ) : null}

      <View
        pointerEvents="box-none"
        style={[
          styles.shadowWrapper,
          webShadowWrapperStyle,
          { bottom: bottomOffset },
          nativeShadowStyle,
        ]}
      >
        <View
          style={[
            styles.glass,
            webGlassIsolationStyle,
            tabletDockConstraintStyle,
            {
              borderColor: theme.tabBarBorder,
            },
            webCapsuleStyle,
          ]}
        >
          {/* Dedicated backdrop layer: owns background tint + blur, decoupled from
              the sliding pill so Safari/WebKit never re-blurs on pill movement. */}
          <View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              styles.glassBackdropLayer,
              { backgroundColor: glassSurfaceBg },
              webBackdropLayerTransform,
              webBackdropFilterStyle,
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
          </View>

          <View
            ref={tabRowRef}
            style={[styles.tabRow, webTabRowInteractionStyle]}
            onLayout={handleTabRowLayout}
            {...webTabRowPointerProps}
          >
            {/* Sliding active pill capsule behind the tabs */}
            {isWeb ? (
              <View
                ref={pillRef}
                pointerEvents="none"
                style={[
                  styles.activePill,
                  {
                    opacity: hasVisibleActiveTab ? 1 : 0,
                    backgroundColor: isLensElevated
                      ? isDark
                        ? 'rgba(147, 197, 253, 0.24)'
                        : 'rgba(219, 234, 254, 0.78)'
                      : activeBackground,
                    boxShadow: isLensElevated
                      ? isDark
                        ? '0 6px 20px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.32), 0 0 0 1px rgba(147, 197, 253, 0.36)'
                        : '0 6px 18px rgba(29, 78, 216, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.96), 0 0 0 1px rgba(29, 78, 216, 0.18)'
                      : isDark
                        ? 'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 0 0 1px rgba(147, 197, 253, 0.16)'
                        : 'inset 0 1px 0 rgba(255, 255, 255, 0.90), 0 2px 8px rgba(29, 78, 216, 0.08), 0 0 0 1px rgba(29, 78, 216, 0.10)',
                    width: tabSlotWidth > 0 ? tabSlotWidth : `${100 / tabCount}%`,
                    transform:
                      isDraggingPill && liveTransformRef.current
                        ? liveTransformRef.current
                        : tabSlotWidth > 0
                          ? `translate3d(${displayIndex * tabSlotWidth}px, 0, 0) scale(${isGlidingPill && !reducedMotion ? '1.04, 1.06' : '1, 1'})`
                          : `translate3d(${displayIndex * 100}%, 0, 0) scale(${isGlidingPill && !reducedMotion ? '1.04, 1.06' : '1, 1'})`,
                    transition:
                      reducedMotion || isDraggingPill
                        ? 'none'
                        : `transform 360ms ${MOTION_EASE.smooth}, box-shadow 260ms ${MOTION_EASE.smooth}, background-color 260ms ${MOTION_EASE.smooth}`,
                    willChange: 'transform',
                    backfaceVisibility: 'hidden',
                    WebkitBackfaceVisibility: 'hidden',
                  } as any,
                ]}
              />
            ) : tabSlotWidth > 0 ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.activePill,
                  {
                    opacity: hasVisibleActiveTab ? 1 : 0,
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
              const isVisualFocused =
                dragHoverIndex !== null
                  ? visibleRoutes[dragHoverIndex]?.key === route.key
                  : optimisticIndex !== null
                    ? visibleRoutes[optimisticIndex]?.key === route.key
                    : focusedKey === route.key;
              const color = isVisualFocused ? theme.primary : theme.textTertiary;
              const label = options.title ?? route.name;
              const showKeyboardFocus = isWeb && keyboardFocusKey === route.key;

              const onPress = () => {
                if (suppressNextClickRef.current) {
                  return;
                }
                const targetIdx = visibleRoutes.findIndex((r) => r.key === route.key);
                const event = navigation.emit({
                  type: 'tabPress',
                  target: route.key,
                  canPreventDefault: true,
                });

                if (!isVisualFocused && !event.defaultPrevented) {
                  triggerHapticSelection();
                  if (targetIdx >= 0) {
                    setOptimisticIndex(targetIdx);
                  }
                  if (isWeb && !reducedMotion) {
                    if (glideTimerRef.current) {
                      clearTimeout(glideTimerRef.current);
                    }
                    setIsGlidingPill(true);
                    glideTimerRef.current = setTimeout(() => {
                      glideTimerRef.current = null;
                      setIsGlidingPill(false);
                    }, 300);
                  }
                  if (isWeb && typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => {
                      React.startTransition(() => {
                        navigation.navigate(route.name);
                      });
                    });
                  } else {
                    React.startTransition(() => {
                      navigation.navigate(route.name);
                    });
                  }
                }
              };

              return (
                <Pressable
                  key={route.key}
                  onPress={onPress}
                  onPressIn={() => {
                    lastInputWasKeyboardRef.current = false;
                    setKeyboardFocusKey((current) => (current === route.key ? null : current));
                  }}
                  onFocus={() => {
                    if (isWeb && lastInputWasKeyboardRef.current) {
                      setKeyboardFocusKey(route.key);
                    }
                  }}
                  onBlur={() =>
                    setKeyboardFocusKey((current) => (current === route.key ? null : current))
                  }
                  style={() => [
                    styles.tabItem,
                    isWeb
                      ? ({
                          outlineStyle: 'none',
                          outlineWidth: 0,
                          cursor: 'pointer',
                          touchAction: 'none',
                          userSelect: 'none',
                          WebkitUserSelect: 'none',
                          WebkitTapHighlightColor: 'transparent',
                        } as any)
                      : null,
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
                  accessibilityState={{ selected: isVisualFocused }}
                  testID={`tab-${route.name}`}
                  {...(isWeb ? { tabIndex: 0 } : {})}
                >
                  <View
                    style={[
                      styles.iconWrapper,
                      isWeb
                        ? ({
                            transform: isVisualFocused && !reducedMotion ? 'scale(1.08)' : 'scale(1)',
                            transition: reducedMotion
                              ? 'none'
                              : `transform 360ms ${MOTION_EASE.smooth}`,
                          } as any)
                        : isVisualFocused && !reducedMotion
                          ? { transform: [{ scale: 1.08 }] }
                          : null,
                    ]}
                  >
                    <NavIcon
                      name={route.name}
                      color={color}
                      size={20}
                      focused={isVisualFocused}
                      strokeWidth={1.75}
                    />
                  </View>
                  {options.title ? (
                    <Text
                      style={[
                        styles.label,
                        { color, fontWeight: isVisualFocused ? '600' : '500' },
                      ]}
                      numberOfLines={1}
                    >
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
});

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
  },
  glass: {
    borderRadius: 999,
    height: 64,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderWidth: 1,
    overflow: 'hidden',
  },
  glassBackdropLayer: {
    borderRadius: 999,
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
    marginTop: 2,
  },
});
