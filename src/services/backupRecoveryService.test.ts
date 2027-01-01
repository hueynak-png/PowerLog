import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));
jest.mock('@/src/db/database', () => {
  const actual = jest.requireActual('@/src/db/database.web') as Record<string, unknown>;
  return {
    ...actual,
    createDatabaseSnapshotBackup: jest.fn(),
    exportDatabaseSnapshot: jest.fn(),
    getDatabase: jest.fn(),
    replaceDatabaseSnapshot: jest.fn(),
  };
});
jest.mock('@/src/db/snapshot', () => {
  const actual = jest.requireActual('@/src/db/snapshot') as Record<string, unknown>;
  return {
    ...actual,
    validateDatabaseSnapshot: jest.fn(),
    validateLocalDatabaseSnapshot: jest.fn(async () => ({ schemaVersion: 22 })),
  };
});

import initSqlJs from 'sql.js';

import {
  createDatabaseSnapshotBackup,
  exportDatabaseSnapshot,
  getDatabase,
  replaceDatabaseSnapshot,
} from '@/src/db/database';
import { createTables } from '@/src/db/schema';
import { validateDatabaseSnapshot } from '@/src/db/snapshot';
import type { PowerLogDatabase } from '@/src/db/types';

import {
  countCompletedWorkouts,
  getBackupMeta,
  getCurrentDbMeta,
  restoreFromBackup,
} from './localBackupService';
import {
  captureTableState,
  clearDeltaSyncState,
  diffFingerprintsToOps,
  loadDeltaSyncState,
  saveDeltaSyncState,
  syncDeltaWithCloud,
} from './deltaSyncService';

const CURRENT_DB_KEY = 'powerlog-db';
const backupKey = 'powerlog-db-backup-2026-07-24T00:00:00.000Z';
const storedDatabases = new Map<string, Uint8Array>();

const createIndexedDbMock = () => ({
  open: () => {
    const request: Record<string, unknown> = {};
    queueMicrotask(() => {
      request.result = {
        createObjectStore: () => undefined,
        close: jest.fn(),
        transaction: () => {
          const transaction: Record<string, unknown> = {
            objectStore: () => ({
              get: (key: string) => {
                const getRequest: Record<string, unknown> = {};
                queueMicrotask(() => {
                  getRequest.result = storedDatabases.get(key);
                  (getRequest.onsuccess as (() => void) | undefined)?.();
                });
                return getRequest;
              },
              getAllKeys: () => {
                const getRequest: Record<string, unknown> = {};
                queueMicrotask(() => {
                  getRequest.result = [...storedDatabases.keys()];
                  (getRequest.onsuccess as (() => void) | undefined)?.();
                });
                return getRequest;
              },
            }),
          };
          queueMicrotask(() => {
            (transaction.oncomplete as (() => void) | undefined)?.();
          });
          return transaction;
        },
      };
      (request.onsuccess as (() => void) | undefined)?.();
    });
    return request;
  },
});

const createSnapshot = async (
  programCount: number,
  workoutSessionCount: number,
): Promise<Uint8Array> => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.exec('CREATE TABLE schema_version (version INTEGER NOT NULL)');
  db.run('INSERT INTO schema_version (version) VALUES (?)', [22]);
  db.exec('CREATE TABLE profile (id TEXT PRIMARY KEY)');
  db.exec('CREATE TABLE programs (id TEXT PRIMARY KEY)');
  db.exec('CREATE TABLE workout_sessions (id TEXT PRIMARY KEY)');

  for (let index = 0; index < programCount; index += 1) {
    db.run('INSERT INTO programs (id) VALUES (?)', [`program-${index}`]);
  }
  for (let index = 0; index < workoutSessionCount; index += 1) {
    db.run('INSERT INTO workout_sessions (id) VALUES (?)', [`workout-${index}`]);
  }

  const bytes = db.export();
  db.close();
  return bytes;
};

