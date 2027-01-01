import { getDatabase } from '@/src/db/database';
import {
  hydrateAthleteCoachProfile,
  invalidateAthleteCoachProfileCache,
} from '@/src/services/athleteCoachContextService';
import {
  clearPersistedActiveSession,
  getPersistedActiveSession,
  useActiveWorkoutStore,
} from '@/src/stores/useActiveWorkoutStore';
import { useAppStore } from '@/src/stores/useAppStore';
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

  invalidateAthleteCoachProfileCache();

  try {
    const db = await getDatabase();
    useAppStore.getState().setDatabase(db);
    await Promise.all([
      useSettingsStore.getState().loadSettings(db),
      hydrateAthleteCoachProfile(db),
    ]);
  } catch {
    // Settings / coach profile hydration should never block displaying the restore result.
  }

  const shouldReloadWeb =
    options?.reloadWeb === true &&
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
