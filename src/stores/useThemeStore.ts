import { create } from 'zustand';

import {
  getLocalStorageItem,
  setLocalStorageItem,
} from '@/src/lib/storageNamespace';

export type ThemeMode = 'system' | 'light' | 'dark';

export const THEME_MODE_STORAGE_KEY = 'ironbase-theme-mode';

const isThemeMode = (value: string | null): value is ThemeMode =>
  value === 'system' || value === 'light' || value === 'dark';

const readInitialMode = (): ThemeMode => {
  const stored = getLocalStorageItem(THEME_MODE_STORAGE_KEY);
  return isThemeMode(stored) ? stored : 'system';
};

export const syncWebDocumentTheme = (mode: ThemeMode): void => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  const isDark =
    mode === 'dark' ||
    (mode === 'system' &&
      Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));

  document.documentElement.classList.toggle('powerlog-dark', isDark);
  document.documentElement.classList.toggle('powerlog-light', mode === 'light');
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
};

export const useThemeStore = create<{
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}>((set) => ({
  mode: readInitialMode(),
  setMode: (mode) => {
    setLocalStorageItem(THEME_MODE_STORAGE_KEY, mode);
    syncWebDocumentTheme(mode);
    set({ mode });
  },
}));
