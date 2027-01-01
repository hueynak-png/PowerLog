import * as React from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { NavigationContext, useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useColorScheme } from '@/components/useColorScheme';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import {
  triggerHapticImpact,
  triggerHapticSelection,
  triggerHapticSuccess,
} from '@/src/lib/haptics';
import { useThemeColors } from '@/src/theme/colors';
import { MOTION_DURATION, MOTION_EASE, useReducedMotion } from '@/src/theme/motion';
import { radius } from '@/src/theme/radius';
import { spacing } from '@/src/theme/spacing';
import { typography } from '@/src/theme/typography';

function useOptionalSafeAreaInsets() {
  try {
    return useSafeAreaInsets();
  } catch {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
}

function useReduceTransparency(): boolean {
  const [reduceTransparency, setReduceTransparency] = React.useState(false);

  React.useEffect(() => {
    if (Platform.OS === 'web') {
      const win = typeof window !== 'undefined' ? (window as any) : null;
      const mq = win?.matchMedia?.('(prefers-reduced-transparency: reduce)');
      if (!mq) {
        return;
      }
      setReduceTransparency(Boolean(mq.matches));
      const onChange = (event: any) => setReduceTransparency(Boolean(event.matches));
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
      }
      if (typeof mq.addListener === 'function') {
        mq.addListener(onChange);
        return () => mq.removeListener(onChange);
      }
      return;
    }

    let cancelled = false;
    if (typeof AccessibilityInfo?.isReduceTransparencyEnabled === 'function') {
      AccessibilityInfo.isReduceTransparencyEnabled()
        .then((enabled) => {
          if (!cancelled) {
            setReduceTransparency(Boolean(enabled));
          }
        })
        .catch(() => {});
    }

    const subscription =
      typeof AccessibilityInfo?.addEventListener === 'function'
        ? AccessibilityInfo.addEventListener('reduceTransparencyChanged', (enabled: boolean) => {
            setReduceTransparency(Boolean(enabled));
          })
        : null;

    return () => {
      cancelled = true;
      subscription?.remove?.();
    };
  }, []);

  return reduceTransparency;
}

// ---------------------------------------------------------------------------
// 1. ScreenTransition
// ---------------------------------------------------------------------------

export type ScreenTransitionVariant = 'tab' | 'push' | 'modal' | 'celebrate';

export interface ScreenTransitionProps {
  children: React.ReactNode;
  variant?: ScreenTransitionVariant;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const WEB_KEYFRAME_MAP: Record<ScreenTransitionVariant, { name: string; duration: number }> = {
  tab: { name: 'ironbaseTabEnter', duration: MOTION_DURATION.tab },
  push: { name: 'ironbasePushEnter', duration: MOTION_DURATION.push },
  modal: { name: 'ironbaseModalEnter', duration: MOTION_DURATION.modal },
  celebrate: { name: 'ironbaseCelebrateEnter', duration: MOTION_DURATION.celebrate },
};

function ScreenTransitionBody({
  children,
  variant,
  active,
  style,
  testID,
}: {
  children: React.ReactNode;
  variant: ScreenTransitionVariant;
  active: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const reducedMotion = useReducedMotion();
  const opacity = React.useRef(new Animated.Value(reducedMotion || Platform.OS === 'web' ? 1 : 0)).current;
  const progress = React.useRef(new Animated.Value(reducedMotion || Platform.OS === 'web' ? 1 : 0)).current;

  React.useEffect(() => {
    if (Platform.OS === 'web' || reducedMotion) {
      opacity.setValue(1);
      progress.setValue(1);
      return;
    }

    if (!active) {
      return;
    }

    opacity.setValue(0);
    progress.setValue(0);
    const duration = WEB_KEYFRAME_MAP[variant].duration;

    const anim = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(progress, {
        toValue: 1,
        duration,
        easing: Easing.bezier(0.22, 1, 0.36, 1),
        useNativeDriver: true,
      }),
    ]);

    anim.start();
    return () => anim.stop();
  }, [active, opacity, progress, reducedMotion, variant]);

  if (Platform.OS === 'web') {
    const config = WEB_KEYFRAME_MAP[variant];
    const webStyle: ViewStyle | undefined = reducedMotion
      ? undefined
      : ({
          animation: active
            ? `${config.name} ${config.duration}ms ${MOTION_EASE.smooth} both`
            : 'none',
          willChange: active ? 'transform, opacity' : 'auto',
        } as unknown as ViewStyle);

    return (
      <View style={[styles.screenRoot, webStyle, style]} testID={testID}>
        {children}
      </View>
    );
  }

  if (reducedMotion) {
    return (
      <View style={[styles.screenRoot, style]} testID={testID}>
        {children}
      </View>
    );
  }

  const transformStyle: Animated.WithAnimatedObject<ViewStyle> =
    variant === 'tab'
      ? {
          transform: [
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [8, 0],
              }),
            },
          ],
        }
      : variant === 'push'
        ? {
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [24, 0],
                }),
              },
            ],
          }
        : variant === 'modal'
          ? {
              transform: [
                {
                  translateY: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [28, 0],
                  }),
                },
              ],
            }
          : {
              transform: [
                {
                  scale: progress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.96, 1],
                  }),
                },
              ],
            };

  return (
    <Animated.View style={[styles.screenRoot, { opacity }, transformStyle, style]} testID={testID}>
      {children}
    </Animated.View>
  );
}

