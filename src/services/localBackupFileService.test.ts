import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';
import initSqlJs from 'sql.js/dist/sql-asm.js';

import {
  createDatabaseSnapshotBackup,
  exportDatabaseSnapshot,
  getDatabase,
  replaceDatabaseSnapshot,
} from '@/src/db/database';
import { createTables } from '@/src/db/schema';
import type { PowerLogDatabase } from '@/src/db/types';
import { getScopedLocalStorageItem } from '@/src/lib/storageNamespace';

import {
  captureTableState,
  clearDeltaSyncState,
  diffFingerprintsToOps,
  loadDeltaSyncState,
  saveDeltaSyncState,
  syncDeltaWithCloud,
} from './deltaSyncService';
import { importBackupFile } from './localBackupService';

jest.mock('@/src/db/database', () => ({
  createDatabaseSnapshotBackup: jest.fn(),
  exportDatabaseSnapshot: jest.fn(),
  getActiveDatabase: jest.fn(() => null),
  getDatabase: jest.fn(),
  getLocalBackupKeyPrefix: jest.fn(() => 'powerlog-db-backup-'),
  listLocalBackupKeys: jest.fn(async () => []),
  loadSqlJs: jest.fn(() => require('sql.js/dist/sql-asm.js')()),
  readIndexedDbSnapshot: jest.fn(async () => null),
  replaceDatabaseSnapshot: jest.fn(),
}));

const createTestDb = async (): Promise<PowerLogDatabase> => {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  raw.run('PRAGMA foreign_keys = ON');
  const normalize = (params?: unknown[]) =>
    (params ?? []).map((value) => (value === undefined ? null : value)) as (string | number | null | Uint8Array)[];
  const getAllAsync = async <T,>(sql: string, params?: unknown[]): Promise<T[]> => {
    const stmt = raw.prepare(sql);
    stmt.bind(normalize(params));
    const rows: T[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as T);
    stmt.free();
    return rows;
  };
  const db = {
    runAsync: async (sql: string, params?: unknown[]) => {
      raw.run(sql, normalize(params));
      return { changes: raw.getRowsModified(), lastInsertRowId: 0 };
    },
    getAllAsync,
    getFirstAsync: async <T,>(sql: string, params?: unknown[]) => (await getAllAsync<T>(sql, params))[0] ?? null,
    execAsync: async (sql: string) => {
      raw.exec(sql);
    },
  } as unknown as PowerLogDatabase;
  await createTables(db);
  return db;
};

const jsonResponse = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** Cloud delta log whose head (seq 21) is an op from another device. */
const createCloud = () => {
  const pushes: unknown[] = [];
  const fetchImpl = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/sync/delta/pull')) {
      const sinceSeq = Number(new URL(url, 'http://localhost').searchParams.get('sinceSeq'));
      const ops = sinceSeq < 21
        ? [{
          seq: 21,
          id: 'phone-op',
          tableName: 'rest_days',
          rowId: '2026-01-01',
          opType: 'delete',
          payload: null,
          updatedAt: '2026-12-28T00:00:00.000Z',
          clientId: 'phone',
        }]
        : [];
      return jsonResponse({ data: { ops, nextSeq: ops.length ? 21 : sinceSeq, latestSeq: 21, hasMore: false } });
    }
    if (url.includes('/api/sync/delta/push')) {
      pushes.push(JSON.parse(String(init?.body ?? '{}')));
      return jsonResponse({ data: { accepted: 1, latestSeq: 22 } });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as jest.MockedFunction<typeof fetch>;
  return { fetchImpl, pushes };
};

const createValidSnapshotBytes = async (): Promise<Uint8Array> => {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  raw.exec(`
    CREATE TABLE schema_version (version INTEGER NOT NULL);
    INSERT INTO schema_version (version) VALUES (22);
    CREATE TABLE profile (id TEXT PRIMARY KEY);
    CREATE TABLE workout_sessions (id TEXT PRIMARY KEY);
  `);
  const bytes = raw.export();
  raw.close();
  return bytes;
};

const preRestoreBackup = { backupId: 'pre-restore', createdAt: '2026-12-28T12:00:00.000Z' };

