import type { PowerLogDatabase } from './types';

type DatabasePersistedListener = () => void;
type ActiveDatabaseGetter = () => PowerLogDatabase | null;

const listeners = new Set<DatabasePersistedListener>();
let activeDatabaseGetter: ActiveDatabaseGetter | null = null;

export const subscribeToDatabasePersisted = (listener: DatabasePersistedListener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const notifyDatabasePersisted = (): void => {
  for (const listener of listeners) listener();
};

export const registerActiveDatabaseGetter = (getter: ActiveDatabaseGetter): void => {
  activeDatabaseGetter = getter;
};

export const getRegisteredActiveDatabase = (): PowerLogDatabase | null =>
  activeDatabaseGetter ? activeDatabaseGetter() : null;
