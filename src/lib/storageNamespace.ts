import { Platform } from 'react-native';

import { useAuthStore } from '@/src/stores/useAuthStore';

const getSafeLocalStorage = (): Storage | null => {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
};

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
  if (Platform.OS !== 'web' || !userId || !isOwner) {
    return;
  }

  const storage = getSafeLocalStorage();
  if (!storage) return;

  const scoped = scopedStorageKey(baseKey, userId);

  if (scoped === baseKey) {
    return;
  }

  try {
    if (storage.getItem(scoped) === null) {
      const legacy = storage.getItem(baseKey);
      if (legacy !== null) {
        storage.setItem(scoped, legacy);
      }
    }
  } catch {
    // Ignore storage errors (e.g. quota exceeded or disabled storage).
  }
};

export const getLocalStorageItem = (key: string): string | null => {
  const storage = getSafeLocalStorage();
  if (!storage) return null;

  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

export const setLocalStorageItem = (key: string, value: string): void => {
  const storage = getSafeLocalStorage();
  if (!storage) return;

  try {
    storage.setItem(key, value);
  } catch {
    // Ignore storage errors (e.g. private mode or quota exceeded).
  }
};

export const removeLocalStorageItem = (key: string): void => {
  const storage = getSafeLocalStorage();
  if (!storage) return;

  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors.
  }
};

export const getScopedLocalStorageItem = (baseKey: string): string | null => {
  const storage = getSafeLocalStorage();
  if (!storage) return null;

  migrateLegacyLocalStorageKey(baseKey);

  try {
    return storage.getItem(scopedStorageKey(baseKey));
  } catch {
    return null;
  }
};

export const setScopedLocalStorageItem = (baseKey: string, value: string): void => {
  const storage = getSafeLocalStorage();
  if (!storage) return;

  try {
    storage.setItem(scopedStorageKey(baseKey), value);
  } catch {
    // Ignore storage errors.
  }
};

export const removeScopedLocalStorageItem = (baseKey: string): void => {
  const storage = getSafeLocalStorage();
  if (!storage) return;

  try {
    storage.removeItem(scopedStorageKey(baseKey));
  } catch {
    // Ignore storage errors.
  }
};
