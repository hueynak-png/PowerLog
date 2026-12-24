import * as React from 'react';
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { MOTION_DURATION, MOTION_EASE, useReducedMotion } from '../../theme/motion';

export interface AnimatedAccordionProps {
  expanded: boolean;
  children: React.ReactNode;
  /** Duration in ms when opening (defaults to MOTION_DURATION.accordionOpen = 440) */
  openDuration?: number;
  /** Duration in ms when closing (defaults to MOTION_DURATION.accordionClose = 360) */
  closeDuration?: number;
  /** If true, unmounts children after the collapse animation finishes to keep heavy lists lean. Default false. */
  unmountOnCollapse?: boolean;
  /** Optional style applied to the inner content wrapper */
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

interface ResolvedAnimatedAccordionProps {
  expanded: boolean;
  children: React.ReactNode;
  openDuration: number;
  closeDuration: number;
  unmountOnCollapse: boolean;
  contentStyle?: StyleProp<ViewStyle> | undefined;
  testID?: string | undefined;
}

/** Small buffer past the CSS transition length before we consider the panel settled. */
const SETTLE_BUFFER_MS = 40;

/* -------------------------------------------------------------------------- */
/*                                    Web                                     */
/* -------------------------------------------------------------------------- */

type DivProps = React.HTMLAttributes<HTMLDivElement> & {
  'data-testid'?: string;
  ref?: React.Ref<HTMLDivElement>;
};

function WebAnimatedAccordion({
  expanded,
  children,
  openDuration,
  closeDuration,
  unmountOnCollapse,
  contentStyle,
  testID,
}: ResolvedAnimatedAccordionProps): React.ReactElement | null {
  const reducedMotion = useReducedMotion();

  const [heightStyle, setHeightStyle] = React.useState<string>(() =>
    expanded ? 'auto' : '0px',
  );
  const [visualOpen, setVisualOpen] = React.useState<boolean>(expanded);
  const [isSettledClosed, setIsSettledClosed] = React.useState<boolean>(() => !expanded);
  const [isAnimating, setIsAnimating] = React.useState<boolean>(false);
  const [shouldRenderState, setShouldRenderState] = React.useState<boolean>(() =>
    unmountOnCollapse ? expanded : true,
  );

  const outerRef = React.useRef<HTMLDivElement | null>(null);
  const innerRef = React.useRef<HTMLDivElement | null>(null);

  const hasMountedRef = React.useRef(false);
  const prevExpandedRef = React.useRef(expanded);
  const prevReducedMotionRef = React.useRef(reducedMotion);

  const openDurationRef = React.useRef(openDuration);
  const closeDurationRef = React.useRef(closeDuration);
  const unmountOnCollapseRef = React.useRef(unmountOnCollapse);

  openDurationRef.current = openDuration;
  closeDurationRef.current = closeDuration;
  unmountOnCollapseRef.current = unmountOnCollapse;

  const shouldRender = unmountOnCollapse ? shouldRenderState : true;

  React.useEffect(() => {
    const expandedChanged = prevExpandedRef.current !== expanded;
    const reducedMotionChanged = prevReducedMotionRef.current !== reducedMotion;

    prevExpandedRef.current = expanded;
    prevReducedMotionRef.current = reducedMotion;

    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }

    if (!expandedChanged) {
      // A reduced-motion change only needs handling when it turns ON. Turning it
      // OFF should not replay an already-settled open panel.
      if (!reducedMotionChanged || !reducedMotion) {
        return;
      }
    }

    let rafHandle: number | null = null;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const cleanup = () => {
      cancelled = true;
      if (rafHandle !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafHandle);
        rafHandle = null;
      }
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
    };

    if (expanded) {
      // Ensure the DOM exists before measuring when we were unmounted.
      if (unmountOnCollapseRef.current) {
        setShouldRenderState(true);
      }

      if (reducedMotion) {
        setHeightStyle('auto');
        setVisualOpen(true);
        setIsSettledClosed(false);
        setIsAnimating(false);
        return cleanup;
      }

      const startHeight = outerRef.current ? outerRef.current.offsetHeight : 0;
      setIsSettledClosed(false);
      setIsAnimating(true);
      setHeightStyle(`${startHeight}px`);
      setVisualOpen(false);

      if (typeof requestAnimationFrame !== 'function') {
        setHeightStyle('auto');
        setVisualOpen(true);
        setIsAnimating(false);
        return cleanup;
      }

      let frameAttempts = 0;

      const openFrame = () => {
        rafHandle = null;
        if (cancelled) {
          return;
        }

        // If the element was just mounted by shouldRender, give React one more
        // frame to commit the DOM node before measuring.
        if (!innerRef.current && !outerRef.current && frameAttempts < 1) {
          frameAttempts += 1;
          rafHandle = requestAnimationFrame(openFrame);
          return;
        }

        const targetHeight = innerRef.current?.scrollHeight ?? 0;

        // Force the collapsed layout to commit before flipping to the target
        // height so the browser starts a real transition from 0.
        void outerRef.current?.offsetHeight;

        setHeightStyle(targetHeight > 0 ? `${targetHeight}px` : 'auto');
        setVisualOpen(true);

        settleTimer = setTimeout(() => {
          settleTimer = null;
          if (cancelled) {
            return;
          }
          setHeightStyle('auto');
          setIsAnimating(false);
        }, openDurationRef.current + SETTLE_BUFFER_MS);
      };

      rafHandle = requestAnimationFrame(openFrame);
      return cleanup;
    }

    if (reducedMotion) {
      setHeightStyle('0px');
      setVisualOpen(false);
      setIsSettledClosed(true);
      setIsAnimating(false);
      if (unmountOnCollapseRef.current) {
        setShouldRenderState(false);
      }
      return cleanup;
    }

    // Lock the exact current visible pixel height synchronously, force a reflow, then
    // restore transition explicitly before flipping to 0px. Zero 1-frame jump on collapse
    // or mid-animation reversal.
    const currentHeight =
      outerRef.current?.offsetHeight || innerRef.current?.scrollHeight || 0;

    const outer = outerRef.current;
    if (outer) {
      outer.style.transition = 'none';
      outer.style.height = `${currentHeight}px`;
      void outer.offsetHeight;
      outer.style.transition = `height ${closeDurationRef.current}ms ${MOTION_EASE.smooth}`;
    }

    setIsSettledClosed(false);
    setIsAnimating(true);
    setVisualOpen(false);
    setHeightStyle('0px');

    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (cancelled) {
        return;
      }
      setIsAnimating(false);
      setIsSettledClosed(true);
      if (unmountOnCollapseRef.current) {
        setShouldRenderState(false);
      }
    }, closeDurationRef.current + SETTLE_BUFFER_MS);

    return cleanup;
  }, [expanded, reducedMotion]);

  if (!shouldRender) {
    return null;
  }

  const outerStyle: React.CSSProperties = {
    overflow: 'hidden',
    contain: 'layout style' as React.CSSProperties['contain'],
    height: heightStyle,
    transition: reducedMotion
      ? 'none'
      : `height ${visualOpen ? openDuration : closeDuration}ms ${MOTION_EASE.smooth}`,
    willChange: isAnimating ? 'height' : 'auto',
  };

  const innerStyle: React.CSSProperties = {
    opacity: visualOpen ? 1 : 0,
    transform: visualOpen ? 'translate3d(0, 0, 0)' : 'translate3d(0, -6px, 0)',
    backfaceVisibility: 'hidden',
    WebkitBackfaceVisibility: 'hidden',
    willChange: isAnimating ? 'transform, opacity' : 'auto',
    transition: reducedMotion
      ? 'none'
      : visualOpen
        ? `opacity ${Math.round(openDuration * 0.72)}ms ${MOTION_EASE.smooth} 45ms, transform ${openDuration}ms ${MOTION_EASE.smooth}`
        : `opacity ${Math.round(closeDuration * 0.55)}ms ease-out, transform ${closeDuration}ms ${MOTION_EASE.smooth}`,
    pointerEvents: visualOpen ? 'auto' : 'none',
    visibility: visualOpen || !isSettledClosed ? 'visible' : 'hidden',
  };

  const outerProps: DivProps = {
    ref: outerRef,
    style: outerStyle,
    'aria-hidden': !visualOpen,
  };

  const innerProps: DivProps = {
    ref: innerRef,
    style: innerStyle,
  };

  if (testID !== undefined) {
    outerProps['data-testid'] = testID;
  }

  // Raw DOM nodes (via React.createElement) are used for the measured clipping
  // wrapper + GPU-composited content layer so animation styling survives React
  // Native Web style normalization.
  return React.createElement(
    'div',
    outerProps,
    React.createElement(
      'div',
      innerProps,
      <View style={contentStyle}>{children}</View>,
    ),
  );
}

