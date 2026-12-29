import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs from 'sql.js';

import {
  createDatabaseSnapshotBackup,
  exportDatabaseSnapshot,
  getDatabase,
  replaceDatabaseSnapshot,
} from '@/src/db/database.web';
import { subscribeToDatabasePersisted } from '@/src/db/persistenceEvents';
import { scheduleProgramDays } from '@/src/repositories/programRepository';
import { useAuthStore } from '@/src/stores/useAuthStore';

const storedDatabases = new Map<string, Map<string, Uint8Array>>();

type IndexedDbPutControl = {
  failNextPut?: boolean;
  onPut?: (key: string, value: Uint8Array, commit: () => void) => void;
};

const createIndexedDbMock = (putControl?: IndexedDbPutControl) => ({
  open: (name: string) => {
    const request: any = {};
    queueMicrotask(() => {
      const stores = storedDatabases.get(name) ?? new Map<string, Uint8Array>();
      storedDatabases.set(name, stores);
      request.result = {
        createObjectStore: () => undefined,
        transaction: () => ({
          objectStore: () => ({
            get: (key: string) => {
              const getRequest: any = {};
              queueMicrotask(() => {
                getRequest.result = stores.get(key);
                getRequest.onsuccess?.();
              });
              return getRequest;
            },
            put: (value: Uint8Array, key: string) => {
              const putRequest: any = {};
              const commit = () => {
                if (putControl && putControl.failNextPut) {
                  putControl.failNextPut = false;
                  putRequest.error = new Error('simulated IndexedDB persist failure');
                  putRequest.onerror?.();
                  return;
                }
                stores.set(key, value);
                putRequest.onsuccess?.();
              };
              queueMicrotask(() => {
                if (putControl?.onPut) {
                  putControl.onPut(key, value, commit);
                  return;
                }
                commit();
              });
              return putRequest;
            },
            getAllKeys: () => {
              const keysRequest: any = {};
              queueMicrotask(() => {
                keysRequest.result = Array.from(stores.keys());
                keysRequest.onsuccess?.();
              });
              return keysRequest;
            },
            delete: (key: string) => {
              const deleteRequest: any = {};
              queueMicrotask(() => {
                stores.delete(key);
                deleteRequest.onsuccess?.();
              });
              return deleteRequest;
            },
          }),
        }),
      };
      request.onsuccess?.();
    });
    return request;
  },
});

beforeEach(() => {
  useAuthStore.getState().clearAuthSession();
});

afterEach(() => {
  useAuthStore.getState().clearAuthSession();
});

