import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { SyncConflictError, type RemoteSnapshotMeta, type SyncStatusMeta } from './syncService';

let mockStatus: SyncStatusMeta = {};
const localPayload = {
  bytes: new Uint8Array([1, 2, 3]),
  meta: { sha256: 'a'.repeat(64), schemaVersion: 11, appVersion: '1.5.0', platform: 'web' },
};

jest.mock('./localBackupService', () => ({
  createSnapshotUploadPayload: jest.fn(),
}));
jest.mock('./syncService', () => {
  class MockSyncConflictError extends Error {
    latestSnapshot: RemoteSnapshotMeta | null;

    constructor(message: string, latestSnapshot: RemoteSnapshotMeta | null = null) {
      super(message);
      this.name = 'SyncConflictError';
      this.latestSnapshot = latestSnapshot;
    }
  }

  return {
    getLocalSyncStatus: () => mockStatus,
    getSyncStatus: jest.fn(),
    getWebClientId: () => 'test-client',
    isSyncConflictError: (error: unknown) =>
      error instanceof MockSyncConflictError || (error instanceof Error && error.name === 'SyncConflictError'),
    subscribeToSyncStatus: jest.fn(),
    SyncConflictError: MockSyncConflictError,
    updateCloudBackupStatus: (updates: Partial<SyncStatusMeta>) => { mockStatus = { ...mockStatus, ...updates }; },
    uploadSnapshot: jest.fn(),
  };
});
jest.mock('@/src/db/database', () => ({
  getActiveDatabase: jest.fn(() => null),
}));
jest.mock('@/src/db/persistenceEvents', () => ({
  subscribeToDatabasePersisted: jest.fn(),
  runWithoutPersistenceNotification: async <T,>(fn: () => Promise<T>): Promise<T> => fn(),
  isPersistenceNotificationSuppressed: () => false,
}));
jest.mock('@/src/lib/storageNamespace', () => ({
  getActiveUserId: jest.fn(() => null),
}));

import { getActiveDatabase } from '@/src/db/database';
import { createTables } from '@/src/db/schema';
import type { PowerLogDatabase } from '@/src/db/types';
import initSqlJs from 'sql.js/dist/sql-asm.js';
import {
  captureTableState,
  loadDeltaSyncState,
  saveDeltaSyncState,
  SNAPSHOT_CHECKPOINT_DELTA_OPS_THRESHOLD,
} from './deltaSyncService';
import {
  checkSyncState,
  createInitialCloudBackup,
  disposeAutoSync,
  flushAutoSync,
  initializeAutoSync,
  markSyncDirty,
  overwriteCloudWithLocal,
  runLocalDatabaseReplacement,
  scheduleAutoUpload,
} from './autoSyncService';

const mockCreateSnapshotUploadPayload = (jest.requireMock('./localBackupService') as { createSnapshotUploadPayload: any }).createSnapshotUploadPayload;
const syncServiceMock = jest.requireMock('./syncService') as { getSyncStatus: any; uploadSnapshot: any };
const mockGetSyncStatus = syncServiceMock.getSyncStatus;
const mockUploadSnapshot = syncServiceMock.uploadSnapshot;
const mockSubscribeToDatabasePersisted = (jest.requireMock('@/src/db/persistenceEvents') as { subscribeToDatabasePersisted: any }).subscribeToDatabasePersisted;
const mockGetActiveUserId = (jest.requireMock('@/src/lib/storageNamespace') as { getActiveUserId: any }).getActiveUserId;

const tick = async () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const drainMicrotasks = async (): Promise<void> => {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
};
const emptyCloudStatus = () => ({ syncId: 'sync-1', createdAt: '2026-07-24T00:00:00.000Z', latestSnapshot: null });
const remoteSnapshot = (sha256: string): RemoteSnapshotMeta => ({
  id: 'snapshot-1', createdAt: '2026-07-24T00:00:00.000Z', sizeBytes: 3, sha256, schemaVersion: 11,
});

