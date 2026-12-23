import { Platform, Vibration } from 'react-native';

export type HapticImpactStyle = 'light' | 'medium';

function isWebReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function vibrate(webPattern: number | number[], nativePattern: number | number[]): void {
  try {
    if (Platform.OS === 'web') {
      if (isWebReducedMotion()) {
        return;
      }
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(webPattern);
      }
      return;
    }

    if (typeof Vibration?.vibrate === 'function') {
      Vibration.vibrate(nativePattern);
    }
  } catch {
    // Safely ignore unsupported or blocked vibration environments
  }
}

export function triggerHapticSelection(): void {
  vibrate(8, 8);
}

export function triggerHapticImpact(style: HapticImpactStyle = 'light'): void {
  const duration = style === 'medium' ? 18 : 12;
  vibrate(duration, duration);
}

export function triggerHapticSuccess(): void {
  vibrate([14, 42, 22], [0, 14, 42, 22]);
}

export function triggerHapticWarning(): void {
  vibrate([22, 40, 22], [0, 22, 40, 22]);
}