const seedProgram = async (programId: string, failOnDayId?: string) => {
  const db = await getDatabase();
  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS program_weeks (
      id TEXT PRIMARY KEY, program_id TEXT, week_number INTEGER, phase TEXT, focus TEXT, notes TEXT
    );
    CREATE TABLE IF NOT EXISTS program_days (
      id TEXT PRIMARY KEY, program_week_id TEXT, day_number INTEGER, title TEXT,
      main_focus TEXT, estimated_duration INTEGER, scheduled_date TEXT
    );
  `);

  for (const weekNumber of [1, 2]) {
    await db.runAsync(
      'INSERT INTO program_weeks (id, program_id, week_number, phase) VALUES (?, ?, ?, ?)',
      [`${programId}-week-${weekNumber}`, programId, weekNumber, 'entry'],
    );
    for (const dayNumber of [1, 2, 3]) {
      await db.runAsync(
        `INSERT INTO program_days (id, program_week_id, day_number, title)
         VALUES (?, ?, ?, ?)`,
        [`${programId}-week-${weekNumber}-day-${dayNumber}`, `${programId}-week-${weekNumber}`, dayNumber, `Day ${dayNumber}`],
      );
    }
  }

  if (failOnDayId) {
    const triggerName = `${programId.replace(/[^a-zA-Z0-9_]/g, '_')}_schedule_failure`;
    await db.execAsync(`
      CREATE TRIGGER ${triggerName}
      BEFORE UPDATE OF scheduled_date ON program_days
      WHEN NEW.id = '${failOnDayId}'
      BEGIN
        SELECT RAISE(ABORT, 'simulated web update failure');
      END;
    `);
  }

  return db;
};

describe('web scheduling transaction', () => {
  it('commits six scheduled dates once and keeps six rows on repeat activation', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: createIndexedDbMock() });
    const db = await seedProgram('web-success');

    await expect(scheduleProgramDays(db, 'web-success', '2026-07-22', [0, 1, 3, 4])).resolves.toBe(6);
    await expect(scheduleProgramDays(db, 'web-success', '2026-07-22', [0, 1, 3, 4])).resolves.toBe(6);

    const rows = await db.getAllAsync<{ id: string; scheduled_date: string }>(
      `SELECT pd.id, pd.scheduled_date FROM program_days pd
       JOIN program_weeks pw ON pw.id = pd.program_week_id
       WHERE pw.program_id = ? ORDER BY pw.week_number, pd.day_number`,
      ['web-success'],
    );
    expect(rows).toEqual([
      { id: 'web-success-week-1-day-1', scheduled_date: '2026-07-27' },
      { id: 'web-success-week-1-day-2', scheduled_date: '2026-07-28' },
      { id: 'web-success-week-1-day-3', scheduled_date: '2026-07-30' },
      { id: 'web-success-week-2-day-1', scheduled_date: '2026-08-03' },
      { id: 'web-success-week-2-day-2', scheduled_date: '2026-08-04' },
      { id: 'web-success-week-2-day-3', scheduled_date: '2026-08-06' },
    ]);

    const SQL = await initSqlJs();
    const persistedDb = new SQL.Database(await exportDatabaseSnapshot());
    expect(persistedDb.exec(`SELECT COUNT(*) AS count FROM program_days WHERE scheduled_date IS NOT NULL`)[0]?.values)
      .toEqual([[6]]);
  });

  it('rolls back all dates and preserves the original web error when update three fails', async () => {
    const failOnDayId = 'web-failure-week-1-day-3';
    const db = await seedProgram('web-failure', failOnDayId);

    await expect(scheduleProgramDays(db, 'web-failure', '2026-07-22', [0, 1, 3, 4]))
      .rejects.toThrow('simulated web update failure');

    const rows = await db.getAllAsync<{ scheduled_date: string | null }>(
      `SELECT pd.scheduled_date FROM program_days pd
       JOIN program_weeks pw ON pw.id = pd.program_week_id
       WHERE pw.program_id = ?`,
      ['web-failure'],
    );
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.scheduled_date === null)).toBe(true);
  });
});

describe('web database per-user isolation and legacy migration', () => {
  beforeEach(() => {
    storedDatabases.clear();
  });

  it('persists writes under the active user key and isolates other users', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: createIndexedDbMock() });

    useAuthStore.getState().setAuthSession({ userId: 'user-a', email: 'a@example.com', role: 'member' });
    const dbA = await getDatabase();
    await dbA.execAsync(`
      CREATE TABLE IF NOT EXISTS user_isolation_probe (
        id TEXT PRIMARY KEY, note TEXT
      );
    `);
    await dbA.runAsync(
      'INSERT INTO user_isolation_probe (id, note) VALUES (?, ?)',
      ['probe-1', 'user-a-secret'],
    );

    const stores = storedDatabases.get('PowerLogStorage');
    expect(stores?.has('powerlog-db:user-a')).toBe(true);
    expect(stores?.has('powerlog-db:user-b')).toBe(false);

    useAuthStore.getState().setAuthSession({ userId: 'user-b', email: 'b@example.com', role: 'member' });
    const dbB = await getDatabase();
    const userBTables = await dbB.getAllAsync<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_isolation_probe'`,
    );
    expect(userBTables).toEqual([]);
    expect(stores?.has('powerlog-db:user-b')).toBe(false);

    useAuthStore.getState().setAuthSession({ userId: 'user-a', email: 'a@example.com', role: 'member' });
    const dbAReloaded = await getDatabase();
    const rows = await dbAReloaded.getAllAsync<{ id: string; note: string }>(
      'SELECT id, note FROM user_isolation_probe',
    );
    expect(rows).toEqual([{ id: 'probe-1', note: 'user-a-secret' }]);
  });

  it('migrates the legacy owner database into the owner scoped key on first open', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: createIndexedDbMock() });

    const SQL = await initSqlJs();
    const legacyDb = new SQL.Database();
    legacyDb.run('CREATE TABLE legacy_marker (id TEXT PRIMARY KEY, value TEXT)');
    legacyDb.run("INSERT INTO legacy_marker (id, value) VALUES ('legacy', 'owner-data')");
    const legacyBytes = legacyDb.export();
    legacyDb.close();

    const stores = storedDatabases.get('PowerLogStorage') ?? new Map<string, Uint8Array>();
    storedDatabases.set('PowerLogStorage', stores);
    stores.set('powerlog-db', legacyBytes);

    useAuthStore.getState().setAuthSession({ userId: 'owner-1', email: 'hueynak@gmail.com', role: 'owner' });
    const db = await getDatabase();

    const rows = await db.getAllAsync<{ id: string; value: string }>(
      'SELECT id, value FROM legacy_marker',
    );
    expect(rows).toEqual([{ id: 'legacy', value: 'owner-data' }]);

    const migratedBytes = stores.get('powerlog-db:owner-1');
    expect(migratedBytes).toBeInstanceOf(Uint8Array);

    const migratedDb = new SQL.Database(migratedBytes as Uint8Array);
    try {
      expect(migratedDb.exec('SELECT value FROM legacy_marker')[0]?.values).toEqual([['owner-data']]);
    } finally {
      migratedDb.close();
    }
  });
});

