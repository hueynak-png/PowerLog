import { Platform } from 'react-native';
import initSqlJs from 'sql.js';

import {
  createDatabaseSnapshotBackup,
  getDatabase,
  replaceDatabaseSnapshot,
} from '@/src/db/database';
import { CURRENT_SCHEMA_VERSION } from '@/src/db/migrations';
import { validateDatabaseSnapshot } from '@/src/db/snapshot';
import { getActiveUserId, scopedStorageKey } from '@/src/lib/storageNamespace';

import { runLocalDatabaseReplacement } from './autoSyncService.web';

const IDB_NAME = 'PowerLogStorage';
const IDB_STORE = 'databases';

const getCurrentDbKey = (): string =>
  scopedStorageKey('powerlog-db', getActiveUserId());

const getBackupKeyPrefix = (): string =>
  `${scopedStorageKey('powerlog-db-backup', getActiveUserId())}-`;

export interface DatabaseSnapshotMeta {
  sizeBytes: number;
  programCount: number;
  workoutSessionCount: number;
}

function assertWeb(): void {
  if (Platform.OS !== 'web') {
    throw new Error('backupRecoveryService is only available on web platform.');
  }
}

function getSqlJsConfig(): { locateFile: (file: string) => string } | undefined {
  const isJest =
    typeof process !== 'undefined' && Boolean(process.env?.JEST_WORKER_ID);
  if (typeof window !== 'undefined' && !isJest) {
    return { locateFile: () => '/sql-wasm.wasm' };
  }
  return undefined;
}

function closeIndexedDB(db: IDBDatabase): void {
  try {
    db.close();
  } catch {
    // Ignore close failures — the connection is being discarded anyway.
  }
}

function openIndexedDB(mode: 'readonly' | 'readwrite'): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(IDB_STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      try {
        db.transaction(IDB_STORE, mode);
        resolve(db);
      } catch {
        closeIndexedDB(db);
        reject(new Error('Failed to create transaction'));
      }
    };
    request.onerror = () => reject(request.error);
  });
}

function loadFromIndexedDB(key: string): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(IDB_STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      let settled = false;

      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const get = store.get(key);
      get.onsuccess = () => {
        settled = true;
        resolve((get.result as Uint8Array | undefined) ?? null);
      };
      get.onerror = () => {
        settled = true;
        reject(get.error);
      };
      tx.oncomplete = () => closeIndexedDB(db);
      tx.onabort = () => {
        closeIndexedDB(db);
        if (!settled) {
          reject(new Error('IndexedDB transaction aborted'));
        }
      };
    };
    request.onerror = () => reject(request.error);
  });
}

export async function listBackupKeys(): Promise<string[]> {
  assertWeb();
  const backupKeyPrefix = getBackupKeyPrefix();
  const idb = await openIndexedDB('readonly');
  return new Promise((resolve, reject) => {
    let settled = false;

    const tx = idb.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const req = store.getAllKeys();
    req.onsuccess = () => {
      settled = true;
      const keys = (req.result as string[]).filter((k) =>
        k.startsWith(backupKeyPrefix),
      );
      keys.sort((a, b) => b.localeCompare(a));
      resolve(keys);
    };
    req.onerror = () => {
      settled = true;
      reject(req.error);
    };
    tx.oncomplete = () => closeIndexedDB(idb);
    tx.onabort = () => {
      closeIndexedDB(idb);
      if (!settled) {
        reject(new Error('IndexedDB transaction aborted'));
      }
    };
  });
}

export async function getBackupMeta(
  key: string,
): Promise<(DatabaseSnapshotMeta & { createdAt: string }) | null> {
  assertWeb();
  const bytes = await loadFromIndexedDB(key);
  if (!bytes) return null;

  const createdAt = key.replace(getBackupKeyPrefix(), '');
  return { createdAt, ...(await getSnapshotMeta(bytes)) };
}

export async function restoreFromBackup(
  backupKey: string,
): Promise<{ preRestoreBackupId: string }> {
  assertWeb();
  const bytes = await loadFromIndexedDB(backupKey);
  if (!bytes) {
    throw new Error(`Backup not found: ${backupKey}`);
  }

  // Validate the snapshot before touching the live database or creating a
  // pre-restore backup so a corrupt/incompatible file cannot clobber state.
  await validateDatabaseSnapshot(bytes, CURRENT_SCHEMA_VERSION);

  // Quiesce automatic sync around the replacement and re-baseline delta sync afterwards so the
  // restored rows are not pushed to the cloud as a mass diff.
  return runLocalDatabaseReplacement(async () => {
    const originalBytes = await loadFromIndexedDB(getCurrentDbKey());
    const { backupId } = await createDatabaseSnapshotBackup();

    try {
      await replaceDatabaseSnapshot(bytes);
    } catch (error) {
      if (originalBytes) {
        try {
          await replaceDatabaseSnapshot(originalBytes);
        } catch (rollbackError) {
          throw new Error(
            `Failed to restore backup and rollback failed: ${
              rollbackError instanceof Error
                ? rollbackError.message
                : 'unknown error'
            }`,
          );
        }
      }
      throw error;
    }

    return { preRestoreBackupId: backupId };
  }, getDatabase);
}

export async function countCompletedWorkouts(): Promise<number> {
  if (Platform.OS !== 'web') return 0;
  const bytes = await loadFromIndexedDB(getCurrentDbKey());
  if (!bytes) return 0;

  const SQL = await initSqlJs(getSqlJsConfig());
  const db = new SQL.Database(bytes);
  try {
    const result = db.exec(
      'SELECT COUNT(*) as cnt FROM workout_sessions WHERE ended_at IS NOT NULL',
    );
    return (result[0]?.values[0]?.[0] as number | undefined) ?? 0;
  } finally {
    db.close();
  }
}

export async function getCurrentDbMeta(): Promise<DatabaseSnapshotMeta | null> {
  assertWeb();
  const bytes = await loadFromIndexedDB(getCurrentDbKey());
  if (!bytes) return null;

  return getSnapshotMeta(bytes);
}

async function getSnapshotMeta(bytes: Uint8Array): Promise<DatabaseSnapshotMeta> {
  const SQL = await initSqlJs(getSqlJsConfig());
  const db = new SQL.Database(bytes);
  try {
    const programResult = db.exec('SELECT COUNT(*) FROM programs');
    const workoutSessionResult = db.exec('SELECT COUNT(*) FROM workout_sessions');
    const programCount =
      (programResult[0]?.values[0]?.[0] as number | undefined) ?? 0;
    const workoutSessionCount =
      (workoutSessionResult[0]?.values[0]?.[0] as number | undefined) ?? 0;

    return {
      sizeBytes: bytes.byteLength,
      programCount,
      workoutSessionCount,
    };
  } finally {
    db.close();
  }
}
