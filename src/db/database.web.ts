import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';

import { getActiveUserId, isOwnerUser, scopedStorageKey } from '@/src/lib/storageNamespace';

import { runMigrations } from './migrations';
import {
  isPersistenceNotificationSuppressed,
  notifyDatabasePersisted,
} from './persistenceEvents';
import type { PowerLogDatabase } from './types';

const IDB_NAME = 'PowerLogStorage';
const IDB_STORE = 'databases';
const LEGACY_DB_STORAGE_KEY = 'powerlog-db';
const LEGACY_BACKUP_KEY_PREFIX = 'powerlog-db-backup';
const DB_LOCK_PREFIX = 'powerlog-db-lock:';
const DB_SYNC_CHANNEL_NAME = 'powerlog-db-sync';
const DB_REVISION_KEY_PREFIX = 'powerlog-db-rev:';
const MAX_LOCAL_BACKUPS = 5;

type DbSyncMessage = {
  type: 'db-updated';
  dbKey: string;
  revision: number;
  senderId: string;
};

const createTabSenderId = (): string => {
  const cryptoApi =
    typeof globalThis !== 'undefined'
      ? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
      : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID();
    } catch {
      // Fall through to random id.
    }
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const TAB_SENDER_ID = createTabSenderId();
const localRevisions = new Map<string, number>();
const appliedRevisions = new Map<string, number>();
const bypassedLockKeys = new Map<string, number>();

let storagePersistenceRequested = false;
let syncChannel: BroadcastChannel | null = null;
let syncChannelCtor: unknown = null;
let lastBackupTimestamp = '';
let sameMsBackupSeq = 0;

const getActiveDbKey = (): string =>
  scopedStorageKey(LEGACY_DB_STORAGE_KEY, getActiveUserId());

const getActiveBackupPrefix = (): string =>
  scopedStorageKey(LEGACY_BACKUP_KEY_PREFIX, getActiveUserId());

const requestPersistentStorageOnce = (): void => {
  if (storagePersistenceRequested) return;
  storagePersistenceRequested = true;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.storage?.persist === 'function') {
      void navigator.storage.persist().catch(() => undefined);
    }
  } catch {
    // Best-effort only.
  }
};

const runWithLockBypass = async <T>(dbKey: string, fn: () => Promise<T>): Promise<T> => {
  bypassedLockKeys.set(dbKey, (bypassedLockKeys.get(dbKey) ?? 0) + 1);
  try {
    return await fn();
  } finally {
    const remaining = (bypassedLockKeys.get(dbKey) ?? 1) - 1;
    if (remaining <= 0) {
      bypassedLockKeys.delete(dbKey);
    } else {
      bypassedLockKeys.set(dbKey, remaining);
    }
  }
};

const withDbLock = async <T>(dbKey: string, fn: () => Promise<T>): Promise<T> => {
  if ((bypassedLockKeys.get(dbKey) ?? 0) > 0) {
    return fn();
  }

  const locks =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          locks?: {
            request?: <R>(name: string, callback: () => Promise<R> | R) => Promise<R>;
          };
        }).locks
      : undefined;

  if (locks && typeof locks.request === 'function') {
    return locks.request(`${DB_LOCK_PREFIX}${dbKey}`, () => fn());
  }

  return fn();
};

const readDbRevision = (dbKey: string): number => {
  let stored = 0;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(`${DB_REVISION_KEY_PREFIX}${dbKey}`);
      if (raw != null) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          stored = parsed;
        }
      }
    }
  } catch {
    // Ignore localStorage read errors.
  }
  return Math.max(stored, localRevisions.get(dbKey) ?? 0);
};

const bumpDbRevision = (dbKey: string): number => {
  const next = readDbRevision(dbKey) + 1;
  localRevisions.set(dbKey, next);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(`${DB_REVISION_KEY_PREFIX}${dbKey}`, String(next));
    }
  } catch {
    // Ignore localStorage write errors.
  }
  return next;
};