function TabFocusedScreenTransition({
  children,
  style,
  testID,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const isFocused = useIsFocused();
  return (
    <ScreenTransitionBody variant="tab" active={isFocused} style={style} testID={testID}>
      {children}
    </ScreenTransitionBody>
  );
}

export function ScreenTransition({
  children,
  variant = 'push',
  style,
  testID,
}: ScreenTransitionProps) {
  const navigation = React.useContext(NavigationContext);

  if (variant === 'tab' && navigation) {
    return (
      <TabFocusedScreenTransition style={style} testID={testID}>
        {children}
      </TabFocusedScreenTransition>
    );
  }

  return (
    <ScreenTransitionBody variant={variant} active style={style} testID={testID}>
      {children}
    </ScreenTransitionBody>
  );
}

// ---------------------------------------------------------------------------
// 2. AnimatedSheet
// ---------------------------------------------------------------------------

export interface AnimatedSheetProps {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  maxHeight?: DimensionValue;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

const SHEET_EXIT_MS = MOTION_DURATION.sheetExit;
const SHEET_DISMISS_THRESHOLD = 84;
const SHEET_FLICK_VELOCITY = 0.55;
const SHEET_FLICK_MIN_DISTANCE = 20;
const SHEET_FADE_DISTANCE = 320;
const SHEET_HEADER_DRAG_ZONE = 84;

function isInteractiveWebElement(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  let node = target as HTMLElement | null;
  while (node && node !== boundary) {
    const tag = node.tagName?.toUpperCase();
    if (
      tag === 'BUTTON' ||
      tag === 'A' ||
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      tag === 'LABEL' ||
      node.getAttribute?.('role') === 'button' ||
      node.isContentEditable
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function AnimatedSheet({
  visible,
  onClose,
  children,
  maxHeight = '88%',
  contentStyle,
  testID,
}: AnimatedSheetProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;

  const [mounted, setMounted] = React.useState(visible);
  const [active, setActive] = React.useState(visible);
  const [dragY, setDragY] = React.useState(0);
  const [isDragging, setIsDragging] = React.useState(false);
  const [isDismissing, setIsDismissing] = React.useState(false);

  const backdropOpacity = React.useRef(new Animated.Value(visible ? 1 : 0)).current;
  const sheetTranslateY = React.useRef(new Animated.Value(visible ? 0 : 480)).current;

  const panelNodeRef = React.useRef<View | null>(null);
  const grabberNodeRef = React.useRef<View | null>(null);
  const panelTopRef = React.useRef(0);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  const reducedMotionRef = React.useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const activeRef = React.useRef(active);
  activeRef.current = active;
  const isDismissingRef = React.useRef(isDismissing);
  isDismissingRef.current = isDismissing;

  React.useEffect(() => {
    let rafId: number | null = null;
    let rafId2: number | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    if (visible) {
      setMounted(true);
      setDragY(0);
      setIsDragging(false);
      setIsDismissing(false);
      if (reducedMotion) {
        setActive(true);
        backdropOpacity.setValue(1);
        sheetTranslateY.setValue(0);
      } else if (isWeb) {
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(() => {
            rafId2 = requestAnimationFrame(() => setActive(true));
          });
        } else {
          setActive(true);
        }
      } else {
        setActive(true);
        backdropOpacity.setValue(0);
        sheetTranslateY.setValue(480);
        Animated.parallel([
          Animated.timing(backdropOpacity, {
            toValue: 1,
            duration: 320,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(sheetTranslateY, {
            toValue: 0,
            duration: MOTION_DURATION.sheet,
            easing: Easing.bezier(0.22, 1, 0.36, 1),
            useNativeDriver: true,
          }),
        ]).start();
      }
    } else if (mounted) {
      setActive(false);
      setIsDragging(false);
      if (reducedMotion) {
        setMounted(false);
        setDragY(0);
        setIsDismissing(false);
        backdropOpacity.setValue(0);
        sheetTranslateY.setValue(480);
      } else {
        if (!isWeb) {
          Animated.parallel([
            Animated.timing(backdropOpacity, {
              toValue: 0,
              duration: 280,
              easing: Easing.in(Easing.quad),
              useNativeDriver: true,
            }),
            Animated.timing(sheetTranslateY, {
              toValue: 480,
              duration: SHEET_EXIT_MS,
              easing: Easing.in(Easing.cubic),
              useNativeDriver: true,
            }),
          ]).start();
        }
        closeTimer = setTimeout(() => {
          setMounted(false);
          setDragY(0);
          setIsDismissing(false);
        }, SHEET_EXIT_MS);
      }
    }

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (rafId2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId2);
      if (closeTimer !== null) clearTimeout(closeTimer);
    };
  }, [backdropOpacity, isWeb, mounted, reducedMotion, sheetTranslateY, visible]);

  React.useEffect(() => {
    if (!isWeb || !visible || typeof window === 'undefined') {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isWeb, visible]);

  // Web real-time pointer swipe-to-dismiss on grabber + top sheet header zone
  React.useEffect(() => {
    if (!isWeb || !mounted) {
      return;
    }
    const panelNode = panelNodeRef.current as unknown as HTMLElement | null;
    if (!panelNode || typeof panelNode.addEventListener !== 'function') {
      return;
    }

    let activePointerId: number | null = null;
    let startY = 0;
    let startX = 0;
    let lastY = 0;
    let lastTime = 0;
    let velocityY = 0;
    let latestDragY = 0;
    let engaged = false;

    const getNow = () =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();

    const handlePointerDown = (event: PointerEvent) => {
      if (!activeRef.current || isDismissingRef.current) return;
      if (event.button !== 0 && event.pointerType === 'mouse') return;

      const grabberNode = grabberNodeRef.current as unknown as HTMLElement | null;
      const targetNode = event.target as Node | null;
      const isFromGrabber = Boolean(grabberNode && targetNode && grabberNode.contains(targetNode));

      if (!isFromGrabber) {
        const rect = panelNode.getBoundingClientRect();
        const offsetFromTop = event.clientY - rect.top;
        if (offsetFromTop < 0 || offsetFromTop > SHEET_HEADER_DRAG_ZONE) {
          return;
        }
        if (isInteractiveWebElement(event.target, panelNode)) {
          return;
        }
      }

      activePointerId = event.pointerId;
      startY = event.clientY;
      startX = event.clientX;
      lastY = event.clientY;
      lastTime = getNow();
      velocityY = 0;
      latestDragY = 0;
      engaged = isFromGrabber;

      if (engaged) {
        setIsDragging(true);
        try {
          panelNode.setPointerCapture(event.pointerId);
        } catch {
          // Ignore if pointer capture is unsupported
        }
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (activePointerId === null || event.pointerId !== activePointerId) return;

      const dy = event.clientY - startY;
      const dx = event.clientX - startX;

      if (!engaged) {
        if (dy > 6 && dy > Math.abs(dx)) {
          engaged = true;
          setIsDragging(true);
          try {
            panelNode.setPointerCapture(event.pointerId);
          } catch {
            // Ignore if pointer capture is unsupported
          }
        } else if (dy < -8 || Math.abs(dx) > 12) {
          activePointerId = null;
          return;
        } else {
          return;
        }
      }

      const now = getNow();
      const dt = Math.max(now - lastTime, 1);
      const instVelocity = (event.clientY - lastY) / dt;
      velocityY = velocityY * 0.4 + instVelocity * 0.6;
      lastY = event.clientY;
      lastTime = now;

      const nextDragY = Math.max(0, dy);
      latestDragY = nextDragY;
      setDragY(nextDragY);
    };

    const finishDrag = (event: PointerEvent, cancelled: boolean) => {
      if (activePointerId === null || event.pointerId !== activePointerId) return;
      const wasEngaged = engaged;
      activePointerId = null;
      engaged = false;

      try {
        if (panelNode.hasPointerCapture?.(event.pointerId)) {
          panelNode.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore
      }

      if (!wasEngaged) {
        return;
      }

      setIsDragging(false);

      if (cancelled) {
        setDragY(0);
        return;
      }

      const isFastDownwardFlick =
        velocityY >= SHEET_FLICK_VELOCITY && latestDragY >= SHEET_FLICK_MIN_DISTANCE;
      const passedThreshold =
        latestDragY >= SHEET_DISMISS_THRESHOLD && velocityY >= -0.25;

      if (isFastDownwardFlick || passedThreshold) {
        setIsDismissing(true);
        triggerHapticImpact('light');
        onCloseRef.current();
      } else {
        setDragY(0);
      }
    };

    const handlePointerUp = (event: PointerEvent) => finishDrag(event, false);
    const handlePointerCancel = (event: PointerEvent) => finishDrag(event, true);

    panelNode.addEventListener('pointerdown', handlePointerDown);
    panelNode.addEventListener('pointermove', handlePointerMove);
    panelNode.addEventListener('pointerup', handlePointerUp);
    panelNode.addEventListener('pointercancel', handlePointerCancel);

    return () => {
      panelNode.removeEventListener('pointerdown', handlePointerDown);
      panelNode.removeEventListener('pointermove', handlePointerMove);
      panelNode.removeEventListener('pointerup', handlePointerUp);
      panelNode.removeEventListener('pointercancel', handlePointerCancel);
    };
  }, [isWeb, mounted]);

  const handleNativeSheetMove = React.useCallback(
    (_evt: unknown, gesture: { dy: number }) => {
      const nextDragY = Math.max(0, gesture.dy);
      sheetTranslateY.setValue(nextDragY);
      backdropOpacity.setValue(Math.max(0, Math.min(1, 1 - nextDragY / SHEET_FADE_DISTANCE)));
    },
    [backdropOpacity, sheetTranslateY],
  );

  const snapNativeSheetBack = React.useCallback(() => {
    if (reducedMotionRef.current) {
      sheetTranslateY.setValue(0);
      backdropOpacity.setValue(1);
      return;
    }
    Animated.parallel([
      Animated.spring(sheetTranslateY, {
        toValue: 0,
        useNativeDriver: true,
        damping: 24,
        stiffness: 280,
        mass: 0.9,
      }),
      Animated.timing(backdropOpacity, {
        toValue: 1,
        duration: 280,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]).start();
  }, [backdropOpacity, sheetTranslateY]);

  const handleNativeSheetRelease = React.useCallback(
    (_evt: unknown, gesture: { dy: number; vy: number }) => {
      const nextDragY = Math.max(0, gesture.dy);
      const isFastDownwardFlick =
        gesture.vy >= SHEET_FLICK_VELOCITY && nextDragY >= SHEET_FLICK_MIN_DISTANCE;
      const passedThreshold =
        nextDragY >= SHEET_DISMISS_THRESHOLD && gesture.vy >= -0.25;

      if (isFastDownwardFlick || passedThreshold) {
        triggerHapticImpact('light');
        if (!reducedMotionRef.current) {
          Animated.parallel([
            Animated.timing(backdropOpacity, {
              toValue: 0,
              duration: 280,
              easing: Easing.in(Easing.quad),
              useNativeDriver: true,
            }),
            Animated.timing(sheetTranslateY, {
              toValue: 480,
              duration: SHEET_EXIT_MS,
              easing: Easing.in(Easing.cubic),
              useNativeDriver: true,
            }),
          ]).start();
        }
        onCloseRef.current();
      } else {
        snapNativeSheetBack();
      }
    },
    [backdropOpacity, sheetTranslateY, snapNativeSheetBack],
  );

  const grabberPanResponder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !isWeb && activeRef.current && !isDismissingRef.current,
        onMoveShouldSetPanResponder: (_, gesture) =>
          !isWeb &&
          activeRef.current &&
          !isDismissingRef.current &&
          gesture.dy > 2 &&
          Math.abs(gesture.dy) >= Math.abs(gesture.dx),
        onPanResponderMove: handleNativeSheetMove,
        onPanResponderRelease: handleNativeSheetRelease,
        onPanResponderTerminate: snapNativeSheetBack,
      }),
    [handleNativeSheetMove, handleNativeSheetRelease, isWeb, snapNativeSheetBack],
  );

  const headerPanResponder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (evt, gesture) => {
          if (isWeb || !activeRef.current || isDismissingRef.current) {
            return false;
          }
          const isDownward = gesture.dy > 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.3;
          if (!isDownward) {
            return false;
          }
          const pageY = evt.nativeEvent.pageY;
          if (panelTopRef.current > 0 && Number.isFinite(pageY)) {
            return pageY - panelTopRef.current <= SHEET_HEADER_DRAG_ZONE;
          }
          return true;
        },
        onPanResponderMove: handleNativeSheetMove,
        onPanResponderRelease: handleNativeSheetRelease,
        onPanResponderTerminate: snapNativeSheetBack,
      }),
    [handleNativeSheetMove, handleNativeSheetRelease, isWeb, snapNativeSheetBack],
  );

  const handleNativePanelLayout = React.useCallback(() => {
    if (isWeb) return;
    const node = panelNodeRef.current as unknown as {
      measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
    } | null;
    node?.measureInWindow?.((_x, y) => {
      if (Number.isFinite(y)) {
        panelTopRef.current = y;
      }
    });
  }, [isWeb]);

  if (!mounted) {
    return null;
  }

  const isShown = active && !isDismissing;
  const webBackdropOpacity = isShown
    ? Math.max(0, Math.min(1, 1 - dragY / SHEET_FADE_DISTANCE))
    : 0;

  const webBackdropStyle: ViewStyle | undefined = isWeb
    ? ({
        opacity: webBackdropOpacity,
        transition:
          isDragging || reducedMotion ? 'none' : `opacity 320ms ${MOTION_EASE.smooth}`,
      } as unknown as ViewStyle)
    : undefined;

  const webPanelStyle: ViewStyle | undefined = isWeb
    ? ({
        transform: isShown
          ? `translate3d(0, ${dragY}px, 0)`
          : 'translate3d(0, 100%, 0)',
        transition:
          isDragging || reducedMotion
            ? 'none'
            : `transform ${MOTION_DURATION.sheet}ms ${MOTION_EASE.smooth}`,
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.08), 0 -4px 16px rgba(0,0,0,0.22)'
          : '0 -8px 28px rgba(15,23,42,0.08)',
      } as unknown as ViewStyle)
    : undefined;

  const webGrabberStyle: ViewStyle | undefined = isWeb
    ? ({
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        cursor: isDragging ? 'grabbing' : 'grab',
      } as unknown as ViewStyle)
    : undefined;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.sheetRoot} testID={testID}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close sheet"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        >
          {isWeb ? (
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: theme.overlay },
                webBackdropStyle,
              ]}
            />
          ) : (
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: theme.overlay, opacity: backdropOpacity },
              ]}
            />
          )}
        </Pressable>

        {isWeb ? (
          <View
            ref={panelNodeRef}
            style={[
              styles.sheetPanel,
              isWideLayout && styles.sheetPanelWide,
              {
                maxHeight,
                backgroundColor: isDark ? theme.surfaceRaised : theme.surface,
                borderColor: isDark ? theme.border : theme.borderLight,
              },
              webPanelStyle,
              contentStyle,
            ]}
          >
            <View ref={grabberNodeRef} style={[styles.grabberRow, webGrabberStyle]}>
              <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
            </View>
            {children}
          </View>
        ) : (
          <Animated.View
            ref={panelNodeRef as unknown as React.RefObject<View>}
            onLayout={handleNativePanelLayout}
            {...headerPanResponder.panHandlers}
            style={[
              styles.sheetPanel,
              isWideLayout && styles.sheetPanelWide,
              {
                maxHeight,
                backgroundColor: isDark ? theme.surfaceRaised : theme.surface,
                borderColor: isDark ? theme.border : theme.borderLight,
                transform: [{ translateY: sheetTranslateY }],
              },
              contentStyle,
            ]}
          >
            <View style={styles.grabberRow} {...grabberPanResponder.panHandlers}>
              <View style={[styles.grabber, { backgroundColor: theme.borderStrong }]} />
            </View>
            {children}
          </Animated.View>
        )}
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 3. AnimatedDialog
// ---------------------------------------------------------------------------

