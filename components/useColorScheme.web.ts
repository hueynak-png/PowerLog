import { useSyncExternalStore } from 'react';
import { useThemeStore } from '@/src/stores/useThemeStore';

const colorSchemeQuery = '(prefers-color-scheme: dark)';

const getColorScheme = (): 'light' | 'dark' => {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return 'light';
  }

  return window.matchMedia(colorSchemeQuery).matches ? 'dark' : 'light';
};

const subscribe = (callback: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return () => {};
  }

  const mediaQueryList = window.matchMedia(colorSchemeQuery);

  if (mediaQueryList.addEventListener) {
    mediaQueryList.addEventListener('change', callback);
    return () => mediaQueryList.removeEventListener('change', callback);
  }

  mediaQueryList.addListener(callback);
  return () => mediaQueryList.removeListener(callback);
};

export function useColorScheme(): 'light' | 'dark' {
  const mode = useThemeStore((state) => state.mode);
  const systemScheme = useSyncExternalStore<'light' | 'dark'>(subscribe, getColorScheme, () => 'light');
  return mode === 'system' ? systemScheme : mode;
}
