import initSqlJs, { type Database } from 'sql.js';

import { getActiveUserId, isOwnerUser, scopedStorageKey } from '@/src/lib/storageNamespace';

import { runMigrations } from './migrations';
import { notifyDatabasePersisted } from './persistenceEvents';
import type { PowerLogDatabase } from './types';

const LEGACY_DB_STORAGE_KEY = 'powerlog-db';
const LEGACY_BACKUP_KEY_PREFIX = 'powerlog-db-backup';

const getActiveDbKey = (): string =>
  scopedStorageKey(LEGACY_DB_STORAGE_KEY, getActiveUserId());

const getActiveBackupPrefix = (): string =>
  scopedStorageKey(LEGACY_BACKUP_KEY_PREFIX, getActiveUserId());

const getSqlJsConfig = (): { locateFile: () => string } | undefined => {
  const isJest =
    typeof process !== 'undefined' && Boolean(process.env?.JEST_WORKER_ID);

  if (typeof window !== 'undefined' && !isJest) {
    return { locateFile: () => '/sql-wasm.wasm' };
  }

  return undefined;
};

const loadFromIndexedDB = (key = LEGACY_DB_STORAGE_KEY): Promise<Uint8Array | null> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open('PowerLogStorage', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('databases');
    };
    request.onsuccess = () => {
      const database = request.result;

      let settled = false;

      const closeDatabase = (): void => {
        if (typeof database.close === 'function') {
          database.close();
        }
      };

      const finish = (): void => {
        if (settled) return;
        settled = true;
        closeDatabase();
        resolve(get.result ?? null);
      };

      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        closeDatabase();
        reject(error ?? new Error('IndexedDB read failed'));
      };

      const tx = database.transaction('databases', 'readonly');
      const store = tx.objectStore('databases');
      const get = store.get(key);
      const supportsTransactionCompletion =
        'oncomplete' in tx ||
        typeof (tx as unknown as { addEventListener?: unknown }).addEventListener === 'function';

      tx.oncomplete = finish;
      tx.onerror = () => fail(tx.error);
      tx.onabort = () => fail(tx.error ?? new Error('IndexedDB transaction aborted'));

      get.onsuccess = () => {
        if (!supportsTransactionCompletion) finish();
      };
      get.onerror = () => fail(get.error);
    };
    request.onerror = () => reject(request.error);
  });

const saveToIndexedDB = (data: Uint8Array, key = LEGACY_DB_STORAGE_KEY): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open('PowerLogStorage', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('databases');
    };
    request.onsuccess = () => {
      const database = request.result;

      let settled = false;

      const closeDatabase = (): void => {
        if (typeof database.close === 'function') {
          database.close();
        }
      };

      const succeed = (): void => {
        if (settled) return;
        settled = true;
        closeDatabase();
        resolve();
      };

      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        closeDatabase();
        reject(error ?? new Error('IndexedDB write failed'));
      };

      const tx = database.transaction('databases', 'readwrite');
      const store = tx.objectStore('databases');
      const supportsTransactionCompletion =
        'oncomplete' in tx ||
        typeof (tx as unknown as { addEventListener?: unknown }).addEventListener === 'function';

      tx.oncomplete = succeed;
      tx.onerror = () => fail(tx.error);
      tx.onabort = () => fail(tx.error ?? new Error('IndexedDB transaction aborted'));

      const put = store.put(data, key);
      put.onsuccess = () => {
        if (!supportsTransactionCompletion) succeed();
      };
      put.onerror = () => fail(put.error);
    };
    request.onerror = () => reject(request.error);
  });

let activeSqlDb: Database | null = null;
let swapActiveSqlDb: ((next: Database) => void) | null = null;
let activeWrapper: PowerLogDatabase | null = null;
let activeDbKey: string | null = null;