export interface AnimatedDialogProps {
  visible: boolean;
  onClose: () => void;
  children: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

export function AnimatedDialog({
  visible,
  onClose,
  children,
  contentStyle,
  testID,
}: AnimatedDialogProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;

  const [mounted, setMounted] = React.useState(visible);
  const [active, setActive] = React.useState(visible);

  const animValue = React.useRef(new Animated.Value(visible ? 1 : 0)).current;

  React.useEffect(() => {
    let rafId: number | null = null;
    let rafId2: number | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    if (visible) {
      setMounted(true);
      if (reducedMotion) {
        setActive(true);
        animValue.setValue(1);
      } else if (isWeb) {
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(() => {
            rafId2 = requestAnimationFrame(() => setActive(true));
          });
        } else {
          setActive(true);
        }
      } else {
        setActive(true);
        animValue.setValue(0);
        Animated.timing(animValue, {
          toValue: 1,
          duration: MOTION_DURATION.dialog,
          easing: Easing.bezier(0.22, 1, 0.36, 1),
          useNativeDriver: true,
        }).start();
      }
    } else if (mounted) {
      setActive(false);
      if (reducedMotion) {
        setMounted(false);
        animValue.setValue(0);
      } else {
        if (!isWeb) {
          Animated.timing(animValue, {
            toValue: 0,
            duration: MOTION_DURATION.dialog,
            easing: Easing.in(Easing.quad),
            useNativeDriver: true,
          }).start();
        }
        closeTimer = setTimeout(() => {
          setMounted(false);
        }, MOTION_DURATION.dialog);
      }
    }

    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (rafId2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId2);
      if (closeTimer !== null) clearTimeout(closeTimer);
    };
  }, [animValue, isWeb, mounted, reducedMotion, visible]);

  React.useEffect(() => {
    if (!isWeb || !visible || typeof window === 'undefined') {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isWeb, onClose, visible]);

  if (!mounted) {
    return null;
  }

  const webBackdropStyle: ViewStyle | undefined = isWeb
    ? ({
        opacity: active ? 1 : 0,
        transition: reducedMotion
          ? 'none'
          : `opacity ${MOTION_DURATION.dialog}ms ${MOTION_EASE.smooth}`,
      } as unknown as ViewStyle)
    : undefined;

  const webCardStyle: ViewStyle | undefined = isWeb
    ? ({
        opacity: active ? 1 : 0,
        transform: active ? 'scale(1)' : 'scale(0.94)',
        transition: reducedMotion
          ? 'none'
          : `transform ${MOTION_DURATION.dialog}ms ${MOTION_EASE.smooth}, opacity ${MOTION_DURATION.dialog}ms ${MOTION_EASE.smooth}`,
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.08), 0 24px 60px rgba(0,0,0,0.62)'
          : '0 20px 52px rgba(15,23,42,0.16)',
      } as unknown as ViewStyle)
    : undefined;

  const nativeScale = animValue.interpolate({
    inputRange: [0, 1],
    outputRange: [0.94, 1],
  });

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.dialogRoot} testID={testID}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close dialog"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        >
          {isWeb ? (
            <View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: theme.overlay },
                webBackdropStyle,
              ]}
            />
          ) : (
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: theme.overlay, opacity: animValue },
              ]}
            />
          )}
        </Pressable>

        {isWeb ? (
          <View
            style={[
              styles.dialogCard,
              {
                backgroundColor: theme.surface,
                borderColor: theme.borderLight,
              },
              webCardStyle,
              contentStyle,
            ]}
          >
            {children}
          </View>
        ) : (
          <Animated.View
            style={[
              styles.dialogCard,
              {
                backgroundColor: theme.surface,
                borderColor: theme.borderLight,
                opacity: animValue,
                transform: [{ scale: nativeScale }],
              },
              contentStyle,
            ]}
          >
            {children}
          </Animated.View>
        )}
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 4. SlideActionPill
// ---------------------------------------------------------------------------

