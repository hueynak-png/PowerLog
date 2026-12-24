import { Platform } from 'react-native';

import { useAuthStore } from '@/src/stores/useAuthStore';

export const getActiveUserId = (): string | null => useAuthStore.getState().userId;

export const isOwnerUser = (): boolean => {
  const role = useAuthStore.getState().role;
  if (role !== null) {
    return role === 'owner';
  }
  return Platform.OS !== 'web';
};

export const scopedStorageKey = (
  baseKey: string,
  userId: string | null = getActiveUserId()
): string => {
  if (userId && userId.trim().length > 0) {
    return `${baseKey}:${userId.trim()}`;
  }
  return baseKey;
};

export const migrateLegacyLocalStorageKey = (
  baseKey: string,
  userId: string | null = getActiveUserId(),
  isOwner: boolean = isOwnerUser()
): void => {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.localStorage) {
    return;
  }

  if (!userId || !isOwner) {
    return;
  }

  const scoped = scopedStorageKey(baseKey, userId);

  if (scoped === baseKey) {
    return;
  }

  try {
    if (window.localStorage.getItem(scoped) === null) {
      const legacy = window.localStorage.getItem(baseKey);
      if (legacy !== null) {
        window.localStorage.setItem(scoped, legacy);
      }
    }
  } catch {
    // Ignore storage errors (e.g. quota exceeded or disabled storage).
  }
};

export const getScopedLocalStorageItem = (baseKey: string): string | null => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return null;
  }

  migrateLegacyLocalStorageKey(baseKey);

  try {
    return window.localStorage.getItem(scopedStorageKey(baseKey));
  } catch {
    return null;
  }
};

export const setScopedLocalStorageItem = (baseKey: string, value: string): void => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }

  try {
    window.localStorage.setItem(scopedStorageKey(baseKey), value);
  } catch {
    // Ignore storage errors.
  }
};

export const removeScopedLocalStorageItem = (baseKey: string): void => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }

  try {
    window.localStorage.removeItem(scopedStorageKey(baseKey));
  } catch {
    // Ignore storage errors.
  }
};