const createWebDatabase = async (targetKey: string): Promise<PowerLogDatabase> => {
  const SQL = await initSqlJs(getSqlJsConfig());

  let savedData = await loadFromIndexedDB(targetKey);
  if (!savedData && targetKey !== LEGACY_DB_STORAGE_KEY && isOwnerUser()) {
    const legacyData = await loadFromIndexedDB(LEGACY_DB_STORAGE_KEY);
    if (legacyData) {
      await saveToIndexedDB(legacyData, targetKey);
      savedData = legacyData;
    }
  }

  let db = savedData ? new SQL.Database(savedData) : new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');

  let batchDepth = 0;
  let batchDirty = false;

  const persist = async (): Promise<void> => {
    const data = db.export();
    await saveToIndexedDB(data, targetKey);
    notifyDatabasePersisted();
  };

  const runWrite = async (fn: () => void): Promise<void> => {
    fn();
    if (batchDepth > 0) {
      batchDirty = true;
      return;
    }
    await persist();
  };

  const wrapper: PowerLogDatabase = {
    execAsync: async (sql: string) => {
      await runWrite(() => db.run(sql));
    },

    runAsync: async (sql: string, params?: unknown[]) => {
      await runWrite(() => {
        const stmt = db.prepare(sql);
        try {
          stmt.bind(params as never[] | undefined);
          stmt.step();
        } finally {
          stmt.free();
        }
      });
      const changesResult = db.exec('SELECT changes() as c');
      const changes = changesResult[0]?.values[0]?.[0] as number ?? 0;
      const lastIdResult = db.exec('SELECT last_insert_rowid() as id');
      const lastInsertRowId = lastIdResult[0]?.values[0]?.[0] as number ?? 0;
      return { changes, lastInsertRowId };
    },

    getFirstAsync: async <T>(sql: string, params?: unknown[]): Promise<T | null> => {
      const stmt = db.prepare(sql);
      if (params && params.length > 0) stmt.bind(params as never[]);
      if (!stmt.step()) { stmt.free(); return null; }
      const columns = stmt.getColumnNames();
      const values = stmt.get();
      stmt.free();
      const obj: Record<string, unknown> = {};
      columns.forEach((col, i) => { obj[col] = values[i]; });
      return obj as T;
    },

    getAllAsync: async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
      const stmt = db.prepare(sql);
      if (params && params.length > 0) stmt.bind(params as never[]);
      const results: T[] = [];
      while (stmt.step()) {
        const columns = stmt.getColumnNames();
        const values = stmt.get();
        const obj: Record<string, unknown> = {};
        columns.forEach((col, i) => { obj[col] = values[i]; });
        results.push(obj as T);
      }
      stmt.free();
      return results;
    },

    withBatchAsync: async <T>(fn: () => Promise<T>): Promise<T> => {
      const isOuterBatch = batchDepth === 0;
      let enteredBatch = false;
      let transactionStarted = false;

      try {
        if (isOuterBatch) {
          batchDirty = false;
          db.run('BEGIN TRANSACTION');
          transactionStarted = true;
        }

        batchDepth += 1;
        enteredBatch = true;
        const result = await fn();
        batchDepth -= 1;

        if (isOuterBatch) {
          db.run('COMMIT');
          transactionStarted = false;
          if (batchDirty) {
            batchDirty = false;
            await persist();
          }
        }

        return result;
      } catch (error) {
        if (enteredBatch) batchDepth -= 1;
        if (isOuterBatch && transactionStarted) {
          try {
            db.run('ROLLBACK');
          } catch {
            // Preserve the original failure; a rollback error is secondary.
          }
          batchDirty = false;
        }
        throw error;
      }
    },
  };

  activeSqlDb = db;
  swapActiveSqlDb = (next: Database) => {
    db = next;
    activeSqlDb = next;
  };
  activeWrapper = wrapper;
  activeDbKey = targetKey;

  return wrapper;
};

const runMigrationsForDatabase = async (db: PowerLogDatabase): Promise<void> => {
  if (db.withBatchAsync) {
    await db.withBatchAsync(() => runMigrations(db));
  } else {
    await runMigrations(db);
  }
};

let databasePromise: Promise<PowerLogDatabase> | null = null;

export const getDatabase = async (): Promise<PowerLogDatabase> => {
  const targetKey = getActiveDbKey();

  if (databasePromise && activeDbKey === targetKey) {
    return databasePromise;
  }

  if (activeDbKey && activeDbKey !== targetKey) {
    if (activeSqlDb) {
      try {
        activeSqlDb.close();
      } catch {
        // Ignore close errors while switching between user databases.
      }
    }
    activeSqlDb = null;
    swapActiveSqlDb = null;
    activeWrapper = null;
    databasePromise = null;
  }

  activeDbKey = targetKey;
  const pending = createWebDatabase(targetKey);
  databasePromise = pending;

  try {
    return await pending;
  } catch (error) {
    if (databasePromise === pending) {
      databasePromise = null;
      activeDbKey = null;
    }
    throw error;
  }
};

export const exportDatabaseSnapshot = async (): Promise<Uint8Array> => {
  await getDatabase();
  const data = await loadFromIndexedDB(getActiveDbKey());
  if (!data) throw new Error('No local database snapshot found.');
  return data;
};

export const createDatabaseSnapshotBackup = async (snapshot?: Uint8Array): Promise<{ backupId: string; createdAt: string }> => {
  const data = snapshot ?? await exportDatabaseSnapshot();
  const createdAt = new Date().toISOString();
  const backupId = `${getActiveBackupPrefix()}-${createdAt}`;
  await saveToIndexedDB(data, backupId);
  return { backupId, createdAt };
};

export const replaceDatabaseSnapshot = async (data: Uint8Array): Promise<void> => {
  const SQL = await initSqlJs(getSqlJsConfig());
  const validationDb = new SQL.Database(data);

  try {
    validationDb.run('PRAGMA foreign_keys = ON');
    validationDb.exec('SELECT 1');
  } finally {
    validationDb.close();
  }

  const targetKey = getActiveDbKey();
  await saveToIndexedDB(data, targetKey);

  if (activeWrapper && activeSqlDb && swapActiveSqlDb && activeDbKey === targetKey) {
    const oldDb = activeSqlDb;
    const nextDb = new SQL.Database(data);
    nextDb.run('PRAGMA foreign_keys = ON');
    oldDb.close();
    swapActiveSqlDb(nextDb);
    await runMigrationsForDatabase(activeWrapper);
    return;
  }

  databasePromise = null;
  activeDbKey = null;
  const nextDb = await getDatabase();
  await runMigrationsForDatabase(nextDb);
};