export interface SlideActionPillProps {
  label: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  disabled?: boolean;
  loading?: boolean;
  variant?: 'primary' | 'danger' | 'success';
  testID?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
}

const SLIDER_HEIGHT = 52;
const THUMB_SIZE = 44;
const THUMB_INSET = (SLIDER_HEIGHT - THUMB_SIZE) / 2;
const CONFIRM_THRESHOLD = 0.76;

export function SlideActionPill({
  label,
  confirmLabel,
  onConfirm,
  disabled = false,
  loading = false,
  variant = 'primary',
  testID,
  accessibilityLabel,
  accessibilityHint,
  style,
}: SlideActionPillProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;

  const isInactive = Boolean(disabled || loading);
  const showDisabledStyle = Boolean(disabled && !loading);

  const [trackWidth, setTrackWidth] = React.useState(280);
  const [dragX, setDragX] = React.useState(0);
  const [isDragging, setIsDragging] = React.useState(false);
  const [confirmed, setConfirmed] = React.useState(false);

  const mountedRef = React.useRef(true);
  const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const nudgeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackNodeRef = React.useRef<View | null>(null);

  const maxTravel = Math.max(trackWidth - THUMB_SIZE - THUMB_INSET * 2, 1);
  const maxTravelRef = React.useRef(maxTravel);
  maxTravelRef.current = maxTravel;

  const isInactiveRef = React.useRef(isInactive);
  isInactiveRef.current = isInactive;

  const confirmedRef = React.useRef(confirmed);
  confirmedRef.current = confirmed;

  const onConfirmRef = React.useRef(onConfirm);
  onConfirmRef.current = onConfirm;

  const nativeX = React.useRef(new Animated.Value(0)).current;

  const activeAnimRef = React.useRef<Animated.CompositeAnimation | null>(null);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeAnimRef.current?.stop();
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      if (nudgeTimerRef.current) clearTimeout(nudgeTimerRef.current);
    };
  }, []);

  const scheduleReset = React.useCallback(
    (delayMs: number) => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(() => {
        if (!mountedRef.current) return;
        setConfirmed(false);
        setDragX(0);
        if (!isWeb) {
          activeAnimRef.current?.stop();
          const anim = Animated.spring(nativeX, {
            toValue: 0,
            useNativeDriver: false,
            bounciness: 6,
            speed: 14,
          });
          activeAnimRef.current = anim;
          anim.start();
        }
      }, delayMs);
    },
    [isWeb, nativeX],
  );

  const triggerConfirm = React.useCallback(() => {
    if (isInactiveRef.current || confirmedRef.current) {
      return;
    }
    const targetX = maxTravelRef.current;
    setConfirmed(true);
    setIsDragging(false);
    setDragX(targetX);
    triggerHapticSuccess();
    if (!isWeb) {
      activeAnimRef.current?.stop();
      const anim = Animated.timing(nativeX, {
        toValue: targetX,
        duration: reducedMotion ? 0 : 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      });
      activeAnimRef.current = anim;
      anim.start();
    }

    let result: void | Promise<void>;
    try {
      result = onConfirmRef.current();
    } catch {
      if (mountedRef.current) {
        scheduleReset(500);
      }
      return;
    }

    Promise.resolve(result)
      .then(() => {
        if (mountedRef.current) {
          scheduleReset(950);
        }
      })
      .catch(() => {
        if (mountedRef.current) {
          scheduleReset(500);
        }
      });
  }, [isWeb, nativeX, reducedMotion, scheduleReset]);

  const playNudgeHint = React.useCallback(() => {
    if (isInactiveRef.current || confirmedRef.current || reducedMotion) {
      return;
    }
    triggerHapticSelection();
    const nudgeDistance = Math.min(18, maxTravelRef.current * 0.25);
    setDragX(nudgeDistance);
    if (!isWeb) {
      Animated.sequence([
        Animated.timing(nativeX, {
          toValue: nudgeDistance,
          duration: 180,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: false,
        }),
        Animated.spring(nativeX, {
          toValue: 0,
          useNativeDriver: false,
          bounciness: 7,
          speed: 16,
        }),
      ]).start();
    }
    if (nudgeTimerRef.current) clearTimeout(nudgeTimerRef.current);
    nudgeTimerRef.current = setTimeout(() => {
      if (mountedRef.current && !confirmedRef.current) {
        setDragX(0);
      }
    }, 170);
  }, [isWeb, nativeX, reducedMotion]);

  // Web pointer drag + keyboard support directly on DOM element
  React.useEffect(() => {
    if (!isWeb) {
      return;
    }
    const node = trackNodeRef.current as unknown as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') {
      return;
    }

    let activePointerId: number | null = null;
    let startClientX = 0;
    let latestDelta = 0;

    const handlePointerDown = (event: PointerEvent) => {
      if (isInactiveRef.current || confirmedRef.current) return;
      if (event.button !== 0 && event.pointerType === 'mouse') return;

      activePointerId = event.pointerId;
      startClientX = event.clientX;
      latestDelta = 0;
      setIsDragging(true);
      triggerHapticSelection();
      try {
        node.setPointerCapture(event.pointerId);
      } catch {
        // Ignore if capture is unsupported
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (activePointerId === null || event.pointerId !== activePointerId) return;
      const rawDelta = event.clientX - startClientX;
      const clamped = Math.max(0, Math.min(maxTravelRef.current, rawDelta));
      latestDelta = clamped;
      setDragX(clamped);
    };

    const finishDrag = (event: PointerEvent, cancelled: boolean) => {
      if (activePointerId === null || event.pointerId !== activePointerId) return;
      activePointerId = null;
      setIsDragging(false);
      try {
        if (node.hasPointerCapture?.(event.pointerId)) {
          node.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore
      }

      if (cancelled) {
        setDragX(0);
        return;
      }

      const ratio = latestDelta / maxTravelRef.current;
      if (ratio >= CONFIRM_THRESHOLD) {
        triggerConfirm();
      } else if (latestDelta < 6) {
        playNudgeHint();
      } else {
        setDragX(0);
      }
    };

    const handlePointerUp = (event: PointerEvent) => finishDrag(event, false);
    const handlePointerCancel = (event: PointerEvent) => finishDrag(event, true);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isInactiveRef.current || confirmedRef.current) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        triggerConfirm();
      }
    };

    node.addEventListener('pointerdown', handlePointerDown);
    node.addEventListener('pointermove', handlePointerMove);
    node.addEventListener('pointerup', handlePointerUp);
    node.addEventListener('pointercancel', handlePointerCancel);
    node.addEventListener('keydown', handleKeyDown);

    return () => {
      node.removeEventListener('pointerdown', handlePointerDown);
      node.removeEventListener('pointermove', handlePointerMove);
      node.removeEventListener('pointerup', handlePointerUp);
      node.removeEventListener('pointercancel', handlePointerCancel);
      node.removeEventListener('keydown', handleKeyDown);
    };
  }, [isWeb, playNudgeHint, triggerConfirm]);

  // Native PanResponder
  const panResponder = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !isWeb && !isInactiveRef.current && !confirmedRef.current,
        onMoveShouldSetPanResponder: (_, gesture) =>
          !isWeb && !isInactiveRef.current && !confirmedRef.current && Math.abs(gesture.dx) > 2,
        onPanResponderGrant: () => {
          setIsDragging(true);
          triggerHapticSelection();
        },
        onPanResponderMove: (_, gesture) => {
          const clamped = Math.max(0, Math.min(maxTravelRef.current, gesture.dx));
          nativeX.setValue(clamped);
          setDragX(clamped);
        },
        onPanResponderRelease: (_, gesture) => {
          setIsDragging(false);
          const clamped = Math.max(0, Math.min(maxTravelRef.current, gesture.dx));
          const ratio = clamped / maxTravelRef.current;
          if (ratio >= CONFIRM_THRESHOLD) {
            triggerConfirm();
          } else if (Math.abs(gesture.dx) < 6) {
            playNudgeHint();
          } else {
            setDragX(0);
            Animated.spring(nativeX, {
              toValue: 0,
              useNativeDriver: false,
              bounciness: 6,
              speed: 14,
            }).start();
          }
        },
        onPanResponderTerminate: () => {
          setIsDragging(false);
          setDragX(0);
          Animated.spring(nativeX, {
            toValue: 0,
            useNativeDriver: false,
            bounciness: 6,
            speed: 14,
          }).start();
        },
      }),
    [isWeb, nativeX, playNudgeHint, triggerConfirm],
  );

  const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
    const measured = event.nativeEvent.layout.width;
    if (measured > 0) {
      setTrackWidth(measured);
    }
  }, []);

  // Theme palette for track, trail, thumb, icon, label
  const isLightTrack = false;
  const trackBg = showDisabledStyle
    ? theme.disabledBg
    : confirmed
      ? isDark
        ? '#10B981'
        : '#059669'
      : variant === 'danger'
        ? theme.danger
        : variant === 'success'
          ? theme.success
          : isDark
            ? '#1D4ED8'
            : '#0F172A';

  const thumbBg = showDisabledStyle
    ? theme.surface
    : confirmed
      ? '#FFFFFF'
      : '#FFFFFF';

  const thumbIconColor = showDisabledStyle
    ? theme.disabledText
    : confirmed
      ? isDark
        ? '#059669'
        : '#047857'
      : variant === 'danger'
        ? theme.danger
        : variant === 'success'
          ? theme.success
          : isDark
            ? '#1D4ED8'
            : '#0F172A';

  const labelColor = showDisabledStyle ? theme.disabledText : '#FFFFFF';

  const trailColor = confirmed ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.16)';

  const progressRatio = Math.max(0, Math.min(1, dragX / maxTravel));
  const displayedLabel = confirmed ? (confirmLabel ?? label) : label;

  const webTrackStyle: ViewStyle | undefined = isWeb
    ? ({
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        cursor: isInactive ? 'not-allowed' : isDragging ? 'grabbing' : 'grab',
        transition: reducedMotion
          ? 'none'
          : `background-color 320ms ${MOTION_EASE.smooth}, box-shadow 320ms ${MOTION_EASE.smooth}`,
        boxShadow: showDisabledStyle
          ? 'none'
          : isDark
            ? '0 4px 16px rgba(29,78,216,0.30)'
            : '0 4px 14px rgba(15,23,42,0.12)',
      } as unknown as ViewStyle)
    : undefined;

  const webShimmerLabelStyle: Record<string, unknown> | undefined =
    isWeb && !reducedMotion && !showDisabledStyle && !confirmed && !loading
      ? {
          backgroundImage: isLightTrack
            ? 'linear-gradient(110deg, rgba(8,10,15,0.58) 32%, #080A0F 50%, rgba(8,10,15,0.58) 68%)'
            : 'linear-gradient(110deg, rgba(255,255,255,0.68) 32%, #FFFFFF 50%, rgba(255,255,255,0.68) 68%)',
          backgroundSize: '220% 100%',
          WebkitBackgroundClip: 'text',
          backgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
          animation: 'ironbaseShimmer 2.4s linear infinite',
        }
      : undefined;

  const webThumbStyle: ViewStyle | undefined = isWeb
    ? ({
        transform: `translate3d(${dragX}px, 0, 0)`,
        transition:
          isDragging || reducedMotion
            ? 'none'
            : `transform ${MOTION_DURATION.sheet}ms ${MOTION_EASE.spring}`,
      } as unknown as ViewStyle)
    : undefined;

  const webTrailStyle: ViewStyle | undefined = isWeb
    ? ({
        width: Math.min(trackWidth, THUMB_INSET + THUMB_SIZE + dragX),
        transition:
          isDragging || reducedMotion
            ? 'none'
            : `width ${MOTION_DURATION.sheet}ms ${MOTION_EASE.spring}`,
      } as unknown as ViewStyle)
    : undefined;

  const nativeTrailWidth = nativeX.interpolate({
    inputRange: [0, maxTravel],
    outputRange: [THUMB_INSET + THUMB_SIZE, trackWidth],
    extrapolate: 'clamp',
  });

  const thumbContent = loading ? (
    <ActivityIndicator size="small" color={thumbIconColor} />
  ) : confirmed ? (
    <Svg width={20} height={20} viewBox="0 0 24 24">
      <Path
        d="M5 12.5l4.4 4.4L19 7.3"
        stroke={thumbIconColor}
        strokeWidth={2.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </Svg>
  ) : (
    <Svg width={20} height={20} viewBox="0 0 24 24">
      <Path
        d="M5 12h13.5M13 6.5 18.5 12 13 17.5"
        stroke={thumbIconColor}
        strokeWidth={2.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </Svg>
  );

  return (
    <View
      ref={trackNodeRef}
      onLayout={handleLayout}
      testID={testID}
      accessible
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint ?? 'Slide right or activate to confirm'}
      accessibilityState={{ disabled: isInactive, busy: Boolean(loading) }}
      accessibilityActions={[{ name: 'activate', label }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'activate') {
          triggerConfirm();
        }
      }}
      {...(isWeb ? ({ tabIndex: isInactive ? -1 : 0 } as Record<string, unknown>) : {})}
      {...(!isWeb ? panResponder.panHandlers : {})}
      style={[
        styles.sliderTrack,
        {
          backgroundColor: trackBg,
          borderColor: showDisabledStyle ? theme.disabledBorder : 'transparent',
          borderWidth: showDisabledStyle ? 1 : 0,
        },
        webTrackStyle,
        style,
      ]}
    >
      {/* Progressive translucent trail */}
      {isWeb ? (
        <View
          pointerEvents="none"
          style={[
            styles.sliderTrail,
            { backgroundColor: trailColor, opacity: dragX > 1 || confirmed ? 1 : 0 },
            webTrailStyle,
          ]}
        />
      ) : (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.sliderTrail,
            {
              backgroundColor: trailColor,
              width: nativeTrailWidth,
              opacity: dragX > 1 || confirmed ? 1 : 0,
            },
          ]}
        />
      )}

      {/* Centered hint / confirmed label */}
      <View pointerEvents="none" style={styles.sliderLabelWrap}>
        <Text
          numberOfLines={1}
          style={[
            styles.sliderLabel,
            {
              color: labelColor,
              opacity: confirmed ? 1 : Math.max(0.25, 1 - progressRatio * 0.85),
            },
            webShimmerLabelStyle as any,
          ]}
        >
          {displayedLabel}
        </Text>
      </View>

      {/* Draggable circular thumb */}
      {isWeb ? (
        <View
          pointerEvents="none"
          style={[
            styles.sliderThumb,
            { backgroundColor: thumbBg },
            webThumbStyle,
          ]}
        >
          {thumbContent}
        </View>
      ) : (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.sliderThumb,
            {
              backgroundColor: thumbBg,
              transform: [{ translateX: nativeX }],
            },
          ]}
        >
          {thumbContent}
        </Animated.View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 5. ProgressRing
