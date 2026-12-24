import * as React from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

export const MOTION_DURATION = {
  press: 160,
  tab: 280,
  dialog: 320,
  push: 360,
  sheet: 400,
  sheetExit: 340,
  modal: 400,
  accordionOpen: 440,
  accordionClose: 360,
  celebrate: 440,
  ring: 560,
} as const;

export const MOTION_EASE = {
  smooth: 'cubic-bezier(0.32, 0.72, 0, 1)',
  spring: 'cubic-bezier(0.28, 1.08, 0.42, 1)',
} as const;

function readInitialWebReducedMotion(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = React.useState<boolean>(readInitialWebReducedMotion);

  React.useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return;
      }

      let mq: MediaQueryList | null = null;
      try {
        mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      } catch {
        return;
      }
      if (!mq) {
        return;
      }

      setReduced(Boolean(mq.matches));
      const handleChange = (event: MediaQueryListEvent) => {
        setReduced(Boolean(event.matches));
      };

      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handleChange);
        return () => mq?.removeEventListener('change', handleChange);
      }
      if (typeof mq.addListener === 'function') {
        mq.addListener(handleChange);
        return () => mq?.removeListener(handleChange);
      }
      return;
    }

    let cancelled = false;
    if (typeof AccessibilityInfo?.isReduceMotionEnabled === 'function') {
      AccessibilityInfo.isReduceMotionEnabled()
        .then((enabled) => {
          if (!cancelled) {
            setReduced(Boolean(enabled));
          }
        })
        .catch(() => {});
    }

    const subscription =
      typeof AccessibilityInfo?.addEventListener === 'function'
        ? AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled: boolean) => {
            setReduced(Boolean(enabled));
          })
        : null;

    return () => {
      cancelled = true;
      subscription?.remove?.();
    };
  }, []);

  return reduced;
}
