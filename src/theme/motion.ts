import * as React from 'react';
import { AccessibilityInfo, Platform } from 'react-native';

export const MOTION_DURATION = {
  press: 120,
  tab: 190,
  dialog: 220,
  push: 260,
  sheet: 280,
  modal: 300,
  celebrate: 320,
  ring: 420,
} as const;

export const MOTION_EASE = {
  smooth: 'cubic-bezier(0.22, 1, 0.36, 1)',
  spring: 'cubic-bezier(0.24, 1.12, 0.44, 1)',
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