// ---------------------------------------------------------------------------

export interface ProgressRingProps {
  progress: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
  trackColor?: string;
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function ProgressRing({
  progress,
  size = 44,
  strokeWidth = 4.5,
  color,
  trackColor,
  children,
  style,
  testID,
}: ProgressRingProps) {
  const theme = useThemeColors();
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';

  const clamped = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
  const ringRadius = Math.max((size - strokeWidth) / 2, 1);
  const circumference = 2 * Math.PI * ringRadius;
  const strokeDashoffset = circumference * (1 - clamped);
  const center = size / 2;

  const activeColor = color ?? theme.primary;
  const resolvedTrackColor = trackColor ?? theme.border;

  return (
    <View
      testID={testID}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(clamped * 100) }}
      style={[styles.ringContainer, { width: size, height: size }, style]}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Circle
          cx={center}
          cy={center}
          r={ringRadius}
          stroke={resolvedTrackColor}
          strokeWidth={strokeWidth}
          fill="none"
        />
        <Circle
          cx={center}
          cy={center}
          r={ringRadius}
          stroke={activeColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={strokeDashoffset}
          rotation={-90}
          originX={center}
          originY={center}
          fill="none"
          {...(isWeb && !reducedMotion
            ? ({
                style: {
                  transition: `stroke-dashoffset ${MOTION_DURATION.ring}ms ${MOTION_EASE.smooth}`,
                },
              } as Record<string, unknown>)
            : {})}
        />
      </Svg>
      {children ? <View style={styles.ringCenter}>{children}</View> : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 6. SegmentedSlider
// ---------------------------------------------------------------------------

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedSliderProps<T extends string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (val: T) => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const SEGMENT_PADDING = 4;

export function SegmentedSlider<T extends string>({
  options,
  value,
  onChange,
  style,
  testID,
}: SegmentedSliderProps<T>) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const reducedMotion = useReducedMotion();
  const isWeb = Platform.OS === 'web';
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;

  const count = Math.max(options.length, 1);
  const foundIndex = options.findIndex((opt) => opt.value === value);
  const activeIndex = foundIndex >= 0 ? foundIndex : 0;

  const [innerWidth, setInnerWidth] = React.useState(0);
  const slideAnim = React.useRef(new Animated.Value(activeIndex)).current;

  React.useEffect(() => {
    if (isWeb) {
      return;
    }
    if (reducedMotion) {
      slideAnim.setValue(activeIndex);
      return;
    }
    const anim = Animated.spring(slideAnim, {
      toValue: activeIndex,
      useNativeDriver: true,
      damping: 20,
      stiffness: 240,
      mass: 0.85,
    });
    anim.start();
    return () => anim.stop();
  }, [activeIndex, isWeb, reducedMotion, slideAnim]);

  const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
    const measured = Math.max(event.nativeEvent.layout.width - SEGMENT_PADDING * 2, 0);
    if (measured > 0) {
      setInnerWidth(measured);
    }
  }, []);

