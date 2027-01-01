import { useEffect } from 'react';

import type { PowerLogDatabase } from '@/src/db/types';
import { useAppStore } from '@/src/stores/useAppStore';

export function useDatabase(): PowerLogDatabase | null {
  const db = useAppStore((state) => state.db);

  useEffect(() => {
    const state = useAppStore.getState();
    if (!state.db && !state.isInitialized && !state.isInitializing) {
      void state.initialize();
    }
  }, []);

  return db;
}