let activePeerReloader: ((revision: number) => void) | null = null;

const handleSyncMessage = (data: unknown): void => {
  if (!data || typeof data !== 'object') return;
  const msg = data as Partial<DbSyncMessage>;
  if (
    msg.type !== 'db-updated' ||
    typeof msg.dbKey !== 'string' ||
    typeof msg.revision !== 'number' ||
    !Number.isFinite(msg.revision) ||
    typeof msg.senderId !== 'string'
  ) {
    return;
  }
  if (msg.senderId === TAB_SENDER_ID) return;
  if (msg.dbKey !== activeDbKey) return;
  if (msg.revision <= (appliedRevisions.get(msg.dbKey) ?? 0)) return;

  activePeerReloader?.(msg.revision);
};

const ensureSyncChannel = (): BroadcastChannel | null => {
  if (typeof BroadcastChannel !== 'function') {
    return null;
  }
  if (syncChannel && syncChannelCtor === BroadcastChannel) {
    return syncChannel;
  }
  if (syncChannel) {
    try {
      syncChannel.close();
    } catch {
      // Ignore close errors.
    }
    syncChannel = null;
    syncChannelCtor = null;
  }
  try {
    const channel = new BroadcastChannel(DB_SYNC_CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => {
      handleSyncMessage(event.data);
    };
    // Node.js's BroadcastChannel keeps the event loop alive when a listener is
    // attached; unref() is a no-op in browsers and prevents Jest worker hangs.
    (channel as unknown as { unref?: () => void }).unref?.();
    syncChannel = channel;
    syncChannelCtor = BroadcastChannel;
    return channel;
  } catch {
    return null;
  }
};

const publishDbUpdated = (dbKey: string): void => {
  const revision = bumpDbRevision(dbKey);
  appliedRevisions.set(dbKey, revision);
  const channel = ensureSyncChannel();
  if (!channel) return;
  try {
    const message: DbSyncMessage = {
      type: 'db-updated',
      dbKey,
      revision,
      senderId: TAB_SENDER_ID,
    };
    channel.postMessage(message);
  } catch {
    // Ignore BroadcastChannel postMessage errors.
  }
};

const getSqlJsConfig = (): { locateFile: () => string } | undefined => {
  const isJest =
    typeof process !== 'undefined' && Boolean(process.env?.JEST_WORKER_ID);

  if (typeof window !== 'undefined' && !isJest) {
    return { locateFile: () => '/sql-wasm.wasm' };
  }

  return undefined;
};

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

/** Singleton sql.js loader shared across DB init, snapshot validation, and backup inspection. */
export const loadSqlJs = (): Promise<SqlJsStatic> => {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs(getSqlJsConfig()).catch((error) => {
      sqlJsPromise = null;
      throw error;
    });
  }
  return sqlJsPromise;
};

const openPowerLogIndexedDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      try {
        request.result.createObjectStore(IDB_STORE);
      } catch {
        // Store already exists.
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });

const closeIndexedDbSafely = (database: IDBDatabase): void => {
  if (typeof database.close === 'function') {
    database.close();
  }
};

const loadFromIndexedDB = async (key = LEGACY_DB_STORAGE_KEY): Promise<Uint8Array | null> => {
  const database = await openPowerLogIndexedDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    let hasReadResult = false;
    let readResult: Uint8Array | null = null;
    let txCompleted = false;

    const tryFinish = (): void => {
      if (settled || !hasReadResult) return;
      if (supportsTransactionCompletion && !txCompleted) return;
      settled = true;
      closeIndexedDbSafely(database);
      resolve(readResult);
    };

    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      closeIndexedDbSafely(database);
      reject(error ?? new Error('IndexedDB read failed'));
    };

    const tx = database.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const get = store.get(key);
    const supportsTransactionCompletion =
      'oncomplete' in tx ||
      typeof (tx as unknown as { addEventListener?: unknown }).addEventListener === 'function';

    tx.oncomplete = () => {
      txCompleted = true;
      tryFinish();
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error ?? new Error('IndexedDB transaction aborted'));

    get.onsuccess = () => {
      hasReadResult = true;
      readResult = get.result ?? null;
      tryFinish();
    };
    get.onerror = () => fail(get.error);
  });
};