  const segmentWidth = innerWidth > 0 ? innerWidth / count : 0;

  const webThumbStyle: ViewStyle | undefined = isWeb
    ? ({
        width: `calc((100% - ${SEGMENT_PADDING * 2}px) / ${count})`,
        transform: `translate3d(${activeIndex * 100}%, 0, 0)`,
        transition: reducedMotion
          ? 'none'
          : `transform ${MOTION_DURATION.sheet}ms ${MOTION_EASE.spring}`,
        boxShadow: isDark
          ? 'inset 0 1px 0 rgba(255,255,255,0.08), 0 1px 4px rgba(0,0,0,0.28)'
          : '0 1px 4px rgba(15,23,42,0.07), 0 1px 2px rgba(15,23,42,0.04)',
      } as unknown as ViewStyle)
    : undefined;

  const trackBg = isDark ? theme.backgroundElevated : theme.surfaceMuted;
  const thumbBg = isDark ? theme.surfaceRaised : theme.surface;
  const thumbBorderColor = isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.06)';

  return (
    <View
      testID={testID}
      onLayout={handleLayout}
      accessibilityRole="tablist"
      style={[
        styles.segmentedTrack,
        {
          backgroundColor: trackBg,
          borderColor: theme.border,
        },
        style,
      ]}
    >
      {/* Active sliding indicator */}
      {isWeb ? (
        <View
          pointerEvents="none"
          style={[
            styles.segmentedThumb,
            { backgroundColor: thumbBg, borderColor: thumbBorderColor },
            webThumbStyle,
          ]}
        />
      ) : segmentWidth > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.segmentedThumb,
            {
              backgroundColor: thumbBg,
              borderColor: thumbBorderColor,
              width: segmentWidth,
              shadowColor: theme.shadow,
              shadowOffset: { width: 0, height: 2 },
              shadowOpacity: 1,
              shadowRadius: 6,
              elevation: 2,
              transform: [
                {
                  translateX: slideAnim.interpolate({
                    inputRange: [0, Math.max(count - 1, 1)],
                    outputRange: [0, segmentWidth * Math.max(count - 1, 1)],
                  }),
                },
              ],
            },
          ]}
        />
      ) : null}

      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => {
              if (option.value !== value) {
                triggerHapticSelection();
              }
              onChange(option.value);
            }}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: isSelected }}
            testID={testID ? `${testID}-option-${option.value}` : undefined}
            style={[
              styles.segmentedOption,
              isWeb ? ({ outlineStyle: 'none', cursor: 'pointer' } as unknown as ViewStyle) : null,
            ]}
          >
            <Text
              numberOfLines={1}
              style={[
                styles.segmentedLabel,
                {
                  color: isSelected ? theme.textPrimary : theme.textSecondary,
                  fontWeight: isSelected ? '600' : '500',
                },
              ]}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---------------------------------------------------------------------------
