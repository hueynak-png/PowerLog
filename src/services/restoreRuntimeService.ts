import { Platform } from 'react-native';

import { getDatabase } from '@/src/db/database';
import {
  clearPersistedActiveSession,
  getPersistedActiveSession,
  useActiveWorkoutStore,
} from '@/src/stores/useActiveWorkoutStore';
import { useSettingsStore } from '@/src/stores/useSettingsStore';
import { useTimerStore } from '@/src/stores/useTimerStore';

export interface ResetClientRuntimeAfterRestoreOptions {
  reloadWeb?: boolean;
}

export const isWorkoutInProgressForRestore = (): boolean => {
  const { isActive } = useActiveWorkoutStore.getState();
  return isActive || Boolean(getPersistedActiveSession());
};

export const resetClientRuntimeAfterRestore = async (
  options?: ResetClientRuntimeAfterRestoreOptions,
): Promise<void> => {
  clearPersistedActiveSession();

  useActiveWorkoutStore.setState({
    session: null,
    exercises: [],
    isActive: false,
  });

  useTimerStore.getState().reset();

  useSettingsStore.setState({
    profile: null,
    maxes: [],
    isLoaded: false,
  });

  try {
    const db = await getDatabase();
    await useSettingsStore.getState().loadSettings(db);
  } catch {
    // Settings hydration should never block displaying the restore result.
  }

  const shouldReloadWeb =
    options?.reloadWeb === true &&
    Platform.OS === 'web' &&
    (typeof process === 'undefined' || !process.env?.JEST_WORKER_ID) &&
    typeof window !== 'undefined' &&
    typeof window.location?.reload === 'function';

  if (shouldReloadWeb) {
    setTimeout(() => {
      try {
        window.location.reload();
      } catch {
        // Ignore reload failures (e.g. blocked navigation).
      }
    }, 150);
  }
};