const saveToIndexedDB = async (data: Uint8Array, key = LEGACY_DB_STORAGE_KEY): Promise<void> => {
  const database = await openPowerLogIndexedDb();
  return new Promise((resolve, reject) => {
    let settled = false;

    const succeed = (): void => {
      if (settled) return;
      settled = true;
      closeIndexedDbSafely(database);
      resolve();
    };

    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      closeIndexedDbSafely(database);
      reject(error ?? new Error('IndexedDB write failed'));
    };

    const tx = database.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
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
  });
};

export const getLocalBackupKeyPrefix = (): string => `${getActiveBackupPrefix()}-`;

export const readIndexedDbSnapshot = async (key?: string): Promise<Uint8Array | null> =>
  loadFromIndexedDB(key ?? getActiveDbKey());

export const listLocalBackupKeys = async (): Promise<string[]> => {
  const backupKeyPrefix = getLocalBackupKeyPrefix();
  const database = await openPowerLogIndexedDb();
  return new Promise((resolve, reject) => {
    let settled = false;
    let hasKeys = false;
    let txCompleted = false;
    let resultKeys: string[] = [];

    const tryFinish = (): void => {
      if (settled || !hasKeys) return;
      if (supportsTransactionCompletion && !txCompleted) return;
      settled = true;
      closeIndexedDbSafely(database);
      resolve(resultKeys);
    };

    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      closeIndexedDbSafely(database);
      reject(error ?? new Error('IndexedDB key listing failed'));
    };

    const tx = database.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const req = store.getAllKeys();
    const supportsTransactionCompletion =
      'oncomplete' in tx ||
      typeof (tx as unknown as { addEventListener?: unknown }).addEventListener === 'function';

    tx.oncomplete = () => {
      txCompleted = true;
      tryFinish();
    };
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error ?? new Error('IndexedDB transaction aborted'));

    req.onsuccess = () => {
      const rawKeys = Array.isArray(req.result) ? req.result : [];
      resultKeys = rawKeys
        .filter((k): k is string => typeof k === 'string' && k.startsWith(backupKeyPrefix))
        .sort((a, b) => b.localeCompare(a));
      hasKeys = true;
      tryFinish();
    };
    req.onerror = () => fail(req.error);
  });
};

const pruneIndexedDbBackups = async (prefix: string, maxKeep = MAX_LOCAL_BACKUPS): Promise<void> => {
  let database: IDBDatabase;
  try {
    database = await openPowerLogIndexedDb();
  } catch {
    return;
  }

  return new Promise((resolve) => {
    let settled = false;

    const done = (): void => {
      if (settled) return;
      settled = true;
      closeIndexedDbSafely(database);
      resolve();
    };

    try {
      const tx = database.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      if (typeof store.getAllKeys !== 'function' || typeof store.delete !== 'function') {
        done();
        return;
      }

      const supportsTransactionCompletion =
        'oncomplete' in tx ||
        typeof (tx as unknown as { addEventListener?: unknown }).addEventListener === 'function';

      tx.oncomplete = done;
      tx.onerror = done;
      tx.onabort = done;

      const getAllKeysReq = store.getAllKeys();
      getAllKeysReq.onerror = done;
      getAllKeysReq.onsuccess = () => {
        const rawKeys = Array.isArray(getAllKeysReq.result) ? getAllKeysReq.result : [];
        const keyPrefix = `${prefix}-`;
        const matchingKeys = rawKeys
          .filter((key): key is string => typeof key === 'string' && key.startsWith(keyPrefix))
          .sort();

        if (matchingKeys.length <= maxKeep) {
          if (!supportsTransactionCompletion) done();
          return;
        }

        const toDelete = matchingKeys.slice(0, matchingKeys.length - maxKeep);
        let remaining = toDelete.length;
        const onDeleteSettled = () => {
          remaining -= 1;
          if (!supportsTransactionCompletion && remaining <= 0) {
            done();
          }
        };

        for (const key of toDelete) {
          try {
            const delReq = store.delete(key);
            delReq.onsuccess = onDeleteSettled;
            delReq.onerror = onDeleteSettled;
          } catch {
            onDeleteSettled();
          }
        }
      };
    } catch {
      done();
    }
  });
};