// 7. ScrollCollapseHeader
// ---------------------------------------------------------------------------

export interface ScrollCollapseHeaderProps {
  title: string;
  scrollY: number | Animated.Value;
  rightSlot?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const SCROLL_COLLAPSE_START = 24;
const SCROLL_COLLAPSE_END = 64;
const COLLAPSE_BAR_HEIGHT = 44;
const SCROLL_EDGE_FADE_HEIGHT = 22;

export function ScrollCollapseHeader({
  title,
  scrollY,
  rightSlot,
  style,
  testID,
}: ScrollCollapseHeaderProps) {
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const insets = useOptionalSafeAreaInsets();
  const reduceTransparency = useReduceTransparency();
  const isWeb = Platform.OS === 'web';
  const reactId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const scrimGradientId = `collapse-scrim-${reactId}`;
  const edgeFadeGradientId = `collapse-edge-${reactId}`;

  const isAnimatedValue = typeof scrollY !== 'number';
  const [animatedScrolled, setAnimatedScrolled] = React.useState(false);

  React.useEffect(() => {
    if (!isAnimatedValue) {
      return;
    }
    const animVal = scrollY as Animated.Value;
    const listenerId = animVal.addListener(({ value }) => {
      setAnimatedScrolled(value >= SCROLL_COLLAPSE_START);
    });
    return () => {
      animVal.removeListener(listenerId);
    };
  }, [isAnimatedValue, scrollY]);

  const numericProgress =
    typeof scrollY === 'number'
      ? Math.max(
          0,
          Math.min(
            1,
            (scrollY - SCROLL_COLLAPSE_START) / (SCROLL_COLLAPSE_END - SCROLL_COLLAPSE_START),
          ),
        )
      : 0;

  const isScrolled = isAnimatedValue ? animatedScrolled : scrollY >= SCROLL_COLLAPSE_START;

  const animatedProgress = React.useMemo(() => {
    if (!isAnimatedValue) {
      return null;
    }
    return (scrollY as Animated.Value).interpolate({
      inputRange: [SCROLL_COLLAPSE_START, SCROLL_COLLAPSE_END],
      outputRange: [0, 1],
      extrapolate: 'clamp',
    });
  }, [isAnimatedValue, scrollY]);

  const animatedScrimOpacity = React.useMemo(() => {
    if (!isAnimatedValue) {
      return null;
    }
    return (scrollY as Animated.Value).interpolate({
      inputRange: [0, SCROLL_COLLAPSE_START, SCROLL_COLLAPSE_END],
      outputRange: [1, 1, 0],
      extrapolate: 'clamp',
    });
  }, [isAnimatedValue, scrollY]);

  const totalBarHeight = insets.top + COLLAPSE_BAR_HEIGHT;
  const topScrimHeight = Math.max(insets.top + 16, 28);

  const barBgColor =
    isWeb && !reduceTransparency
      ? isDark
        ? 'rgba(19, 23, 34, 0.76)'
        : 'rgba(255, 255, 255, 0.78)'
      : isDark
        ? theme.surfaceRaised
        : theme.surface;

  const webGlassBarStyle: ViewStyle | undefined = isWeb
    ? ({
        ...(reduceTransparency
          ? {}
          : {
              backdropFilter: 'blur(22px) saturate(180%)',
              WebkitBackdropFilter: 'blur(22px) saturate(180%)',
            }),
        boxShadow: isDark
          ? '0 1px 0 rgba(255,255,255,0.06)'
          : '0 1px 0 rgba(15,23,42,0.05)',
      } as unknown as ViewStyle)
    : undefined;

  const topScrimWebGradient = isDark
    ? 'linear-gradient(to bottom, rgba(8,10,15,0.68) 0%, rgba(8,10,15,0.24) 55%, rgba(8,10,15,0) 100%)'
    : 'linear-gradient(to bottom, rgba(245,246,250,0.72) 0%, rgba(245,246,250,0.26) 55%, rgba(245,246,250,0) 100%)';

  const scrollEdgeWebGradient = isDark
    ? 'linear-gradient(to bottom, rgba(8,10,15,0.58) 0%, rgba(8,10,15,0.22) 45%, rgba(8,10,15,0) 100%)'
    : 'linear-gradient(to bottom, rgba(245,246,250,0.64) 0%, rgba(245,246,250,0.24) 45%, rgba(245,246,250,0) 100%)';

  const renderHeaderRow = (
    <View style={[styles.collapseHeaderContent, { marginTop: insets.top }]}>
      <Text
        numberOfLines={1}
        accessibilityRole="header"
        style={[
          styles.collapseHeaderTitle,
          {
            color: theme.textPrimary,
            paddingHorizontal: rightSlot ? 56 : 16,
          },
        ]}
      >
        {title}
      </Text>
      {rightSlot ? <View style={styles.collapseHeaderRightSlot}>{rightSlot}</View> : null}
    </View>
  );

  const renderEdgeFade = isWeb ? (
    <View
      pointerEvents="none"
      style={[
        styles.collapseEdgeFade,
        { backgroundImage: scrollEdgeWebGradient } as unknown as ViewStyle,
      ]}
    />
  ) : (
    <View pointerEvents="none" style={styles.collapseEdgeFade}>
      <Svg
        width="100%"
        height={SCROLL_EDGE_FADE_HEIGHT}
        viewBox={`0 0 100 ${SCROLL_EDGE_FADE_HEIGHT}`}
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id={edgeFadeGradientId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={theme.background} stopOpacity={0.62} />
            <Stop offset="0.5" stopColor={theme.background} stopOpacity={0.22} />
            <Stop offset="1" stopColor={theme.background} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect
          x={0}
          y={0}
          width={100}
          height={SCROLL_EDGE_FADE_HEIGHT}
          fill={`url(#${edgeFadeGradientId})`}
        />
      </Svg>
    </View>
  );

  const renderTopScrim = isWeb ? (
    <View
      pointerEvents="none"
      style={[
        styles.collapseTopScrim,
        {
          height: topScrimHeight,
          opacity: isAnimatedValue ? 1 : 1 - numericProgress,
          backgroundImage: topScrimWebGradient,
        } as unknown as ViewStyle,
      ]}
    />
  ) : (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.collapseTopScrim,
        {
          height: topScrimHeight,
          opacity: isAnimatedValue ? animatedScrimOpacity ?? 1 : 1 - numericProgress,
        },
      ]}
    >
      <Svg
        width="100%"
        height={topScrimHeight}
        viewBox={`0 0 100 ${topScrimHeight}`}
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id={scrimGradientId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={theme.background} stopOpacity={0.66} />
            <Stop offset="0.55" stopColor={theme.background} stopOpacity={0.24} />
            <Stop offset="1" stopColor={theme.background} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect
          x={0}
          y={0}
          width={100}
          height={topScrimHeight}
          fill={`url(#${scrimGradientId})`}
        />
      </Svg>
    </Animated.View>
  );

  return (
    <View
      testID={testID}
      pointerEvents={isScrolled ? 'auto' : 'box-none'}
      style={[styles.collapseHeaderRoot, { height: totalBarHeight }, style]}
    >
      {/* Subtle transparent top safe-area scrim when scrollY < 24 */}
      {renderTopScrim}

      {/* Frosted Liquid Glass compact header bar interpolating from scrollY 24 -> 64 */}
      {isAnimatedValue ? (
        <Animated.View
          pointerEvents={isScrolled ? 'auto' : 'none'}
          style={[
            styles.collapseHeaderBar,
            {
              backgroundColor: barBgColor,
              borderBottomColor: theme.border,
              opacity: animatedProgress ?? 0,
            },
            webGlassBarStyle,
          ]}
        >
          {renderHeaderRow}
          {renderEdgeFade}
        </Animated.View>
      ) : (
        <View
          pointerEvents={isScrolled ? 'auto' : 'none'}
          style={[
            styles.collapseHeaderBar,
            {
              backgroundColor: barBgColor,
              borderBottomColor: theme.border,
              opacity: numericProgress,
            },
            webGlassBarStyle,
          ]}
        >
          {renderHeaderRow}
          {renderEdgeFade}
        </View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  screenRoot: {
    flex: 1,
  },
  sheetRoot: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetPanel: {
    width: '100%',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderTopWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 8,
  },
  sheetPanelWide: {
    maxWidth: 640,
    alignSelf: 'center',
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
  grabberRow: {
    alignItems: 'center',
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  grabber: {
    width: 36,
    height: 4.5,
    borderRadius: radius.full,
  },
  collapseHeaderRoot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
    overflow: 'visible',
  },
  collapseTopScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
  },
  collapseHeaderBar: {
    ...StyleSheet.absoluteFillObject,
    borderBottomWidth: StyleSheet.hairlineWidth,
    overflow: 'visible',
  },
  collapseHeaderContent: {
    height: COLLAPSE_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  collapseHeaderTitle: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '700',
    letterSpacing: -0.2,
    textAlign: 'center',
    flexShrink: 1,
  },
  collapseHeaderRightSlot: {
    position: 'absolute',
    right: 16,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  collapseEdgeFade: {
    position: 'absolute',
    top: '100%',
    left: 0,
    right: 0,
    height: SCROLL_EDGE_FADE_HEIGHT,
  },
  dialogRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  dialogCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: radius.xl,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.24,
    shadowRadius: 32,
    elevation: 18,
  },
  sliderTrack: {
    height: SLIDER_HEIGHT,
    borderRadius: radius.md,
    justifyContent: 'center',
    overflow: 'hidden',
    position: 'relative',
  },
  sliderTrail: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: radius.md,
  },
  sliderLabelWrap: {
    position: 'absolute',
    left: THUMB_SIZE + THUMB_INSET * 2,
    right: THUMB_SIZE + THUMB_INSET * 2,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sliderLabel: {
    ...typography.subhead,
    fontWeight: '600',
    textAlign: 'center',
    letterSpacing: 0.1,
  },
  sliderThumb: {
    position: 'absolute',
    left: THUMB_INSET,
    top: THUMB_INSET,
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.14,
    shadowRadius: 6,
    elevation: 3,
  },
  ringContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  ringCenter: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentedTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    padding: SEGMENT_PADDING,
    minHeight: 40,
    position: 'relative',
    overflow: 'hidden',
  },
  segmentedThumb: {
    position: 'absolute',
    top: SEGMENT_PADDING,
    bottom: SEGMENT_PADDING,
    left: SEGMENT_PADDING,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  segmentedOption: {
    flex: 1,
    minHeight: 32,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  segmentedLabel: {
    ...typography.footnote,
    textAlign: 'center',
  },
});