describe('backup recovery metadata', () => {
  beforeAll(() => {
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: createIndexedDbMock(),
    });
  });

  beforeEach(() => {
    storedDatabases.clear();
  });

  it('reports plans without implying that a database with no workout sessions is empty', async () => {
    const bytes = await createSnapshot(1, 0);
    storedDatabases.set(CURRENT_DB_KEY, bytes);

    await expect(getCurrentDbMeta()).resolves.toEqual({
      sizeBytes: bytes.byteLength,
      programCount: 1,
      workoutSessionCount: 0,
    });
  });

  it('reports workout session counts when they exist', async () => {
    const bytes = await createSnapshot(1, 2);
    storedDatabases.set(CURRENT_DB_KEY, bytes);

    await expect(getCurrentDbMeta()).resolves.toMatchObject({
      programCount: 1,
      workoutSessionCount: 2,
    });
  });

  it('reports plan and workout counts for a pre-restore local backup without changing its bytes', async () => {
    const bytes = await createSnapshot(3, 4);
    const originalBytes = Uint8Array.from(bytes);
    storedDatabases.set(backupKey, bytes);

    await expect(getBackupMeta(backupKey)).resolves.toEqual({
      createdAt: '2026-07-24T00:00:00.000Z',
      sizeBytes: bytes.byteLength,
      programCount: 3,
      workoutSessionCount: 4,
    });
    expect(storedDatabases.get(backupKey)).toEqual(originalBytes);
  });

  it('reports an empty plan and workout count explicitly for a schema-only database', async () => {
    const bytes = await createSnapshot(0, 0);
    storedDatabases.set(CURRENT_DB_KEY, bytes);

    await expect(getCurrentDbMeta()).resolves.toMatchObject({
      programCount: 0,
      workoutSessionCount: 0,
    });
  });

  describe('restoreFromBackup', () => {
    const storage = new Map<string, string>();
    const originalWindow = globalThis.window;

    const createLiveDb = async (): Promise<PowerLogDatabase> => {
      const SQL = await initSqlJs();
      const raw = new SQL.Database();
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

    beforeEach(() => {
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
    });

    afterEach(() => {
      jest.restoreAllMocks();
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    });

    it('re-baselines delta sync after restoring a local backup so the next sync pushes 0 ops', async () => {
      const live = await createLiveDb();
      await live.execAsync(`
        CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
        DELETE FROM schema_version;
        INSERT INTO schema_version (version) VALUES (22);
        INSERT INTO maxes (id, lift_type, one_rm, source, date) VALUES ('max-current', 'squat', 180, 'manual', '2026-12-20');
        INSERT INTO rest_days (date, reason, created_at) VALUES ('2026-12-21', 'current', '2026-12-21T00:00:00.000Z');
      `);
      await saveDeltaSyncState(live, { initialized: true, lastSeq: 30, fingerprints: (await captureTableState(live)).fingerprints });
      const staleState = await loadDeltaSyncState(live);

      const currentBytes = await createSnapshot(2, 2);
      storedDatabases.set(backupKey, await createSnapshot(1, 1));
      storedDatabases.set(CURRENT_DB_KEY, currentBytes);
      jest.mocked(getDatabase).mockResolvedValue(live);
      jest.mocked(exportDatabaseSnapshot).mockResolvedValue(currentBytes);
      jest.mocked(validateDatabaseSnapshot).mockResolvedValue({ schemaVersion: 22 });
      jest.mocked(createDatabaseSnapshotBackup).mockResolvedValue({ backupId: 'pre-restore', createdAt: 'now' });
      jest.mocked(replaceDatabaseSnapshot).mockImplementation(async () => {
        await live.execAsync(`
          DELETE FROM maxes;
          DELETE FROM rest_days;
          INSERT INTO maxes (id, lift_type, one_rm, source, date) VALUES ('max-backup', 'squat', 170, 'manual', '2026-07-24');
        `);
      });
      const pushes: unknown[] = [];
      const fetchImpl = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/push')) {
          pushes.push(JSON.parse(String(init?.body ?? '{}')));
          return new Response(JSON.stringify({ data: { accepted: 1, latestSeq: 33 } }));
        }
        const sinceSeq = Number(new URL(url, 'http://localhost').searchParams.get('sinceSeq'));
        const ops = sinceSeq < 32
          ? [{ seq: 32, id: 'phone-op', tableName: 'rest_days', rowId: '2026-12-21', opType: 'delete', payload: null, updatedAt: 'x', clientId: 'phone' }]
          : [];
        return new Response(JSON.stringify({ data: { ops, nextSeq: ops.length ? 32 : sinceSeq, latestSeq: 32, hasMore: false } }));
      }) as unknown as jest.MockedFunction<typeof fetch>;
      jest.spyOn(globalThis, 'fetch').mockImplementation(fetchImpl);

      await expect(restoreFromBackup(backupKey)).resolves.toEqual({ preRestoreBackupId: 'pre-restore' });

      expect(diffFingerprintsToOps(staleState, await captureTableState(live)).length).toBeGreaterThan(0);
      expect(await loadDeltaSyncState(live)).toMatchObject({
        initialized: true, lastSeq: 32, fingerprints: (await captureTableState(live)).fingerprints,
      });
      const result = await syncDeltaWithCloud(live, { fetchImpl, clientId: 'desktop' });
      expect(result).toMatchObject({ pushedOps: 0, appliedRemoteOps: 0 });
      expect(pushes).toEqual([]);
    });

    it('counts completed workouts directly from the live open database without reloading IndexedDB', async () => {
      const live = await createLiveDb();
      await live.execAsync(`
        INSERT INTO workout_sessions (id, date, started_at, ended_at) VALUES ('s1', '2026-12-20', '2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z');
        INSERT INTO workout_sessions (id, date, started_at, ended_at) VALUES ('s2', '2026-12-21', '2026-12-21T10:00:00Z', NULL);
      `);
      jest.mocked(getDatabase).mockResolvedValue(live);
      await expect(countCompletedWorkouts()).resolves.toBe(1);
    });
  });
});