describe('local backup file import', () => {
  const storage = new Map<string, string>();
  const originalWindow = globalThis.window;
  let db: PowerLogDatabase;
  let backupFile: File;

  beforeEach(async () => {
    storage.clear();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
          removeItem: (key: string) => storage.delete(key),
        },
      },
    });
    jest.replaceProperty(Platform, 'OS', 'web');

    db = await createTestDb();
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
      DELETE FROM schema_version;
      INSERT INTO schema_version (version) VALUES (22);
      INSERT INTO bodyweight_entries (id, date, bodyweight) VALUES ('bw-old-1', '2026-12-01', 82);
      INSERT INTO bodyweight_entries (id, date, bodyweight) VALUES ('bw-old-2', '2026-12-02', 81.5);
    `);
    const validBytes = await createValidSnapshotBytes();
    backupFile = { arrayBuffer: async () => validBytes.buffer.slice(validBytes.byteOffset, validBytes.byteOffset + validBytes.byteLength) } as unknown as File;
    // The device is fully synced with the cloud before the import.
    await clearDeltaSyncState(db);
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 20, fingerprints: (await captureTableState(db)).fingerprints });

    jest.mocked(getDatabase).mockResolvedValue(db);
    jest.mocked(exportDatabaseSnapshot).mockResolvedValue(new Uint8Array([1]));
    jest.mocked(createDatabaseSnapshotBackup).mockResolvedValue(preRestoreBackup);
    jest.mocked(replaceDatabaseSnapshot).mockImplementation(async () => {
      // The imported file holds a different data set than the device had.
      await db.execAsync(`
        DELETE FROM bodyweight_entries;
        INSERT INTO bodyweight_entries (id, date, bodyweight) VALUES ('bw-restored', '2026-11-30', 83);
      `);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
  });

  it('re-baselines delta sync after the import so the next sync pushes 0 ops', async () => {
    const staleState = await loadDeltaSyncState(db);
    const cloud = createCloud();
    jest.spyOn(globalThis, 'fetch').mockImplementation(cloud.fetchImpl);

    await expect(importBackupFile(backupFile)).resolves.toEqual(preRestoreBackup);
    expect(getScopedLocalStorageItem('ironbase-delta-sync-state-v1')).toBeNull();

    // Without the rebaseline, the stale baseline would push the import as a mass diff.
    expect(diffFingerprintsToOps(staleState, await captureTableState(db))).toHaveLength(3);
    expect(await loadDeltaSyncState(db)).toMatchObject({
      initialized: true, lastSeq: 21, fingerprints: (await captureTableState(db)).fingerprints,
    });

    const result = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(result).toMatchObject({ pushedOps: 0, appliedRemoteOps: 0 });
    expect(cloud.pushes).toEqual([]);
    expect(await db.getAllAsync('SELECT id FROM bodyweight_entries')).toEqual([{ id: 'bw-restored' }]);
  });

  it('still restores locally when the cloud is unreachable and skips superseded ops once it is back', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(importBackupFile(backupFile)).resolves.toEqual(preRestoreBackup);
    expect(getScopedLocalStorageItem('ironbase-delta-sync-state-v1')).toBeNull();

    expect(await loadDeltaSyncState(db)).toMatchObject({
      initialized: true,
      lastSeq: 20,
      fingerprints: (await captureTableState(db)).fingerprints,
      pendingCursorAdvance: true,
    });
    const cloud = createCloud();
    const result = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(result).toMatchObject({ pushedOps: 0, appliedRemoteOps: 0, latestSeq: 21 });
    expect((await loadDeltaSyncState(db)).pendingCursorAdvance).toBeUndefined();
  });

  it('rolls back and leaves the delta baseline untouched when the replacement fails', async () => {
    const before = await loadDeltaSyncState(db);
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    jest.mocked(replaceDatabaseSnapshot)
      .mockRejectedValueOnce(new Error('IndexedDB write failed'))
      .mockResolvedValueOnce(undefined);

    await expect(importBackupFile(backupFile)).rejects.toThrow('IndexedDB write failed');

    expect(replaceDatabaseSnapshot).toHaveBeenLastCalledWith(new Uint8Array([1]));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await loadDeltaSyncState(db)).toEqual(before);
  });
});