/* -------------------------------------------------------------------------- */
/*                                   Native                                   */
/* -------------------------------------------------------------------------- */

const nativeStyles = StyleSheet.create({
  clip: {
    overflow: 'hidden',
  },
  collapsed: {
    height: 0,
  },
});

function NativeAnimatedAccordion({
  expanded,
  children,
  openDuration,
  closeDuration,
  unmountOnCollapse,
  contentStyle,
  testID,
}: ResolvedAnimatedAccordionProps): React.ReactElement | null {
  const reducedMotion = useReducedMotion();

  const [progress] = React.useState(() => new Animated.Value(expanded ? 1 : 0));
  const [shouldRender, setShouldRender] = React.useState<boolean>(() =>
    unmountOnCollapse ? expanded : true,
  );
  const [isSettledClosed, setIsSettledClosed] = React.useState<boolean>(() => !expanded);
  const hasMountedRef = React.useRef(false);

  React.useEffect(() => {
    // The initial Animated.Value / state already reflect the starting `expanded` value.
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }

    if (expanded) {
      setShouldRender(true);
      setIsSettledClosed(false);
    }

    const toValue = expanded ? 1 : 0;
    const duration = reducedMotion ? 0 : expanded ? openDuration : closeDuration;

    let animation: Animated.CompositeAnimation | null = null;

    if (reducedMotion) {
      progress.setValue(toValue);
    } else {
      animation = Animated.timing(progress, {
        toValue,
        duration,
        easing: Easing.bezier(0.32, 0.72, 0, 1),
        useNativeDriver: true,
      });
      animation.start();
    }

    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    if (!expanded) {
      const settleDelay = reducedMotion ? 0 : duration;

      if (unmountOnCollapse) {
        settleTimer = setTimeout(() => {
          setShouldRender(false);
        }, settleDelay);
      } else {
        settleTimer = setTimeout(() => {
          setIsSettledClosed(true);
        }, settleDelay);
      }
    }

    return () => {
      animation?.stop();
      if (settleTimer !== null) {
        clearTimeout(settleTimer);
      }
    };
  }, [expanded, openDuration, closeDuration, unmountOnCollapse, reducedMotion, progress]);

  if (!expanded && !shouldRender) {
    return null;
  }

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [-8, 0],
  });

  const collapsed = !expanded && !unmountOnCollapse && isSettledClosed;

  return (
    <Animated.View
      testID={testID}
      pointerEvents={expanded ? 'auto' : 'none'}
      style={[
        nativeStyles.clip,
        { opacity: progress, transform: [{ translateY }] },
        collapsed ? nativeStyles.collapsed : null,
      ]}
    >
      <View style={contentStyle}>{children}</View>
    </Animated.View>
  );
}

/* -------------------------------------------------------------------------- */
/*                                  Public                                    */
/* -------------------------------------------------------------------------- */

export function AnimatedAccordion({
  expanded,
  children,
  openDuration = MOTION_DURATION.accordionOpen,
  closeDuration = MOTION_DURATION.accordionClose,
  unmountOnCollapse = false,
  contentStyle,
  testID,
}: AnimatedAccordionProps): React.ReactElement | null {
  const resolved: ResolvedAnimatedAccordionProps = {
    expanded,
    children,
    openDuration,
    closeDuration,
    unmountOnCollapse,
    contentStyle,
    testID,
  };

  if (Platform.OS === 'web') {
    return <WebAnimatedAccordion {...resolved} />;
  }

  return <NativeAnimatedAccordion {...resolved} />;
}

export default AnimatedAccordion;