describe('web database P0-1 regression coverage', () => {
  beforeEach(() => {
    storedDatabases.clear();
  });

  it('keeps batch depth balanced after a COMMIT failure and persists later batch writes', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: createIndexedDbMock() });
    useAuthStore.getState().setAuthSession({
      userId: 'batch-commit-regression',
      email: 'batch-commit@example.com',
      role: 'member',
    });

    const db = await getDatabase();
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS fk_parent (
        id TEXT PRIMARY KEY
      );
      CREATE TABLE IF NOT EXISTS fk_child (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        FOREIGN KEY (parent_id) REFERENCES fk_parent(id) DEFERRABLE INITIALLY DEFERRED
      );
      CREATE TABLE IF NOT EXISTS batch_probe (
        id TEXT PRIMARY KEY,
        value TEXT
      );
    `);

    let deferredInsertCompleted = false;
    await expect(
      db.withBatchAsync!(async () => {
        await db.runAsync(
          'INSERT INTO fk_child (id, parent_id) VALUES (?, ?)',
          ['orphan-1', 'missing-parent'],
        );
        deferredInsertCompleted = true;
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/i);
    expect(deferredInsertCompleted).toBe(true);

    expect(await db.getAllAsync('SELECT id FROM fk_child')).toEqual([]);

    const batchResult = await db.withBatchAsync!(async () => {
      await db.runAsync(
        'INSERT INTO batch_probe (id, value) VALUES (?, ?)',
        ['after-commit-failure', 'persisted'],
      );
      return 42;
    });
    expect(batchResult).toBe(42);

    await expect(
      db.withBatchAsync!(async () => {
        await db.runAsync(
          'INSERT INTO batch_probe (id, value) VALUES (?, ?)',
          ['rolled-back-after-commit-failure', 'not-persisted'],
        );
        throw new Error('simulated rollback after commit failure');
      }),
    ).rejects.toThrow('simulated rollback after commit failure');

    expect(await db.getAllAsync('SELECT id FROM batch_probe')).toEqual([
      { id: 'after-commit-failure' },
    ]);

    const snapshot = await exportDatabaseSnapshot();
    const SQL = await initSqlJs();
    const persistedDb = new SQL.Database(snapshot);
    try {
      expect(persistedDb.exec('SELECT id FROM batch_probe')[0]?.values).toEqual([
        ['after-commit-failure'],
      ]);
      expect(persistedDb.exec('SELECT COUNT(*) FROM fk_child')[0]?.values).toEqual([[0]]);
    } finally {
      persistedDb.close();
    }
  });

  it('keeps batch depth balanced after a persist failure and persists later batch writes', async () => {
    const putControl: IndexedDbPutControl = {};
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: createIndexedDbMock(putControl),
    });
    useAuthStore.getState().setAuthSession({
      userId: 'batch-persist-regression',
      email: 'batch-persist@example.com',
      role: 'member',
    });

    const db = await getDatabase();
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS batch_probe (
        id TEXT PRIMARY KEY,
        value TEXT
      );
    `);

    putControl.failNextPut = true;

    let batchCompletedBeforePersistFailure = false;
    await expect(
      db.withBatchAsync!(async () => {
        await db.runAsync(
          'INSERT INTO batch_probe (id, value) VALUES (?, ?)',
          ['persist-failed', 'in-memory-only'],
        );
        batchCompletedBeforePersistFailure = true;
      }),
    ).rejects.toThrow('simulated IndexedDB persist failure');
    expect(batchCompletedBeforePersistFailure).toBe(true);

    await db.withBatchAsync!(async () => {
      await db.runAsync(
        'INSERT INTO batch_probe (id, value) VALUES (?, ?)',
        ['after-persist-failure', 'persisted'],
      );
    });

    await expect(
      db.withBatchAsync!(async () => {
        await db.runAsync(
          'INSERT INTO batch_probe (id, value) VALUES (?, ?)',
          ['rolled-back-after-persist-failure', 'not-persisted'],
        );
        throw new Error('simulated rollback after persist failure');
      }),
    ).rejects.toThrow('simulated rollback after persist failure');

    const inMemoryIds = (await db.getAllAsync<{ id: string }>('SELECT id FROM batch_probe ORDER BY id'))
      .map((row) => row.id);
    expect(inMemoryIds).toContain('after-persist-failure');
    expect(inMemoryIds).not.toContain('rolled-back-after-persist-failure');

    const snapshot = await exportDatabaseSnapshot();
    const SQL = await initSqlJs();
    const persistedDb = new SQL.Database(snapshot);
    try {
      const persistedIds = (persistedDb.exec('SELECT id FROM batch_probe ORDER BY id')[0]?.values ?? [])
        .map((row) => row[0]);
      expect(persistedIds).toContain('after-persist-failure');
      expect(persistedIds).not.toContain('rolled-back-after-persist-failure');
    } finally {
      persistedDb.close();
    }
  });

  it('persists every concurrent runAsync write and reports accurate change counts', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: createIndexedDbMock() });
    useAuthStore.getState().setAuthSession({
      userId: 'concurrency-regression',
      email: 'concurrency@example.com',
      role: 'member',
    });

    const db = await getDatabase();
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS concurrent_probe (
        id INTEGER PRIMARY KEY,
        group_name TEXT NOT NULL,
        value TEXT NOT NULL
      );
    `);

    const groupCount = 10;
    const rowsPerGroup = 5;
    const insertCount = 50;
    const insertHalf = insertCount / 2;

    const initialValues: string[] = [];
    for (let group = 0; group < groupCount; group += 1) {
      for (let row = 0; row < rowsPerGroup; row += 1) {
        initialValues.push(`('group-${group}', 'initial-${group}-${row}')`);
      }
    }
    await db.execAsync(
      `INSERT INTO concurrent_probe (group_name, value) VALUES ${initialValues.join(', ')};`,
    );

    const updatePromises = Array.from({ length: groupCount }, (_, group) =>
      db.runAsync(
        'UPDATE concurrent_probe SET value = ? WHERE group_name = ?',
        [`updated-${group}`, `group-${group}`],
      ),
    );

    const firstHalfPromises = Array.from({ length: insertHalf }, (_, index) =>
      db.runAsync(
        'INSERT INTO concurrent_probe (group_name, value) VALUES (?, ?)',
        ['inserted', `inserted-${index}`],
      ),
    );

    await Promise.resolve();

    const secondHalfPromises = Array.from({ length: insertHalf }, (_, index) =>
      db.runAsync(
        'INSERT INTO concurrent_probe (group_name, value) VALUES (?, ?)',
        ['inserted', `inserted-${index + insertHalf}`],
      ),
    );

    const [updateResults, firstHalfResults, secondHalfResults] = await Promise.all([
      Promise.all(updatePromises),
      Promise.all(firstHalfPromises),
      Promise.all(secondHalfPromises),
    ]);

    updateResults.forEach((result) => {
      expect(result.changes).toBe(rowsPerGroup);
    });
    firstHalfResults.forEach((result) => {
      expect(result.changes).toBe(1);
    });
    secondHalfResults.forEach((result) => {
      expect(result.changes).toBe(1);
    });

    const snapshot = await exportDatabaseSnapshot();
    const SQL = await initSqlJs();
    const persistedDb = new SQL.Database(snapshot);
    try {
      expect(persistedDb.exec('SELECT COUNT(*) FROM concurrent_probe')[0]?.values).toEqual([
        [groupCount * rowsPerGroup + insertCount],
      ]);
      expect(
        persistedDb.exec("SELECT COUNT(*) FROM concurrent_probe WHERE group_name = 'inserted'")[0]?.values,
      ).toEqual([[insertCount]]);
      expect(
        persistedDb.exec("SELECT COUNT(DISTINCT value) FROM concurrent_probe WHERE group_name = 'inserted'")[0]?.values,
      ).toEqual([[insertCount]]);
      expect(
        persistedDb.exec("SELECT COUNT(*) FROM concurrent_probe WHERE value LIKE 'updated-%'")[0]?.values,
      ).toEqual([[groupCount * rowsPerGroup]]);
      expect(
        persistedDb.exec("SELECT COUNT(*) FROM concurrent_probe WHERE value = 'inserted-49'")[0]?.values,
      ).toEqual([[1]]);
      expect(
        persistedDb.exec("SELECT COUNT(*) FROM concurrent_probe WHERE value = 'updated-9'")[0]?.values,
      ).toEqual([[rowsPerGroup]]);
    } finally {
      persistedDb.close();
    }
  });
});

describe('web database P0-2 hardening coverage', () => {
  beforeEach(() => {
    storedDatabases.clear();
  });

  it('prunes local IDB backups to keep at most the 5 newest keys per scope prefix', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: createIndexedDbMock() });
    useAuthStore.getState().setAuthSession({
      userId: 'backup-prune-user',
      email: 'prune@example.com',
      role: 'member',
    });

    const db = await getDatabase();
    await db.execAsync('CREATE TABLE IF NOT EXISTS prune_probe (id TEXT PRIMARY KEY)');
    await db.runAsync('INSERT INTO prune_probe (id) VALUES (?)', ['row-1']);

    const stores = storedDatabases.get('PowerLogStorage')!;
    stores.set('powerlog-db-backup:other-user-2026-01-01T00:00:00.000Z', new Uint8Array([9, 9]));

    const snapshot = await exportDatabaseSnapshot();
    const createdIds: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const { backupId } = await createDatabaseSnapshotBackup(snapshot);
      createdIds.push(backupId);
    }

    const userBackupKeys = Array.from(stores.keys())
      .filter((key) => key.startsWith('powerlog-db-backup:backup-prune-user-'))
      .sort();

    expect(userBackupKeys).toHaveLength(5);
    expect(userBackupKeys).toEqual(createdIds.slice(-5).sort());
    expect(stores.has('powerlog-db:backup-prune-user')).toBe(true);
    expect(stores.has('powerlog-db-backup:other-user-2026-01-01T00:00:00.000Z')).toBe(true);
  });

  it('flushes user A pending persist before closing its DB during a user switch', async () => {
    let releaseUserAPut: (() => void) | null = null;
    let delayNextUserAPut = false;
    const putControl: IndexedDbPutControl = {
      onPut: (key, _value, commit) => {
        if (delayNextUserAPut && key === 'powerlog-db:switch-user-a') {
          delayNextUserAPut = false;
          releaseUserAPut = commit;
          return;
        }
        commit();
      },
    };
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: createIndexedDbMock(putControl),
    });

    useAuthStore.getState().setAuthSession({
      userId: 'switch-user-a',
      email: 'a@example.com',
      role: 'member',
    });
    const dbA = await getDatabase();
    await dbA.execAsync('CREATE TABLE IF NOT EXISTS switch_probe (id TEXT PRIMARY KEY, val TEXT)');

    delayNextUserAPut = true;
    const writePromise = dbA.runAsync(
      'INSERT INTO switch_probe (id, val) VALUES (?, ?)',
      ['pending-1', 'must-not-lose'],
    );

    // Wait for put to be paused in flight
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(releaseUserAPut).not.toBeNull();

    // Switch to user B while user A's persist is still in flight
    useAuthStore.getState().setAuthSession({
      userId: 'switch-user-b',
      email: 'b@example.com',
      role: 'member',
    });
    let userBResolved = false;
    const dbBPromise = getDatabase().then((db) => {
      userBResolved = true;
      return db;
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(userBResolved).toBe(false);

    // Release user A's pending IndexedDB write
    releaseUserAPut!();
    await Promise.all([writePromise, dbBPromise]);
    expect(userBResolved).toBe(true);

    // Verify user A's write was safely persisted
    const stores = storedDatabases.get('PowerLogStorage')!;
    const userABytes = stores.get('powerlog-db:switch-user-a');
    expect(userABytes).toBeInstanceOf(Uint8Array);
    const SQL = await initSqlJs();
    const persistedA = new SQL.Database(userABytes!);
    try {
      expect(persistedA.exec('SELECT id, val FROM switch_probe')[0]?.values).toEqual([
        ['pending-1', 'must-not-lose'],
      ]);
    } finally {
      persistedA.close();
    }
  });

  it('drains pending persist before replaceDatabaseSnapshot writes and swaps the restored DB', async () => {
    let releaseStalePut: (() => void) | null = null;
    let delayNextPut = false;
    const putOrder: string[] = [];

    const putControl: IndexedDbPutControl = {
      onPut: (key, _value, commit) => {
        if (delayNextPut && key === 'powerlog-db:restore-race-user') {
          delayNextPut = false;
          releaseStalePut = () => {
            putOrder.push('stale-persist');
            commit();
          };
          return;
        }
        if (key === 'powerlog-db:restore-race-user') {
          putOrder.push('restore-or-migration');
        }
        commit();
      },
    };

    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: createIndexedDbMock(putControl),
    });

    useAuthStore.getState().setAuthSession({
      userId: 'restore-race-user',
      email: 'restore@example.com',
      role: 'member',
    });
    const db = await getDatabase();
    await db.execAsync('CREATE TABLE IF NOT EXISTS restore_probe (id TEXT PRIMARY KEY, source TEXT)');
    await db.runAsync('INSERT INTO restore_probe (id, source) VALUES (?, ?)', ['item-1', 'restored-snapshot']);
    const restoredSnapshotBytes = await exportDatabaseSnapshot();

    // Start a local write whose persist is delayed in IndexedDB
    putOrder.length = 0;
    delayNextPut = true;
    const staleWritePromise = db.runAsync(
      'UPDATE restore_probe SET source = ? WHERE id = ?',
      ['stale-local-write', 'item-1'],
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(releaseStalePut).not.toBeNull();

    // Start restore while stale persist is in flight
    let restoreFinished = false;
    const restorePromise = replaceDatabaseSnapshot(restoredSnapshotBytes).then(() => {
      restoreFinished = true;
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(restoreFinished).toBe(false);

    // Finish stale persist; restore should then write restoredSnapshotBytes AFTER it
    releaseStalePut!();
    await Promise.all([staleWritePromise, restorePromise]);
    expect(restoreFinished).toBe(true);
    expect(putOrder[0]).toBe('stale-persist');
    expect(putOrder.length).toBeGreaterThanOrEqual(2);

    const rows = await db.getAllAsync<{ id: string; source: string }>('SELECT id, source FROM restore_probe');
    expect(rows).toEqual([{ id: 'item-1', source: 'restored-snapshot' }]);

    const finalSnapshot = await exportDatabaseSnapshot();
    const SQL = await initSqlJs();
    const persisted = new SQL.Database(finalSnapshot);
    try {
      expect(persisted.exec('SELECT source FROM restore_probe WHERE id = "item-1"')[0]?.values).toEqual([
        ['restored-snapshot'],
      ]);
    } finally {
      persisted.close();
    }
  });

  it('broadcasts db-updated on persist and hot-reloads peer-tab updates without notifyDatabasePersisted', async () => {
    const originalBroadcastChannel = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    const channels: MockBroadcastChannel[] = [];
    const postedMessages: unknown[] = [];

    class MockBroadcastChannel {
      name: string;
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor(name: string) {
        this.name = name;
        channels.push(this);
      }
      postMessage(data: unknown) {
        postedMessages.push(data);
        for (const ch of channels) {
          if (ch !== this && ch.name === this.name) {
            ch.onmessage?.({ data } as MessageEvent);
          }
        }
      }
      close() {
        const idx = channels.indexOf(this);
        if (idx >= 0) channels.splice(idx, 1);
      }
    }

    Object.defineProperty(globalThis, 'BroadcastChannel', {
      configurable: true,
      value: MockBroadcastChannel,
    });
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: createIndexedDbMock() });

    const persistedEvents = jest.fn();
    const unsubscribe = subscribeToDatabasePersisted(persistedEvents);

    try {
      useAuthStore.getState().setAuthSession({
        userId: 'peer-sync-user',
        email: 'peer@example.com',
        role: 'member',
      });

      const db = await getDatabase();
      await db.execAsync('CREATE TABLE IF NOT EXISTS peer_probe (id TEXT PRIMARY KEY, origin TEXT)');
      await db.runAsync('INSERT INTO peer_probe (id, origin) VALUES (?, ?)', ['row-1', 'tab-a']);

      expect(postedMessages.length).toBeGreaterThan(0);
      const lastPosted = postedMessages[postedMessages.length - 1] as {
        type: string;
        dbKey: string;
        revision: number;
        senderId: string;
      };
      expect(lastPosted).toMatchObject({
        type: 'db-updated',
        dbKey: 'powerlog-db:peer-sync-user',
      });
      expect(typeof lastPosted.revision).toBe('number');
      expect(typeof lastPosted.senderId).toBe('string');

      // Simulate a peer tab writing a new row directly into IndexedDB and broadcasting db-updated
      const stores = storedDatabases.get('PowerLogStorage')!;
      const currentBytes = stores.get('powerlog-db:peer-sync-user')!;
      const SQL = await initSqlJs();
      const peerDb = new SQL.Database(currentBytes);
      peerDb.run("INSERT INTO peer_probe (id, origin) VALUES ('row-2', 'tab-b')");
      const peerBytes = peerDb.export();
      peerDb.close();
      stores.set('powerlog-db:peer-sync-user', peerBytes);

      const persistedCountBeforePeerMessage = persistedEvents.mock.calls.length;
      const peerChannel = new MockBroadcastChannel('powerlog-db-sync');
      peerChannel.postMessage({
        type: 'db-updated',
        dbKey: 'powerlog-db:peer-sync-user',
        revision: lastPosted.revision + 1,
        senderId: 'different-peer-tab-id',
      });
      peerChannel.close();

      await new Promise<void>((resolve) => setTimeout(resolve, 20));

      const rows = await db.getAllAsync<{ id: string; origin: string }>(
        'SELECT id, origin FROM peer_probe ORDER BY id',
      );
      expect(rows).toEqual([
        { id: 'row-1', origin: 'tab-a' },
        { id: 'row-2', origin: 'tab-b' },
      ]);
      expect(persistedEvents.mock.calls.length).toBe(persistedCountBeforePeerMessage);
    } finally {
      unsubscribe();
      Object.defineProperty(globalThis, 'BroadcastChannel', {
        configurable: true,
        value: originalBroadcastChannel,
      });
    }
  });
});
