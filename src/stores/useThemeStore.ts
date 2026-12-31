import { create } from 'zustand';

export type ThemeMode = 'system' | 'light' | 'dark';

export const THEME_MODE_STORAGE_KEY = 'ironbase-theme-mode';

const isThemeMode = (value: string | null): value is ThemeMode =>
  value === 'system' || value === 'light' || value === 'dark';

const readInitialMode = (): ThemeMode => {
  if (typeof window === 'undefined') {
    return 'system';
  }

  try {
    if (!window.localStorage) {
      return 'system';
    }

    const stored = window.localStorage.getItem(THEME_MODE_STORAGE_KEY);
    return isThemeMode(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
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
    if (typeof window !== 'undefined') {
      try {
        window.localStorage?.setItem(THEME_MODE_STORAGE_KEY, mode);
      } catch {
        // Ignore storage failures (e.g. private mode or quota errors).
      }
    }

    syncWebDocumentTheme(mode);
    set({ mode });
  },
}));