let activeSqlDb: Database | null = null;
let swapActiveSqlDb: ((next: Database) => void) | null = null;
let activeWrapper: PowerLogDatabase | null = null;
let activeDbKey: string | null = null;
let activeFlushPersist: (() => Promise<void>) | null = null;
let dbSwitchGeneration = 0;
let dbLifecycleChain: Promise<void> = Promise.resolve();

const createWebDatabase = async (
  targetKey: string,
  generation: number,
): Promise<PowerLogDatabase> => {
  requestPersistentStorageOnce();
  ensureSyncChannel();

  const SQL = await loadSqlJs();

  let savedData = await withDbLock(targetKey, async () => {
    let loaded = await loadFromIndexedDB(targetKey);
    if (!loaded && targetKey !== LEGACY_DB_STORAGE_KEY && isOwnerUser()) {
      const legacyData = await loadFromIndexedDB(LEGACY_DB_STORAGE_KEY);
      if (legacyData) {
        await saveToIndexedDB(legacyData, targetKey);
        loaded = legacyData;
      }
    }
    appliedRevisions.set(targetKey, readDbRevision(targetKey));
    return loaded;
  });

  let db = savedData ? new SQL.Database(savedData) : new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');

  if (generation !== dbSwitchGeneration) {
    try {
      db.close();
    } catch {
      // Ignore close errors for a superseded connection.
    }
    return getDatabase();
  }

  let batchDepth = 0;
  let batchDirty = false;
  let pendingNotify = false;
  let persistQueue: Promise<void> = Promise.resolve();
  let pendingPersistPromise: Promise<void> | null = null;
  let persistInFlightCount = 0;
  let pendingPeerRevision = 0;
  let peerReloadInFlight = false;

  const isIdleForPeerReload = (): boolean =>
    batchDepth === 0 && persistInFlightCount === 0 && pendingPersistPromise === null;

  const maybeReloadFromPeer = async (): Promise<void> => {
    if (peerReloadInFlight || !isIdleForPeerReload()) return;
    if (pendingPeerRevision <= (appliedRevisions.get(targetKey) ?? 0)) return;
    if (generation !== dbSwitchGeneration || activeDbKey !== targetKey) return;

    peerReloadInFlight = true;
    try {
      while (
        pendingPeerRevision > (appliedRevisions.get(targetKey) ?? 0) &&
        isIdleForPeerReload() &&
        generation === dbSwitchGeneration &&
        activeDbKey === targetKey
      ) {
        const targetRevision = pendingPeerRevision;
        await withDbLock(targetKey, async () => {
          if (
            !isIdleForPeerReload() ||
            generation !== dbSwitchGeneration ||
            activeDbKey !== targetKey ||
            targetRevision <= (appliedRevisions.get(targetKey) ?? 0)
          ) {
            return;
          }

          const latestBytes = await loadFromIndexedDB(targetKey);
          if (!latestBytes) return;
          if (
            !isIdleForPeerReload() ||
            generation !== dbSwitchGeneration ||
            activeDbKey !== targetKey
          ) {
            return;
          }

          const nextDb = new SQL.Database(latestBytes);
          nextDb.run('PRAGMA foreign_keys = ON');
          const previousDb = db;
          db = nextDb;
          activeSqlDb = nextDb;
          try {
            previousDb.close();
          } catch {
            // Ignore close errors on superseded DB.
          }
          appliedRevisions.set(targetKey, Math.max(targetRevision, readDbRevision(targetKey)));
        });
      }
    } catch {
      // Peer-tab hot reload is best-effort.
    } finally {
      peerReloadInFlight = false;
    }
  };

  const persist = (): Promise<void> => {
    if (pendingPersistPromise) {
      return pendingPersistPromise;
    }

    const scheduled: Promise<void> = persistQueue
      .catch(() => undefined)
      .then(async () => {
        if (pendingPersistPromise === scheduled) {
          pendingPersistPromise = null;
        }
        persistInFlightCount += 1;
        try {
          await withDbLock(targetKey, async () => {
            const data = db.export();
            // sql.js db.export() closes and reopens the underlying SQLite handle,
            // resetting PRAGMA foreign_keys back to OFF; re-enable it immediately.
            db.run('PRAGMA foreign_keys = ON');
            await saveToIndexedDB(data, targetKey);
            publishDbUpdated(targetKey);
          });
        } finally {
          persistInFlightCount -= 1;
        }
        const shouldNotify = pendingNotify;
        pendingNotify = false;
        if (shouldNotify) {
          notifyDatabasePersisted();
        }
        if (pendingPeerRevision > (appliedRevisions.get(targetKey) ?? 0) && isIdleForPeerReload()) {
          void maybeReloadFromPeer();
        }
      });

    pendingPersistPromise = scheduled;
    persistQueue = scheduled;
    return scheduled;
  };

  const flushPersist = async (): Promise<void> => {
    let current = persistQueue;
    while (true) {
      await current.catch(() => undefined);
      if (persistQueue === current) break;
      current = persistQueue;
    }
  };

  const runWrite = async <T>(fn: () => T): Promise<T> => {
    const result = fn();
    if (!isPersistenceNotificationSuppressed()) {
      pendingNotify = true;
    }
    if (batchDepth > 0) {
      batchDirty = true;
      return result;
    }
    await persist();
    return result;
  };

  const wrapper: PowerLogDatabase = {
    execAsync: async (sql: string) => {
      await runWrite(() => db.run(sql));
    },

    runAsync: async (sql: string, params?: unknown[]) => {
      return runWrite(() => {
        const stmt = db.prepare(sql);
        try {
          stmt.bind(params as never[] | undefined);
          stmt.step();
        } finally {
          stmt.free();
        }
        const changesResult = db.exec('SELECT changes() as c');
        const changes = (changesResult[0]?.values[0]?.[0] as number) ?? 0;
        const lastIdResult = db.exec('SELECT last_insert_rowid() as id');
        const lastInsertRowId = (lastIdResult[0]?.values[0]?.[0] as number) ?? 0;
        return { changes, lastInsertRowId };
      });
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
        enteredBatch = false;

        if (isOuterBatch) {
          db.run('COMMIT');
          transactionStarted = false;
          if (batchDirty) {
            batchDirty = false;
            await persist();
          } else if (pendingPeerRevision > (appliedRevisions.get(targetKey) ?? 0) && isIdleForPeerReload()) {
            void maybeReloadFromPeer();
          }
        }

        return result;
      } catch (error) {
        if (enteredBatch) {
          batchDepth = Math.max(0, batchDepth - 1);
          enteredBatch = false;
        }
        if (isOuterBatch && transactionStarted) {
          try {
            db.run('ROLLBACK');
          } catch {
            // Preserve the original failure; a rollback error is secondary.
          }
          batchDirty = false;
        }
        if (isOuterBatch && pendingPeerRevision > (appliedRevisions.get(targetKey) ?? 0) && isIdleForPeerReload()) {
          void maybeReloadFromPeer();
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
  activeFlushPersist = flushPersist;
  activePeerReloader = (revision: number) => {
    pendingPeerRevision = Math.max(pendingPeerRevision, revision);
    if (isIdleForPeerReload()) {
      void maybeReloadFromPeer();
    }
  };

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

  const isSwitching = Boolean(activeDbKey && activeDbKey !== targetKey);
  const prevFlush = isSwitching ? activeFlushPersist : null;
  const prevSqlDb = isSwitching ? activeSqlDb : null;

  if (isSwitching) {
    activeSqlDb = null;
    swapActiveSqlDb = null;
    activeWrapper = null;
    activeFlushPersist = null;
    activePeerReloader = null;
    databasePromise = null;
  }

  activeDbKey = targetKey;
  const generation = ++dbSwitchGeneration;

  const previousLifecycle = dbLifecycleChain;
  let releaseLifecycle: () => void = () => undefined;
  dbLifecycleChain = new Promise<void>((resolve) => {
    releaseLifecycle = resolve;
  });

  const pending = (async (): Promise<PowerLogDatabase> => {
    try {
      await previousLifecycle.catch(() => undefined);
      if (isSwitching) {
        if (prevFlush) {
          await prevFlush().catch(() => undefined);
        }
        if (prevSqlDb) {
          try {
            prevSqlDb.close();
          } catch {
            // Ignore close errors while switching between user databases.
          }
        }
      }
    } finally {
      releaseLifecycle();
    }

    if (generation !== dbSwitchGeneration) {
      return getDatabase();
    }

    return createWebDatabase(targetKey, generation);
  })();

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

export const getActiveDatabase = (): PowerLogDatabase | null => activeWrapper;

export const exportDatabaseSnapshot = async (): Promise<Uint8Array> => {
  await getDatabase();
  await activeFlushPersist?.();
  const data = await loadFromIndexedDB(getActiveDbKey());
  if (!data) throw new Error('No local database snapshot found.');
  return data;
};

export const createDatabaseSnapshotBackup = async (snapshot?: Uint8Array): Promise<{ backupId: string; createdAt: string }> => {
  const data = snapshot ?? await exportDatabaseSnapshot();
  const createdAt = new Date().toISOString();
  const prefix = getActiveBackupPrefix();
  let backupId = `${prefix}-${createdAt}`;
  if (createdAt === lastBackupTimestamp) {
    sameMsBackupSeq += 1;
    backupId = `${prefix}-${createdAt}-${String(sameMsBackupSeq).padStart(3, '0')}`;
  } else {
    lastBackupTimestamp = createdAt;
    sameMsBackupSeq = 0;
  }
  await saveToIndexedDB(data, backupId);
  await pruneIndexedDbBackups(prefix, MAX_LOCAL_BACKUPS).catch(() => undefined);
  return { backupId, createdAt };
};

export const replaceDatabaseSnapshot = async (data: Uint8Array): Promise<void> => {
  const SQL = await loadSqlJs();
  const validationDb = new SQL.Database(data);

  try {
    validationDb.run('PRAGMA foreign_keys = ON');
    validationDb.exec('SELECT 1');
  } finally {
    validationDb.close();
  }

  const targetKey = getActiveDbKey();
  await activeFlushPersist?.().catch(() => undefined);

  await withDbLock(targetKey, async () => {
    await saveToIndexedDB(data, targetKey);

    if (activeWrapper && activeSqlDb && swapActiveSqlDb && activeDbKey === targetKey) {
      const oldDb = activeSqlDb;
      const nextDb = new SQL.Database(data);
      nextDb.run('PRAGMA foreign_keys = ON');
      oldDb.close();
      swapActiveSqlDb(nextDb);
      await runWithLockBypass(targetKey, () => runMigrationsForDatabase(activeWrapper!));
      publishDbUpdated(targetKey);
      return;
    }

    if (activeSqlDb) {
      try {
        activeSqlDb.close();
      } catch {
        // Ignore close errors while replacing snapshot.
      }
    }
    dbSwitchGeneration += 1;
    activeSqlDb = null;
    swapActiveSqlDb = null;
    activeWrapper = null;
    activeFlushPersist = null;
    activePeerReloader = null;
    databasePromise = null;
    activeDbKey = null;

    await runWithLockBypass(targetKey, async () => {
      const nextDb = await getDatabase();
      await runMigrationsForDatabase(nextDb);
    });
    publishDbUpdated(targetKey);
  });
};
