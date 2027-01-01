import { create } from 'zustand';

import { getDatabase, initDatabase, type PowerLogDatabase } from '@/src/db';
import { hydrateAthleteCoachProfile } from '@/src/services/athleteCoachContextService';

import { useSettingsStore } from './useSettingsStore';

interface AppState {
  db: PowerLogDatabase | null;
  isInitialized: boolean;
  isInitializing: boolean;
  error: string | null;
  initialize: () => Promise<void>;
  setDatabase: (db: PowerLogDatabase | null) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  db: null,
  isInitialized: false,
  isInitializing: false,
  error: null,

  setDatabase: (db) => set({ db }),

  initialize: async () => {
    if (get().isInitialized || get().isInitializing) {
      return;
    }

    set({ isInitializing: true, error: null });

    try {
      await initDatabase();

      const db = await getDatabase();
      await Promise.all([
        useSettingsStore.getState().loadSettings(db),
        hydrateAthleteCoachProfile(db),
      ]);

      set({ db, isInitialized: true, isInitializing: false, error: null });
    } catch (error) {
      set({
        db: null,
        isInitialized: false,
        isInitializing: false,
        error: error instanceof Error ? error.message : 'Failed to initialize app.',
      });
    }
  },
}));

export type { AppState };