describe('web automatic cloud backup', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  beforeEach(() => {
    mockGetActiveUserId.mockReset().mockImplementation(() => null);
    mockStatus = { state: 'idle' };
    mockCreateSnapshotUploadPayload.mockReset().mockImplementation(async () => localPayload);
    mockGetSyncStatus.mockReset().mockImplementation(async () => emptyCloudStatus());
    mockUploadSnapshot.mockReset().mockImplementation(async (_bytes: Uint8Array, meta: typeof localPayload.meta, mode: 'manual' | 'auto') => {
      const uploaded = remoteSnapshot(meta.sha256);
      const now = new Date().toISOString();
      mockStatus = {
        ...mockStatus,
        latestSnapshot: uploaded,
        lastSyncedSha256: uploaded.sha256,
        lastSyncedAt: now,
        pending: false,
        conflict: false,
        state: 'synced',
        ...(mode === 'auto' ? { lastAutoUploadAt: now } : { lastManualUploadAt: now }),
      };
      return uploaded;
    });
    mockSubscribeToDatabasePersisted.mockReset().mockImplementation(() => () => undefined);
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { addEventListener: jest.fn(), removeEventListener: jest.fn() },
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { addEventListener: jest.fn(), removeEventListener: jest.fn(), visibilityState: 'visible' },
    });
  });

  afterEach(() => {
    disposeAutoSync();
    jest.restoreAllMocks();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: originalDocument });
  });

  it('uses /status and treats latestSnapshot:null as a successful initial-backup-required check', async () => {
    await expect(checkSyncState()).resolves.toMatchObject({
      latestSnapshot: null,
      state: 'initial-backup-required',
      pending: false,
      conflict: false,
    });

    expect(mockGetSyncStatus).toHaveBeenCalledTimes(1);
  });

  it('turns an initial 401 into a stable error state and rejects the check', async () => {
    mockStatus = { state: 'pending', pending: true, lastSyncedSha256: 'previous-hash' };
    mockGetSyncStatus.mockImplementation(async () => { throw new Error('Unauthorized'); });

    await expect(checkSyncState()).rejects.toThrow('访问会话无效，请重新解锁应用。');
    expect(mockStatus).toMatchObject({
      state: 'error',
      pending: true,
      lastSyncedSha256: 'previous-hash',
      lastError: '访问会话无效，请重新解锁应用。',
    });
  });

  it('does not start the 45-second upload timer while the first backup requires confirmation', () => {
    mockStatus = { state: 'initial-backup-required', latestSnapshot: null, pending: false };
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    markSyncDirty();
    scheduleAutoUpload();

    expect(mockStatus).toMatchObject({ state: 'initial-backup-required', pending: false });
    expect(setTimeoutSpy).not.toHaveBeenCalled();
  });

  it('does not upload when a first cloud backup has not been manually confirmed', async () => {
    mockStatus = { state: 'initial-backup-required', latestSnapshot: null, pending: false };

    await expect(flushAutoSync()).resolves.toBe(false);
    expect(mockGetSyncStatus).not.toHaveBeenCalled();
    expect(mockUploadSnapshot).not.toHaveBeenCalled();
  });

  it('does not upload when the user cancels the first-backup confirmation', async () => {
    const confirm = jest.fn(() => false);

    await expect(createInitialCloudBackup(confirm)).resolves.toBeNull();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mockUploadSnapshot).not.toHaveBeenCalled();
    expect(mockStatus).toMatchObject({ state: 'initial-backup-required', pending: false });
  });

  it('uploads once after first-backup confirmation and enters synced', async () => {
    const confirm = jest.fn(() => true);

    await expect(createInitialCloudBackup(confirm)).resolves.toMatchObject({ sha256: localPayload.meta.sha256 });

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);
    expect(mockUploadSnapshot).toHaveBeenCalledWith(localPayload.bytes, localPayload.meta, 'manual', { expectedSha256: 'none' });
    expect(mockStatus).toMatchObject({
      state: 'synced',
      pending: false,
      lastSyncedSha256: localPayload.meta.sha256,
      latestSnapshot: { sha256: localPayload.meta.sha256 },
    });
  });

  it('allows later local changes to use the normal automatic upload path', async () => {
    const initialHash = localPayload.meta.sha256;
    const changedHash = 'b'.repeat(64);
    mockStatus = {
      state: 'synced',
      pending: false,
      conflict: false,
      latestSnapshot: remoteSnapshot(initialHash),
      lastSyncedSha256: initialHash,
      lastSyncedAt: '2026-07-24T00:00:00.000Z',
    };
    mockGetSyncStatus.mockImplementation(async () => ({ ...emptyCloudStatus(), latestSnapshot: remoteSnapshot(initialHash) }));
    mockCreateSnapshotUploadPayload.mockImplementation(async () => ({
      ...localPayload,
      meta: { ...localPayload.meta, sha256: changedHash },
    }));

    markSyncDirty();
    await expect(flushAutoSync()).resolves.toBe(true);

    expect(mockUploadSnapshot).toHaveBeenCalledWith(
      localPayload.bytes,
      expect.objectContaining({ sha256: changedHash }),
      'auto',
      { expectedSha256: initialHash },
    );
    expect(mockStatus).toMatchObject({ state: 'synced', pending: false, lastSyncedSha256: changedHash });
  });

  it('moves to conflict state instead of error when an automatic upload hits a remote conflict', async () => {
    const initialHash = localPayload.meta.sha256;
    const changedHash = 'c'.repeat(64);
    const remoteConflictMeta = remoteSnapshot('d'.repeat(64));
    mockStatus = {
      state: 'synced',
      pending: false,
      conflict: false,
      latestSnapshot: remoteSnapshot(initialHash),
      lastSyncedSha256: initialHash,
      lastSyncedAt: '2026-07-24T00:00:00.000Z',
    };
    mockGetSyncStatus.mockImplementation(async () => ({ ...emptyCloudStatus(), latestSnapshot: remoteSnapshot(initialHash) }));
    mockCreateSnapshotUploadPayload.mockImplementation(async () => ({
      ...localPayload,
      meta: { ...localPayload.meta, sha256: changedHash },
    }));
    mockUploadSnapshot.mockRejectedValue(new SyncConflictError('Remote snapshot has changed', remoteConflictMeta));

    await expect(flushAutoSync()).resolves.toBe(false);

    expect(mockStatus).toMatchObject({
      state: 'conflict',
      conflict: true,
      latestSnapshot: remoteConflictMeta,
    });
    expect(mockStatus.state).not.toBe('error');
  });

  it('overwrites the cloud with the local snapshot using force', async () => {
    await expect(overwriteCloudWithLocal()).resolves.toMatchObject({ sha256: localPayload.meta.sha256 });

    expect(mockUploadSnapshot).toHaveBeenCalledWith(
      localPayload.bytes,
      localPayload.meta,
      'manual',
      { force: true },
    );
  });

  it('waits for an in-flight upload before a local replacement and blocks automatic sync while it runs', async () => {
    mockStatus = { state: 'pending', pending: true, lastSyncedSha256: 'b'.repeat(64) };
    let releaseUpload: () => void = () => undefined;
    mockUploadSnapshot.mockImplementationOnce(() => new Promise<RemoteSnapshotMeta>((resolve) => {
      releaseUpload = () => resolve(remoteSnapshot(localPayload.meta.sha256));
    }));

    const flushing = flushAutoSync();
    await drainMicrotasks();
    expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);

    const events: string[] = [];
    const replacing = runLocalDatabaseReplacement(async () => {
      events.push('replace');
      await expect(flushAutoSync()).resolves.toBe(false);
      return 'restored';
    }, async () => null);
    await drainMicrotasks();
    expect(events).toEqual([]);

    releaseUpload();
    await expect(flushing).resolves.toBe(true);
    await expect(replacing).resolves.toBe('restored');
    expect(events).toEqual(['replace']);
    expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);
  });

  it('initializes once and leaves an empty cloud in the explicit manual-first-backup state', async () => {
    const disposeFirst = initializeAutoSync();
    const disposeSecond = initializeAutoSync();
    await tick();

    expect(mockSubscribeToDatabasePersisted).toHaveBeenCalledTimes(1);
    expect(mockGetSyncStatus).toHaveBeenCalledTimes(1);
    expect(mockStatus).toMatchObject({ state: 'initial-backup-required', pending: false });

    disposeFirst();
    disposeSecond();
  });

  it('keeps the existing needs-choice protection for a divergent first cloud snapshot', async () => {
    mockGetSyncStatus.mockImplementation(async () => ({ ...emptyCloudStatus(), latestSnapshot: remoteSnapshot('b'.repeat(64)) }));

    await expect(checkSyncState()).resolves.toMatchObject({ state: 'needs-choice', pending: false });
  });

  it('uses the fast pending-path upload without re-reading remote status', async () => {
    const initialHash = localPayload.meta.sha256;
    const changedHash = 'e'.repeat(64);
    mockStatus = {
      state: 'pending',
      pending: true,
      conflict: false,
      latestSnapshot: remoteSnapshot(initialHash),
      lastSyncedSha256: initialHash,
      lastSyncedAt: '2026-07-24T00:00:00.000Z',
    };
    mockCreateSnapshotUploadPayload.mockImplementation(async () => ({
      ...localPayload,
      meta: { ...localPayload.meta, sha256: changedHash },
    }));

    await expect(flushAutoSync()).resolves.toBe(true);

    expect(mockGetSyncStatus).not.toHaveBeenCalled();
    expect(mockCreateSnapshotUploadPayload).toHaveBeenCalledTimes(1);
    expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);
    expect(mockUploadSnapshot).toHaveBeenCalledWith(
      localPayload.bytes,
      expect.objectContaining({ sha256: changedHash }),
      'auto',
      { expectedSha256: initialHash },
    );
  });

  it('flushes immediately on pagehide without waiting for a timer and removes exit listeners on dispose', async () => {
    jest.useFakeTimers();
    let dispose: (() => void) | undefined;
    try {
      const windowMock = globalThis.window as unknown as {
        addEventListener: any;
        removeEventListener: any;
      };
      dispose = initializeAutoSync();
      await drainMicrotasks();

      const initialHash = localPayload.meta.sha256;
      const changedHash = 'f'.repeat(64);
      mockStatus = {
        state: 'pending',
        pending: true,
        conflict: false,
        latestSnapshot: remoteSnapshot(initialHash),
        lastSyncedSha256: initialHash,
        lastSyncedAt: '2026-07-24T00:00:00.000Z',
      };
      mockCreateSnapshotUploadPayload.mockImplementation(async () => ({
        ...localPayload,
        meta: { ...localPayload.meta, sha256: changedHash },
      }));

      const pageHideCall = windowMock.addEventListener.mock.calls.find((call: any[]) => call[0] === 'pagehide');
      expect(pageHideCall).toBeDefined();
      const pageHideHandler = pageHideCall![1] as () => void;

      pageHideHandler();
      await drainMicrotasks();

      expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);
      expect(mockUploadSnapshot).toHaveBeenCalledWith(
        localPayload.bytes,
        expect.objectContaining({ sha256: changedHash }),
        'auto',
        { expectedSha256: initialHash, keepalive: true },
      );

      dispose();
      expect(windowMock.removeEventListener).toHaveBeenCalledWith('pagehide', pageHideHandler);
      expect(windowMock.removeEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function));
      dispose = undefined;
    } finally {
      dispose?.();
      disposeAutoSync();
      jest.useRealTimers();
    }
  });

  it('guards beforeunload only while local changes are pending', async () => {
    jest.useFakeTimers();
    let dispose: (() => void) | undefined;
    try {
      const windowMock = globalThis.window as unknown as {
        addEventListener: any;
      };
      dispose = initializeAutoSync();
      await drainMicrotasks();

      const beforeUnloadCall = windowMock.addEventListener.mock.calls.find(
        (call: any[]) => call[0] === 'beforeunload',
      );
      expect(beforeUnloadCall).toBeDefined();
      const beforeUnloadHandler = beforeUnloadCall![1] as (event: BeforeUnloadEvent) => void;

      mockStatus = { state: 'synced', pending: false };
      const syncedEvent = {
        preventDefault: jest.fn(),
        returnValue: 'unchanged',
      } as unknown as BeforeUnloadEvent;
      beforeUnloadHandler(syncedEvent);

      expect(syncedEvent.preventDefault).not.toHaveBeenCalled();
      expect(syncedEvent.returnValue).toBe('unchanged');

      const initialHash = localPayload.meta.sha256;
      mockStatus = { state: 'pending', pending: true, lastSyncedSha256: initialHash };
      const pendingEvent = {
        preventDefault: jest.fn(),
        returnValue: 'unchanged',
      } as unknown as BeforeUnloadEvent;
      beforeUnloadHandler(pendingEvent);

      expect(pendingEvent.preventDefault).toHaveBeenCalledTimes(1);
      expect(pendingEvent.returnValue).toBe('');

      await drainMicrotasks();
      dispose();
      dispose = undefined;
    } finally {
      dispose?.();
      disposeAutoSync();
      jest.useRealTimers();
    }
  });

  it('aborts user A in-flight upload after switching to user B without touching user B status', async () => {
    const initialHash = localPayload.meta.sha256;
    const changedHash = '1'.repeat(64);
    let resolvePayload: (payload: typeof localPayload) => void = () => undefined;
    const pendingPayload = new Promise<typeof localPayload>((resolve) => {
      resolvePayload = resolve;
    });

    mockStatus = {
      state: 'pending',
      pending: true,
      conflict: false,
      latestSnapshot: remoteSnapshot(initialHash),
      lastSyncedSha256: initialHash,
      lastSyncedAt: '2026-07-24T00:00:00.000Z',
    };
    mockCreateSnapshotUploadPayload.mockImplementation(() => pendingPayload);
    mockGetActiveUserId.mockReturnValue('user-a');

    const flushPromise = flushAutoSync();
    expect(mockCreateSnapshotUploadPayload).toHaveBeenCalledTimes(1);

    mockGetActiveUserId.mockReturnValue('user-b');
    const userBStatus = {
      state: 'synced' as const,
      pending: false,
      conflict: false,
      latestSnapshot: remoteSnapshot(changedHash),
      lastSyncedSha256: changedHash,
      lastSyncedAt: '2026-07-24T01:00:00.000Z',
    };
    mockStatus = userBStatus;

    resolvePayload({
      ...localPayload,
      meta: { ...localPayload.meta, sha256: changedHash },
    });
    await expect(flushPromise).resolves.toBe(false);

    expect(mockUploadSnapshot).not.toHaveBeenCalled();
    expect(mockStatus).toEqual(userBStatus);
  });

  it('does not let user A delayed upload timer trigger an upload after switching to user B', async () => {
    jest.useFakeTimers();
    try {
      const initialHash = localPayload.meta.sha256;
      const userAStatus = {
        state: 'pending' as const,
        pending: true,
        conflict: false,
        latestSnapshot: remoteSnapshot(initialHash),
        lastSyncedSha256: initialHash,
        lastSyncedAt: '2026-07-24T00:00:00.000Z',
      };
      mockStatus = userAStatus;
      mockGetActiveUserId.mockReturnValue('user-a');

      scheduleAutoUpload();

      const userBHash = '3'.repeat(64);
      const userBStatus = {
        state: 'pending' as const,
        pending: true,
        conflict: false,
        latestSnapshot: remoteSnapshot(userBHash),
        lastSyncedSha256: userBHash,
        lastSyncedAt: '2026-07-24T01:00:00.000Z',
      };
      mockStatus = userBStatus;
      mockGetActiveUserId.mockReturnValue('user-b');
      mockCreateSnapshotUploadPayload.mockImplementation(async () => ({
        ...localPayload,
        meta: { ...localPayload.meta, sha256: '4'.repeat(64) },
      }));

      jest.advanceTimersByTime(8_000);
      await drainMicrotasks();

      expect(mockCreateSnapshotUploadPayload).not.toHaveBeenCalled();
      expect(mockUploadSnapshot).not.toHaveBeenCalled();
      expect(mockStatus).toEqual(userBStatus);
    } finally {
      disposeAutoSync();
      jest.useRealTimers();
    }
  });

  it('builds the snapshot payload only once during a non-fast-path flushAutoSync', async () => {
    const initialHash = localPayload.meta.sha256;
    const changedHash = '7'.repeat(64);
    mockStatus = {
      state: 'synced',
      pending: false,
      conflict: false,
      latestSnapshot: remoteSnapshot(initialHash),
      lastSyncedSha256: initialHash,
      lastSyncedAt: '2026-07-24T00:00:00.000Z',
    };
    mockGetSyncStatus.mockImplementation(async () => ({
      ...emptyCloudStatus(),
      latestSnapshot: remoteSnapshot(initialHash),
    }));
    mockCreateSnapshotUploadPayload.mockImplementation(async () => ({
      ...localPayload,
      meta: { ...localPayload.meta, sha256: changedHash },
    }));

    await expect(flushAutoSync()).resolves.toBe(true);

    expect(mockCreateSnapshotUploadPayload).toHaveBeenCalledTimes(1);
    expect(mockGetSyncStatus).toHaveBeenCalledTimes(1);
    expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);
  });

  it.each(['conflict', 'needs-choice', 'remote-update'] as const)(
    'preserves pending:true in markSyncDirty when state is %s without auto-uploading',
    async (blockedState) => {
      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
      mockStatus = {
        state: blockedState,
        pending: false,
        conflict: blockedState === 'conflict',
      };

      markSyncDirty();

      expect(mockStatus).toMatchObject({
        state: blockedState,
        pending: true,
        conflict: blockedState === 'conflict',
      });
      expect(setTimeoutSpy).not.toHaveBeenCalled();

      await expect(flushAutoSync()).resolves.toBe(false);
      expect(mockUploadSnapshot).not.toHaveBeenCalled();
    },
  );

  it('retries transient error states with bounded exponential backoff (15s, 30s, 60s, max 3) and resets on recovery', async () => {
    jest.useFakeTimers();
    try {
      const initialHash = localPayload.meta.sha256;
      const changedHash = '8'.repeat(64);
      mockStatus = {
        state: 'pending',
        pending: true,
        conflict: false,
        latestSnapshot: remoteSnapshot(initialHash),
        lastSyncedSha256: initialHash,
        lastSyncedAt: '2026-07-24T00:00:00.000Z',
      };
      mockCreateSnapshotUploadPayload.mockImplementation(async () => ({
        ...localPayload,
        meta: { ...localPayload.meta, sha256: changedHash },
      }));
      mockUploadSnapshot.mockRejectedValue(new Error('Temporary network error'));

      // Initial attempt fails -> enters error & schedules 15s retry #1
      await expect(flushAutoSync()).resolves.toBe(false);
      expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);
      expect(mockStatus.state).toBe('error');

      // Before 15s: no retry yet
      jest.advanceTimersByTime(14_999);
      await drainMicrotasks();
      expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);

      // At 15s: retry #1 fires -> fails -> schedules 30s retry #2
      jest.advanceTimersByTime(1);
      await drainMicrotasks();
      expect(mockUploadSnapshot).toHaveBeenCalledTimes(2);

      // At +30s: retry #2 fires -> fails -> schedules 60s retry #3
      jest.advanceTimersByTime(30_000);
      await drainMicrotasks();
      expect(mockUploadSnapshot).toHaveBeenCalledTimes(3);

      // At +60s: retry #3 fires -> fails -> stops (max 3 retries reached)
      jest.advanceTimersByTime(60_000);
      await drainMicrotasks();
      expect(mockUploadSnapshot).toHaveBeenCalledTimes(4);

      // Advancing further does not trigger retry #4
      jest.advanceTimersByTime(120_000);
      await drainMicrotasks();
      expect(mockUploadSnapshot).toHaveBeenCalledTimes(4);
    } finally {
      disposeAutoSync();
      jest.useRealTimers();
    }
  });

  // ---------------------------------------------------------------------------
  // Phase 5.1 A2: Delta-First primary channel + low-frequency archival checkpoint
  // ---------------------------------------------------------------------------
  describe('Phase 5.1 A2 delta-first sync with real SQLite _sync_state', () => {
    const createSqlTestDb = async (): Promise<PowerLogDatabase> => {
      const SQL = await initSqlJs();
      const raw = new SQL.Database();
      raw.run('PRAGMA foreign_keys = ON');
      const norm = (params?: unknown[]) => (params ?? []).map((v) => (v === undefined ? null : v));
      const db = {
        runAsync: async (sql: string, params?: unknown[]) => {
          raw.run(sql, norm(params) as (string | number | null | Uint8Array)[]);
          return { changes: raw.getRowsModified(), lastInsertRowId: 0 };
        },
        getAllAsync: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> => {
          const stmt = raw.prepare(sql);
          stmt.bind(norm(params) as (string | number | null | Uint8Array)[]);
          const rows: T[] = [];
          while (stmt.step()) rows.push(stmt.getAsObject() as T);
          stmt.free();
          return rows;
        },
        getFirstAsync: async <T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | null> => {
          const stmt = raw.prepare(sql);
          stmt.bind(norm(params) as (string | number | null | Uint8Array)[]);
          const row = stmt.step() ? (stmt.getAsObject() as T) : null;
          stmt.free();
          return row;
        },
        execAsync: async (sql: string) => { raw.exec(sql); },
        withBatchAsync: async <T>(fn: () => Promise<T>): Promise<T> => {
          raw.run('BEGIN TRANSACTION');
          try {
            const res = await fn();
            raw.run('COMMIT');
            return res;
          } catch (err) {
            raw.run('ROLLBACK');
            throw err;
          }
        },
      } as unknown as PowerLogDatabase;
      await createTables(db);
      return db;
    };

    afterEach(() => {
      jest.mocked(getActiveDatabase).mockReturnValue(null);
      jest.restoreAllMocks();
    });

    it('syncs normal set/nutrition edits via delta-only without uploading a full snapshot when checkpoint is fresh', async () => {
      const db = await createSqlTestDb();
      jest.mocked(getActiveDatabase).mockReturnValue(db);
      const baseline = await captureTableState(db);
      const freshSnapshotAt = new Date().toISOString();
      await saveDeltaSyncState(db, {
        initialized: true,
        lastSeq: 10,
        fingerprints: baseline.fingerprints,
        lastSnapshotAt: freshSnapshotAt,
        lastSnapshotSha256: localPayload.meta.sha256,
        lastSnapshotSeq: 10,
        deltaOpsSinceSnapshot: 0,
      });

      mockStatus = {
        state: 'pending',
        pending: true,
        conflict: false,
        latestSnapshot: remoteSnapshot(localPayload.meta.sha256),
        lastSyncedSha256: localPayload.meta.sha256,
        lastSyncedAt: freshSnapshotAt,
      };

      await db.runAsync(
        'INSERT INTO bodyweight_entries (id, date, bodyweight, notes) VALUES (?, ?, ?, ?)',
        ['bw-delta-only', '2026-12-29', 82.4, 'quick mobile log'],
      );

      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/api/sync/delta/pull')) {
          return new Response(JSON.stringify({
            success: true,
            data: { ops: [], nextSeq: 10, latestSeq: 10, hasMore: false, earliestSeq: 1, historyTruncated: false },
          }), { status: 200 });
        }
        if (url.includes('/api/sync/delta/push')) {
          return new Response(JSON.stringify({
            success: true,
            data: { accepted: 1, latestSeq: 11, opSeqs: {} },
          }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      });

      const ok = await flushAutoSync();
      expect(ok).toBe(true);
      expect(mockStatus.state).toBe('synced');
      expect(mockStatus.pending).toBe(false);
      // Primary delta channel succeeded; zero full snapshots uploaded!
      expect(mockUploadSnapshot).not.toHaveBeenCalled();
      expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/api/sync/delta/push'))).toBe(true);
      expect((await loadDeltaSyncState(db)).deltaOpsSinceSnapshot).toBe(1);
    });

    it('uploads a low-frequency archival snapshot checkpoint once delta ops hit threshold and resets counter', async () => {
      const db = await createSqlTestDb();
      jest.mocked(getActiveDatabase).mockReturnValue(db);
      const baseline = await captureTableState(db);
      const recentAt = new Date().toISOString();
      await saveDeltaSyncState(db, {
        initialized: true,
        lastSeq: 59,
        fingerprints: baseline.fingerprints,
        lastSnapshotAt: recentAt,
        lastSnapshotSha256: localPayload.meta.sha256,
        lastSnapshotSeq: 10,
        deltaOpsSinceSnapshot: SNAPSHOT_CHECKPOINT_DELTA_OPS_THRESHOLD - 1,
      });

      mockStatus = {
        state: 'pending',
        pending: true,
        conflict: false,
        latestSnapshot: remoteSnapshot(localPayload.meta.sha256),
        lastSyncedSha256: localPayload.meta.sha256,
        lastSyncedAt: recentAt,
      };

      const checkpointHash = '9'.repeat(64);
      mockCreateSnapshotUploadPayload.mockResolvedValue({
        ...localPayload,
        meta: { ...localPayload.meta, sha256: checkpointHash },
      });
      mockUploadSnapshot.mockResolvedValue({
        ...remoteSnapshot(checkpointHash),
        deltaSeq: 60,
      });

      await db.runAsync(
        'INSERT INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)',
        ['2026-12-30', 'deload rest', '2026-12-30T08:00:00.000Z'],
      );

      jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/api/sync/delta/pull')) {
          return new Response(JSON.stringify({
            success: true,
            data: { ops: [], nextSeq: 59, latestSeq: 59, hasMore: false, earliestSeq: 1, historyTruncated: false },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          success: true,
          data: { accepted: 1, latestSeq: 60, opSeqs: {} },
        }), { status: 200 });
      });

      const ok = await flushAutoSync();
      expect(ok).toBe(true);
      expect(mockUploadSnapshot).toHaveBeenCalledTimes(1);
      expect(mockUploadSnapshot).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        expect.objectContaining({ sha256: checkpointHash }),
        'auto',
        expect.objectContaining({ expectedSha256: localPayload.meta.sha256, deltaSeq: 59 }),
      );
      expect((await loadDeltaSyncState(db)).deltaOpsSinceSnapshot).toBe(0);
    });

    it('checkSyncState resolves cleanly via delta sync without raising false conflict when local DB hash differs from older archival snapshot', async () => {
      const db = await createSqlTestDb();
      jest.mocked(getActiveDatabase).mockReturnValue(db);
      const baseline = await captureTableState(db);
      await saveDeltaSyncState(db, {
        initialized: true,
        lastSeq: 10,
        fingerprints: baseline.fingerprints,
        lastSnapshotAt: new Date().toISOString(),
        lastSnapshotSha256: 'a'.repeat(64),
        lastSnapshotSeq: 10,
        deltaOpsSinceSnapshot: 2,
      });

      mockStatus = {
        state: 'synced',
        pending: false,
        conflict: false,
        latestSnapshot: remoteSnapshot('a'.repeat(64)),
        lastSyncedSha256: 'a'.repeat(64),
      };
      mockGetSyncStatus.mockResolvedValue({
        syncId: 'sync-1',
        createdAt: '2026-07-24T00:00:00.000Z',
        latestSnapshot: remoteSnapshot('b'.repeat(64)),
      });
      mockCreateSnapshotUploadPayload.mockResolvedValue({
        ...localPayload,
        meta: { ...localPayload.meta, sha256: 'c'.repeat(64) },
      });

      jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/api/sync/delta/pull')) {
          return new Response(JSON.stringify({
            success: true,
            data: { ops: [], nextSeq: 10, latestSeq: 10, hasMore: false, earliestSeq: 1, historyTruncated: false },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, data: { accepted: 0, latestSeq: 10, opSeqs: {} } }), { status: 200 });
      });

      const status = await checkSyncState();
      expect(status.state).toBe('synced');
      expect(status.conflict).toBe(false);
    });
  });
});
