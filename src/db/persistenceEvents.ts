type DatabasePersistedListener = () => void;

const listeners = new Set<DatabasePersistedListener>();
let suppressedDepth = 0;

export const subscribeToDatabasePersisted = (listener: DatabasePersistedListener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const isPersistenceNotificationSuppressed = (): boolean => suppressedDepth > 0;

/**
 * Runs internal SQLite bookkeeping writes (e.g. `_sync_state` / `_sync_row_fingerprints`
 * and applied remote delta ops) without triggering `markSyncDirty()` auto-sync loops.
 */
export const runWithoutPersistenceNotification = async <T>(fn: () => Promise<T>): Promise<T> => {
  suppressedDepth += 1;
  try {
    return await fn();
  } finally {
    suppressedDepth = Math.max(0, suppressedDepth - 1);
  }
};

export const notifyDatabasePersisted = (): void => {
  for (const listener of listeners) listener();
};
