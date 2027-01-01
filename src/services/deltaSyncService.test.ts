import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';
import initSqlJs from 'sql.js/dist/sql-asm.js';

import { getActiveDatabase, getDatabase } from '@/src/db/database';
import { createTables } from '@/src/db/schema';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  getScopedLocalStorageItem,
  migrateLegacyLocalStorageKey,
  removeScopedLocalStorageItem,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

import { cancelScheduledAutoSync, markSyncDirty, overwriteCloudWithLocal } from './autoSyncService';
import { restoreLatestCloudSnapshot, type CloudSnapshotRestoreDependencies } from './cloudSnapshotRestoreService';
import {
  applyRemoteDeltaOps,
  captureTableState,
  clearDeltaSyncState,
  clearPersistedDeltaState,
  DELTA_TABLE_COLUMNS,
  DELTA_TRACKED_TABLES,
  diffFingerprintsToOps,
  loadDeltaSyncState,
  loadPersistedDeltaState,
  pullDeltaOpsFromCloud,
  recordSnapshotCheckpoint,
  resetDeltaSyncBaseline,
  saveDeltaSyncState,
  shouldUploadSnapshotCheckpoint,
  SNAPSHOT_CHECKPOINT_DELTA_OPS_THRESHOLD,
  SNAPSHOT_CHECKPOINT_INTERVAL_MS,
  syncDeltaWithCloud,
  type RemoteDeltaOp,
} from './deltaSyncService';
import { createSnapshotUploadPayload } from './localBackupService';
import * as syncService from './syncService';
import { getWebClientId, markSnapshotRestored, updateCloudBackupStatus } from './syncService';

jest.mock('@/src/db/database', () => ({
  getActiveDatabase: jest.fn(() => null),
  getDatabase: jest.fn(),
}));
jest.mock('@/src/db/snapshot', () => {
  const actual = jest.requireActual('@/src/db/snapshot') as Record<string, unknown>;
  return { ...actual };
});
jest.mock('./localBackupService', () => ({ createSnapshotUploadPayload: jest.fn() }));

const createTestDb = async (): Promise<PowerLogDatabase> => {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  raw.run('PRAGMA foreign_keys = ON');

  const normalize = (params?: unknown[]) =>
    (params ?? []).map((v) => (v === undefined ? null : v));

  const runAsync = async (sql: string, params?: unknown[]) => {
    raw.run(sql, normalize(params) as (string | number | null | Uint8Array)[]);
    return { changes: raw.getRowsModified(), lastInsertRowId: 0 };
  };

  const getAllAsync = async <T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]> => {
    const stmt = raw.prepare(sql);
    stmt.bind(normalize(params) as (string | number | null | Uint8Array)[]);
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    stmt.free();
    return rows;
  };

  const getFirstAsync = async <T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T | null> => {
    const rows = await getAllAsync<T>(sql, params);
    return rows[0] ?? null;
  };

  const execAsync = async (sql: string) => {
    raw.exec(sql);
  };

  const withBatchAsync = async <T>(fn: () => Promise<T>): Promise<T> => {
    raw.run('BEGIN TRANSACTION');
    try {
      const res = await fn();
      raw.run('COMMIT');
      return res;
    } catch (err) {
      raw.run('ROLLBACK');
      throw err;
    }
  };

  const db = {
    runAsync,
    getAllAsync,
    getFirstAsync,
    execAsync,
    withBatchAsync,
  } as unknown as PowerLogDatabase;

  await createTables(db);
  return db;
};

describe('deltaSyncService', () => {
  const storageMap = new Map<string, string>();
  const originalWindow = globalThis.window;

  beforeEach(() => {
    storageMap.clear();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, value: string) => {
            storageMap.set(key, value);
          },
          removeItem: (key: string) => {
            storageMap.delete(key);
          },
        },
      },
    });
    clearPersistedDeltaState();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    });
    jest.restoreAllMocks();
  });

  it('tracks every requested table with the exact columns from the SQLite schema', async () => {
    const db = await createTestDb();
    expect(DELTA_TRACKED_TABLES).toEqual([
      'profile', 'exercises', 'workout_sessions', 'workout_exercises', 'workout_sets',
      'set_form_analyses', 'bodyweight_entries', 'nutrition_entries', 'nutrition_presets',
      'nutrition_target_history',
      'maxes', 'rest_days', 'weekly_reviews', 'program_day_reschedules',
      'athlete_coach_profile',
    ]);
    for (const table of DELTA_TRACKED_TABLES) {
      const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
      expect(DELTA_TABLE_COLUMNS[table]).toEqual(columns.map(({ name }) => name));
    }
  });

  it('detects row upserts and deletes against saved fingerprint baseline', async () => {
    const db = await createTestDb();

    await db.runAsync(
      'INSERT INTO bodyweight_entries (id, date, bodyweight, notes) VALUES (?, ?, ?, ?)',
      ['bw-1', '2026-12-27', 82.4, 'morning'],
    );
    const baseline = await captureTableState(db);
    await saveDeltaSyncState(db, {
      initialized: true,
      lastSeq: 5,
      fingerprints: baseline.fingerprints,
    });

    // Mutate bw-1, insert bw-2, delete nothing yet -> 2 upserts
    await db.runAsync(
      'UPDATE bodyweight_entries SET bodyweight = ? WHERE id = ?',
      [82.8, 'bw-1'],
    );
    await db.runAsync(
      'INSERT INTO bodyweight_entries (id, date, bodyweight, notes) VALUES (?, ?, ?, ?)',
      ['bw-2', '2026-12-28', 82.1, null],
    );

    const afterInsert = await captureTableState(db);
    const ops1 = diffFingerprintsToOps(await loadDeltaSyncState(db), afterInsert, '2026-12-28T08:00:00.000Z');
    expect(ops1).toHaveLength(2);
    expect(ops1.map((o) => `${o.opType}:${o.tableName}:${o.rowId}`).sort()).toEqual([
      'upsert:bodyweight_entries:bw-1',
      'upsert:bodyweight_entries:bw-2',
    ]);

    // Update baseline, then delete bw-2 -> 1 delete op
    await saveDeltaSyncState(db, {
      initialized: true,
      lastSeq: 7,
      fingerprints: afterInsert.fingerprints,
    });
    await db.runAsync('DELETE FROM bodyweight_entries WHERE id = ?', ['bw-2']);
    const afterDelete = await captureTableState(db);
    const ops2 = diffFingerprintsToOps(await loadDeltaSyncState(db), afterDelete, '2026-12-28T09:00:00.000Z');
    expect(ops2).toHaveLength(1);
    expect(ops2[0]).toMatchObject({
      opType: 'delete',
      tableName: 'bodyweight_entries',
      rowId: 'bw-2',
      payload: null,
    });
  });

  it('merges non-overlapping remote ops across tables without overwriting local dirty rows', async () => {
    const db = await createTestDb();

    // Seed local exercise for FK integrity when testing workout rows too
    await db.runAsync(
      'INSERT INTO bodyweight_entries (id, date, bodyweight, notes) VALUES (?, ?, ?, ?)',
      ['bw-local', '2026-12-28', 83.0, 'local edit'],
    );

    const remoteOps: RemoteDeltaOp[] = [
      {
        seq: 10,
        id: 'op-own',
        tableName: 'bodyweight_entries',
        rowId: 'bw-own',
        opType: 'upsert',
        payload: { id: 'bw-own', date: '2026-12-26', bodyweight: 81.0, notes: null },
        updatedAt: '2026-12-28T09:00:00.000Z',
        clientId: 'client-local',
      },
      {
        seq: 11,
        id: 'op-remote-nutrition',
        tableName: 'nutrition_entries',
        rowId: 'nut-remote',
        opType: 'upsert',
        payload: {
          id: 'nut-remote',
          date: '2026-12-28',
          status_tags: '[]',
          notes: 'logged on phone',
          ai_tags: null,
          food_items_json: '[]',
          total_calories: 2400,
          total_protein: 185,
          total_carbs: 260,
          total_fat: 65,
          updated_at: '2026-12-28T10:00:00.000Z',
          malicious_extra_column: 'ignored',
        },
        updatedAt: '2026-12-28T10:00:00.000Z',
        clientId: 'client-phone',
      },
      {
        seq: 12,
        id: 'op-conflict-local-row',
        tableName: 'bodyweight_entries',
        rowId: 'bw-local',
        opType: 'upsert',
        payload: { id: 'bw-local', date: '2026-12-28', bodyweight: 99.9, notes: 'stale remote' },
        updatedAt: '2026-12-28T09:59:00.000Z',
        clientId: 'client-phone',
      },
    ];

    const res = await applyRemoteDeltaOps(
      db,
      remoteOps,
      'client-local',
      new Set(['bodyweight_entries:bw-local']),
    );

    expect(res.skippedOwnOps).toBe(1);
    expect(res.appliedUpserts).toBe(1);
    expect(res.appliedDeletes).toBe(0);

    const bw = await db.getFirstAsync<{ bodyweight: number; notes: string }>(
      'SELECT bodyweight, notes FROM bodyweight_entries WHERE id = ?',
      ['bw-local'],
    );
    expect(bw).toEqual({ bodyweight: 83.0, notes: 'local edit' });

    const nut = await db.getFirstAsync<{ total_calories: number; notes: string }>(
      'SELECT total_calories, notes FROM nutrition_entries WHERE id = ?',
      ['nut-remote'],
    );
    expect(nut).toEqual({ total_calories: 2400, notes: 'logged on phone' });
  });

  it('updates workout parents in place with foreign keys enabled', async () => {
    const db = await createTestDb();
    await db.execAsync(`
      INSERT INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups)
      VALUES ('squat', 'Squat', 'Squat', 'strength', 'squat', 'main', '[]');
      INSERT INTO workout_sessions (id, date, started_at, notes)
      VALUES ('session-1', '2026-12-28', '2026-12-28T08:00:00.000Z', 'original session');
      INSERT INTO workout_exercises (id, workout_session_id, exercise_id, order_index)
      VALUES ('exercise-1', 'session-1', 'squat', 1);
      INSERT INTO workout_sets (id, workout_exercise_id, set_number, actual_weight)
      VALUES ('set-1', 'exercise-1', 1, 100);
    `);
    expect(await db.getFirstAsync('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 });
    const originalSession = await db.getFirstAsync<Record<string, unknown>>('SELECT rowid, * FROM workout_sessions');
    const originalExercise = await db.getFirstAsync<Record<string, unknown>>('SELECT * FROM workout_exercises');
    const originalSets = await db.getAllAsync('SELECT * FROM workout_sets');
    const captured = await captureTableState(db);
    const endedAt = '2026-12-28T09:00:00.000Z';
    const ops: RemoteDeltaOp[] = [
      {
        seq: 1,
        id: 'finish-session',
        tableName: 'workout_sessions',
        rowId: 'session-1',
        opType: 'upsert',
        payload: { ...captured.rowsByTable.workout_sessions['session-1'], ended_at: endedAt, total_volume: 500 },
        updatedAt: endedAt,
      },
      {
        seq: 2,
        id: 'edit-exercise',
        tableName: 'workout_exercises',
        rowId: 'exercise-1',
        opType: 'upsert',
        payload: { notes: 'paused reps' },
        updatedAt: endedAt,
      },
    ];

    expect(await applyRemoteDeltaOps(db, ops, 'local')).toMatchObject({ appliedUpserts: 2 });
    expect(await db.getFirstAsync('SELECT rowid, * FROM workout_sessions')).toEqual({
      ...originalSession, ended_at: endedAt, total_volume: 500,
    });
    expect(await db.getAllAsync('SELECT * FROM workout_exercises')).toEqual([
      { ...originalExercise, notes: 'paused reps' },
    ]);
    expect(await db.getAllAsync('SELECT * FROM workout_sets')).toEqual(originalSets);
    expect(await db.getAllAsync('PRAGMA foreign_key_check')).toEqual([]);
  });

  it('round-trips form analyses and date-keyed rest days through delta upserts and deletes', async () => {
    const source = await createTestDb();
    const target = await createTestDb();
    const baseline = await captureTableState(source);
    const date = '2026-12-28';
    const timestamp = `${date}T08:00:00.000Z`;
    await source.runAsync(
      'INSERT INTO set_form_analyses (id, analyzed_at, analyzed_date, rep_count) VALUES (?, ?, ?, ?)',
      ['analysis-1', timestamp, date, 4],
    );
    await source.runAsync('INSERT INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)', [
      date, 'recovery', timestamp,
    ]);
    const sourceRows = await captureTableState(source);
    const upserts = diffFingerprintsToOps(
      { initialized: true, lastSeq: 0, fingerprints: baseline.fingerprints },
      sourceRows,
    );
    expect(upserts).toMatchObject([
      { opType: 'upsert', tableName: 'set_form_analyses', rowId: 'analysis-1', payload: { rep_count: 4 } },
      { opType: 'upsert', tableName: 'rest_days', rowId: date, payload: { date, reason: 'recovery' } },
    ]);
    const remoteUpserts = upserts.map((op, index) => ({ ...op, seq: index + 1 }));
    // The primary key may only be present in rowId.
    remoteUpserts[1].payload = { reason: 'recovery', created_at: timestamp };
    expect(await applyRemoteDeltaOps(target, remoteUpserts, 'local')).toMatchObject({ appliedUpserts: 2 });
    expect(await captureTableState(target)).toEqual(sourceRows);

    await source.execAsync('DELETE FROM set_form_analyses; DELETE FROM rest_days;');
    const deletes = diffFingerprintsToOps(
      { initialized: true, lastSeq: 2, fingerprints: sourceRows.fingerprints },
      await captureTableState(source),
    );
    expect(deletes).toMatchObject([
      { opType: 'delete', tableName: 'set_form_analyses', rowId: 'analysis-1', payload: null },
      { opType: 'delete', tableName: 'rest_days', rowId: date, payload: null },
    ]);
    expect(await applyRemoteDeltaOps(target, deletes.map((op, index) => ({ ...op, seq: index + 3 })), 'local'))
      .toMatchObject({ appliedDeletes: 2 });
    expect(await captureTableState(target)).toEqual(baseline);
  });

  it('does not report rows from missing legacy tables as deletes', async () => {
    const db = await createTestDb();
    await db.runAsync(
      'INSERT INTO rest_days (date, created_at) VALUES (?, ?)',
      ['2026-12-28', '2026-12-28T08:00:00.000Z'],
    );
    const before = await captureTableState(db);
    await db.execAsync('DROP TABLE rest_days;');
    const after = await captureTableState(db);
    expect(after.unavailableTables).toEqual(new Set(['rest_days']));
    expect(diffFingerprintsToOps({ initialized: true, lastSeq: 1, fingerprints: before.fingerprints }, after))
      .toEqual([]);
  });

  it('advances the restored baseline to the cloud head with one limit=1 lookup without replaying ops', async () => {
    const db = await createTestDb();
    const date = '2026-12-28';
    const timestamp = `${date}T08:00:00.000Z`;
    await db.runAsync('INSERT INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)', [
      date, 'restored', timestamp,
    ]);
    const restored = await captureTableState(db);
    // Read the pre-upgrade persisted shape, then keep its cursor when marking the restore.
    setScopedLocalStorageItem('ironbase-delta-sync-state-v1', JSON.stringify({
      initialized: true,
      lastSeq: 5,
      fingerprints: { rest_days: { [date]: 'previous fingerprint' } },
    }));
    expect(loadPersistedDeltaState().fingerprints.rest_days[date]).toBe('previous fingerprint');
    markSnapshotRestored({ id: 'restored', createdAt: timestamp, sizeBytes: 100, sha256: 'a'.repeat(64), schemaVersion: 1 });
    const staleDelete: RemoteDeltaOp = {
      seq: 6,
      id: 'stale-delete',
      tableName: 'rest_days',
      rowId: date,
      opType: 'delete',
      payload: null,
      updatedAt: timestamp,
    };
    const fetchImpl = jest.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { ops: [staleDelete], nextSeq: 6, latestSeq: 10, hasMore: true },
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { ops: [{ ...staleDelete, seq: 10 }], nextSeq: 10, latestSeq: 10, hasMore: false },
      })));

    await resetDeltaSyncBaseline(db, { advanceRemoteCursor: true, fetchImpl });

    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      '/api/sync/delta/pull?sinceSeq=5&limit=1',
    ]);
    expect(await captureTableState(db)).toEqual(restored);
    expect(await loadDeltaSyncState(db)).toMatchObject({ initialized: true, lastSeq: 10, fingerprints: restored.fingerprints });
    // Legacy localStorage key is removed after migration into SQLite `_sync_state`.
    expect(getScopedLocalStorageItem('ironbase-delta-sync-state-v1')).toBeNull();
  });

  it('keeps the previous cursor when skipping the pull or when the cloud is offline', async () => {
    const db = await createTestDb();
    const before = await captureTableState(db);
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 5, fingerprints: before.fingerprints });
    await db.runAsync('INSERT INTO rest_days (date, created_at) VALUES (?, ?)', [
      '2026-12-28', '2026-12-28T08:00:00.000Z',
    ]);
    const fetchImpl = jest.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    await resetDeltaSyncBaseline(db, { advanceRemoteCursor: false, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
    await resetDeltaSyncBaseline(db, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await loadDeltaSyncState(db)).toMatchObject({
      initialized: true,
      lastSeq: 5,
      fingerprints: (await captureTableState(db)).fingerprints,
      pendingCursorAdvance: true,
    });
  });

  it('cancels the upload scheduled during replacement and baselines the restored web database', async () => {
    const db = await createTestDb();
    const date = '2026-12-28';
    const timestamp = `${date}T08:00:00.000Z`;
    const meta = { id: 'restored', createdAt: timestamp, sizeBytes: 1, sha256: 'b'.repeat(64), schemaVersion: 1 };
    const bytes = new Uint8Array([1]);
    const platform = jest.replaceProperty(Platform, 'OS', 'web');
    jest.mocked(getDatabase).mockResolvedValue(db);
    jest.useFakeTimers();
    const uploadTimer = jest.spyOn(globalThis, 'setTimeout');
    const clearTimeoutSpy = jest.spyOn(globalThis, 'clearTimeout');
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: {
        ops: [{
          seq: 12, id: 'remote-head', tableName: 'rest_days', rowId: '2026-01-01',
          opType: 'delete', payload: null, updatedAt: timestamp, clientId: 'phone',
        }],
        nextSeq: 12,
        latestSeq: 12,
        hasMore: false,
      },
    })));
    try {
      updateCloudBackupStatus({ state: 'synced', pending: false, conflict: false });
      const validateDatabaseSnapshot = jest.fn<CloudSnapshotRestoreDependencies['validateDatabaseSnapshot']>();
      const validateLocalDatabaseSnapshot = jest.fn<CloudSnapshotRestoreDependencies['validateLocalDatabaseSnapshot']>();
      await expect(restoreLatestCloudSnapshot({
        downloadLatestSnapshot: async () => ({ bytes, meta }),
        sha256Hex: async () => meta.sha256,
        exportLocalSnapshot: async () => new Uint8Array([0]),
        createPreRestoreBackup: async () => ({ backupId: 'pre-restore', createdAt: timestamp }),
        validateDatabaseSnapshot,
        validateLocalDatabaseSnapshot,
        replaceLocalSnapshot: async () => {
          await db.runAsync('INSERT INTO rest_days (date, created_at) VALUES (?, ?)', [date, timestamp]);
          markSyncDirty();
          expect(uploadTimer).toHaveBeenLastCalledWith(expect.any(Function), 8_000);
        },
      })).resolves.toEqual({ meta, backupId: 'pre-restore' });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(clearTimeoutSpy).toHaveBeenCalledWith(uploadTimer.mock.results[0].value);
      expect(await loadDeltaSyncState(db)).toMatchObject({
        initialized: true, lastSeq: 12, fingerprints: (await captureTableState(db)).fingerprints,
      });
    } finally {
      cancelScheduledAutoSync();
      uploadTimer.mockRestore();
      clearTimeoutSpy.mockRestore();
      jest.useRealTimers();
      platform.restore();
    }
  });

  it('continues when accessing localStorage itself throws', () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    Object.defineProperty(window, 'localStorage', {
      get: () => { throw new DOMException('Storage is disabled', 'SecurityError'); },
    });
    expect(() => migrateLegacyLocalStorageKey('test-key', 'owner', true)).not.toThrow();
    expect(getScopedLocalStorageItem('test-key')).toBeNull();
    expect(() => setScopedLocalStorageItem('test-key', 'value')).not.toThrow();
    expect(() => removeScopedLocalStorageItem('test-key')).not.toThrow();
    expect(loadPersistedDeltaState()).toMatchObject({ initialized: false, lastSeq: 0 });
    expect(getWebClientId()).toBeTruthy();
  });

  it('executes full pull -> merge -> push -> baseline refresh cycle via syncDeltaWithCloud', async () => {
    const db = await createTestDb();

    // Establish initial baseline
    const initialCapture = await captureTableState(db);
    await saveDeltaSyncState(db, {
      initialized: true,
      lastSeq: 3,
      fingerprints: initialCapture.fingerprints,
    });

    // Local device records a max entry
    await db.runAsync(
      'INSERT INTO maxes (id, lift_type, one_rm, source, date, notes) VALUES (?, ?, ?, ?, ?, ?)',
      ['max-local-1', 'squat', 180, 'manual', '2026-12-28', 'desktop PR'],
    );

    const pushedBodies: Array<{ ops: unknown[] }> = [];
    const mockFetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/sync/delta/pull')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              ops: [
                {
                  seq: 4,
                  id: 'remote-bw-op',
                  tableName: 'bodyweight_entries',
                  rowId: 'bw-from-phone',
                  opType: 'upsert',
                  payload: { id: 'bw-from-phone', date: '2026-12-28', bodyweight: 82.6, notes: 'phone' },
                  updatedAt: '2026-12-28T10:05:00.000Z',
                  clientId: 'client-phone',
                },
              ],
              nextSeq: 4,
              latestSeq: 4,
              hasMore: false,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/sync/delta/push')) {
        pushedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response(
          JSON.stringify({ success: true, data: { accepted: 1, latestSeq: 5 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as unknown as typeof fetch;

    const result = await syncDeltaWithCloud(db, {
      fetchImpl: mockFetch,
      clientId: 'client-desktop',
    });

    expect(result).toMatchObject({
      pulledOps: 1,
      appliedRemoteOps: 1,
      pushedOps: 1,
      latestSeq: 4,
      hasMore: false,
      deferredOps: 0,
      historyTruncated: false,
      deltaOpsSinceSnapshot: 2,
    });
    expect(pushedBodies).toHaveLength(1);
    expect(pushedBodies[0].ops).toHaveLength(1);

    // Both local max and remote bodyweight now coexist in local DB
    const maxRow = await db.getFirstAsync<{ one_rm: number }>(
      'SELECT one_rm FROM maxes WHERE id = ?',
      ['max-local-1'],
    );
    const bwRow = await db.getFirstAsync<{ bodyweight: number }>(
      'SELECT bodyweight FROM bodyweight_entries WHERE id = ?',
      ['bw-from-phone'],
    );
    expect(maxRow?.one_rm).toBe(180);
    expect(bwRow?.bodyweight).toBe(82.6);

    // The cursor stays at the highest pulled seq (4), not the push response head (5): our own
    // pushed op comes back once and is skipped by client id, and the next diff is empty.
    const nextState = await loadDeltaSyncState(db);
    expect(nextState.lastSeq).toBe(4);
    const nextDiff = diffFingerprintsToOps(nextState, await captureTableState(db));
    expect(nextDiff).toHaveLength(0);
  });

  // ---------------------------------------------------------------------------
  // Phase 0B regressions: pagination, cursor safety, concurrency, FK deferral and overwrite.
  // ---------------------------------------------------------------------------

  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  /** Fake `/api/sync/delta` backed by an in-memory op log (mirrors backend pull/push semantics). */
  const createCloudLog = (
    initialOps: RemoteDeltaOp[],
    options: {
      pageSize?: number;
      onPull?: (sinceSeq: number) => Promise<void> | void;
      onPush?: () => void;
    } = {},
  ) => {
    const log = [...initialOps];
    const pushes: Array<{ ops: Array<Record<string, unknown>> }> = [];
    const pageSize = options.pageSize ?? 200;
    const fetchImpl = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      const head = () => log.reduce((max, op) => Math.max(max, op.seq), 0);
      if (url.pathname.endsWith('/pull')) {
        const sinceSeq = Number(url.searchParams.get('sinceSeq') ?? 0);
        await options.onPull?.(sinceSeq);
        const rows = log.filter((op) => op.seq > sinceSeq).sort((a, b) => a.seq - b.seq);
        const page = rows.slice(0, pageSize);
        return jsonResponse({
          success: true,
          data: {
            ops: page,
            nextSeq: page.length > 0 ? page[page.length - 1].seq : sinceSeq,
            latestSeq: head(),
            hasMore: rows.length > pageSize,
          },
        });
      }
      if (url.pathname.endsWith('/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { ops: Array<Record<string, unknown>> };
        pushes.push(body);
        options.onPush?.();
        const clientId = (init?.headers as Record<string, string> | undefined)?.['X-PowerLog-Client-Id'];
        for (const op of body.ops) {
          log.push({ ...(op as unknown as RemoteDeltaOp), seq: head() + 1, clientId });
        }
        return jsonResponse({ success: true, data: { accepted: body.ops.length, latestSeq: head() } });
      }
      return new Response('{}', { status: 404 });
    }) as unknown as jest.MockedFunction<typeof fetch>;
    return { log, pushes, fetchImpl };
  };

  const bodyweightOp = (seq: number, rowId: string, clientId: string, overrides: Partial<RemoteDeltaOp> = {}): RemoteDeltaOp => ({
    seq,
    id: `op-${seq}`,
    tableName: 'bodyweight_entries',
    rowId,
    opType: 'upsert',
    payload: { id: rowId, date: '2026-12-28', bodyweight: 80 + seq / 10, notes: clientId },
    updatedAt: `2026-12-28T10:${String(seq % 60).padStart(2, '0')}:00.000Z`,
    clientId,
    ...overrides,
  });

  const pullUrls = (fetchImpl: jest.MockedFunction<typeof fetch>) =>
    fetchImpl.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/pull'));

  it('drains more than 10 pages when the server keeps reporting hasMore', async () => {
    const ops = Array.from({ length: 12 }, (_, index) => bodyweightOp(index + 1, `bw-${index + 1}`, 'phone'));
    const cloud = createCloudLog(ops, { pageSize: 1 });

    const pulled = await pullDeltaOpsFromCloud(0, cloud.fetchImpl);

    expect(pulled.ops.map((op) => op.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(pulled).toMatchObject({ syncedSeq: 12, latestSeq: 12, hasMore: false });
    expect(pullUrls(cloud.fetchImpl)).toHaveLength(12);
  });

  it('never reports the cloud head as synced when a drain stops early', async () => {
    const cloud = createCloudLog(
      Array.from({ length: 50 }, (_, index) => bodyweightOp(index + 1, `bw-${index + 1}`, 'phone')),
      { pageSize: 1 },
    );
    await expect(pullDeltaOpsFromCloud(0, cloud.fetchImpl, { maxPages: 3 })).resolves.toMatchObject({
      syncedSeq: 3, latestSeq: 50, hasMore: true,
    });

    // A page that makes no progress stops the drain without advancing past what was received.
    const stalled = jest.fn(async () => jsonResponse({
      data: { ops: [], nextSeq: 99, latestSeq: 99, hasMore: true },
    })) as unknown as typeof fetch;
    await expect(pullDeltaOpsFromCloud(7, stalled)).resolves.toEqual({
      ops: [], syncedSeq: 7, latestSeq: 99, hasMore: true,
    });
  });

  it('persists only the received cursor across >10 pages so a later cycle applies every remaining op', async () => {
    const db = await createTestDb();
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 0, fingerprints: (await captureTableState(db)).fingerprints });
    const ops = Array.from({ length: 14 }, (_, index) => bodyweightOp(index + 1, `bw-${index + 1}`, 'phone'));
    let stallAfter = 11;
    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const sinceSeq = Number(new URL(String(input), 'http://localhost').searchParams.get('sinceSeq'));
      // Simulate a server hiccup: after 11 pages it returns an empty page while still claiming hasMore.
      const page = sinceSeq >= stallAfter ? [] : ops.filter((op) => op.seq === sinceSeq + 1);
      return jsonResponse({ data: { ops: page, nextSeq: page[0]?.seq ?? sinceSeq, latestSeq: 14, hasMore: sinceSeq + 1 < 14 } });
    }) as unknown as typeof fetch;

    const first = await syncDeltaWithCloud(db, { fetchImpl, clientId: 'desktop' });
    expect(first).toMatchObject({ pulledOps: 11, appliedRemoteOps: 11, latestSeq: 11, hasMore: true });
    expect((await loadDeltaSyncState(db)).lastSeq).toBe(11);

    stallAfter = Number.POSITIVE_INFINITY;
    const second = await syncDeltaWithCloud(db, { fetchImpl, clientId: 'desktop' });
    expect(second).toMatchObject({ pulledOps: 3, appliedRemoteOps: 3, latestSeq: 14, hasMore: false });
    expect(await db.getFirstAsync('SELECT COUNT(*) AS count FROM bodyweight_entries')).toEqual({ count: 14 });
  });

  it('does not skip another device op that lands between our pull and our push', async () => {
    const db = await createTestDb();
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 3, fingerprints: (await captureTableState(db)).fingerprints });
    await db.runAsync(
      'INSERT INTO maxes (id, lift_type, one_rm, source, date, notes) VALUES (?, ?, ?, ?, ?, ?)',
      ['max-local', 'bench', 140, 'manual', '2026-12-28', null],
    );
    let tabletPushed = false;
    const cloud = createCloudLog([bodyweightOp(4, 'bw-phone', 'phone')], {
      onPush: () => {
        // The tablet's op reaches the cloud after our pull read the log but before our push lands.
        if (tabletPushed) return;
        tabletPushed = true;
        cloud.log.push(bodyweightOp(5, 'bw-tablet', 'tablet'));
      },
    });

    const first = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(first).toMatchObject({ appliedRemoteOps: 1, pushedOps: 1, latestSeq: 4 });
    expect(cloud.log.map((op) => [op.seq, op.clientId])).toEqual([[4, 'phone'], [5, 'tablet'], [6, 'desktop']]);

    const second = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(second).toMatchObject({ pulledOps: 2, appliedRemoteOps: 1, pushedOps: 0, latestSeq: 6 });
    expect(await db.getFirstAsync('SELECT notes FROM bodyweight_entries WHERE id = ?', ['bw-tablet']))
      .toEqual({ notes: 'tablet' });
  });

  it('keeps local writes made while the pull was in flight dirty instead of swallowing them', async () => {
    const db = await createTestDb();
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 0, fingerprints: (await captureTableState(db)).fingerprints });
    const cloud = createCloudLog([bodyweightOp(1, 'bw-remote', 'phone')], {
      onPull: async (sinceSeq) => {
        if (sinceSeq === 0) {
          await db.runAsync('INSERT INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)', [
            '2026-12-29', 'written during pull', '2026-12-29T08:00:00.000Z',
          ]);
        }
      },
    });

    const first = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(first).toMatchObject({ appliedRemoteOps: 1, pushedOps: 0 });
    const pending = diffFingerprintsToOps(await loadDeltaSyncState(db), await captureTableState(db));
    expect(pending.map((op) => [op.tableName, op.rowId, op.opType])).toEqual([['rest_days', '2026-12-29', 'upsert']]);

    const second = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(second.pushedOps).toBe(1);
    expect(cloud.pushes[0].ops).toEqual([expect.objectContaining({ tableName: 'rest_days', rowId: '2026-12-29' })]);
    expect(diffFingerprintsToOps(await loadDeltaSyncState(db), await captureTableState(db))).toEqual([]);
  });

  it('defers remote ops whose FK parent is missing and applies them once the parent arrives', async () => {
    const db = await createTestDb();
    await db.execAsync(`
      INSERT INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups)
      VALUES ('squat', 'Squat', 'Squat', 'strength', 'squat', 'main', '[]');
    `);
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 0, fingerprints: (await captureTableState(db)).fingerprints });
    const childOp: RemoteDeltaOp = {
      seq: 1,
      id: 'child',
      tableName: 'workout_exercises',
      rowId: 'we-1',
      opType: 'upsert',
      payload: { id: 'we-1', workout_session_id: 's-remote', exercise_id: 'squat', order_index: 1 },
      updatedAt: '2026-12-28T10:00:00.000Z',
      clientId: 'phone',
    };
    const parentOp: RemoteDeltaOp = {
      seq: 2,
      id: 'parent',
      tableName: 'workout_sessions',
      rowId: 's-remote',
      opType: 'upsert',
      payload: { id: 's-remote', date: '2026-12-28', started_at: '2026-12-28T09:00:00.000Z' },
      updatedAt: '2026-12-28T10:01:00.000Z',
      clientId: 'phone',
    };
    const cloud = createCloudLog([childOp]);

    const first = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(first).toMatchObject({ appliedRemoteOps: 0, deferredOps: 1, latestSeq: 1, pushedOps: 0 });
    expect((await loadDeltaSyncState(db)).deferredOps).toEqual([expect.objectContaining({ id: 'child', attempts: 1 })]);
    expect(await db.getFirstAsync('SELECT id FROM workout_exercises')).toBeNull();

    cloud.log.push(parentOp);
    const second = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(second).toMatchObject({ appliedRemoteOps: 2, deferredOps: 0, latestSeq: 2, pushedOps: 0 });
    expect((await loadDeltaSyncState(db)).deferredOps).toBeUndefined();
    expect(await db.getFirstAsync('SELECT workout_session_id FROM workout_exercises WHERE id = ?', ['we-1']))
      .toEqual({ workout_session_id: 's-remote' });
    expect(diffFingerprintsToOps(await loadDeltaSyncState(db), await captureTableState(db))).toEqual([]);
  });

  it('does not swallow a local write made while the reset fetches the cloud cursor', async () => {
    const db = await createTestDb();
    const cloud = createCloudLog([bodyweightOp(1, 'bw-old', 'phone'), bodyweightOp(2, 'bw-old-2', 'phone')], {
      onPull: async () => {
        await db.runAsync('INSERT INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)', [
          '2026-12-30', 'written during reset', '2026-12-30T08:00:00.000Z',
        ]).catch(() => undefined);
      },
    });

    await resetDeltaSyncBaseline(db, { advanceRemoteCursor: true, fetchImpl: cloud.fetchImpl });
    expect((await loadDeltaSyncState(db)).lastSeq).toBe(2);
    expect(await db.getFirstAsync('SELECT id FROM bodyweight_entries')).toBeNull();

    const result = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(result).toMatchObject({ appliedRemoteOps: 0, pushedOps: 1 });
    expect(cloud.pushes[0].ops).toEqual([expect.objectContaining({ tableName: 'rest_days', rowId: '2026-12-30' })]);
  });

  it('jumps to the cloud head on the next sync when the reset could not reach the cloud', async () => {
    const db = await createTestDb();
    await db.runAsync('INSERT INTO bodyweight_entries (id, date, bodyweight, notes) VALUES (?, ?, ?, ?)', [
      'bw-restored', '2026-12-01', 82, 'restored',
    ]);
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 2, fingerprints: {} as never });
    const offline = jest.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    await resetDeltaSyncBaseline(db, { advanceRemoteCursor: true, fetchImpl: offline });
    expect(await loadDeltaSyncState(db)).toMatchObject({ initialized: true, lastSeq: 2, pendingCursorAdvance: true });

    // Ops 3-4 predate the restore; replaying them would clobber the restored row.
    const cloud = createCloudLog([
      bodyweightOp(3, 'bw-restored', 'phone', { opType: 'delete', payload: null }),
      bodyweightOp(4, 'bw-stale', 'phone'),
    ]);
    const result = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });

    expect(pullUrls(cloud.fetchImpl)).toEqual([
      '/api/sync/delta/pull?sinceSeq=2&limit=1',
      '/api/sync/delta/pull?sinceSeq=4&limit=200',
    ]);
    expect(result).toMatchObject({ pulledOps: 0, appliedRemoteOps: 0, pushedOps: 0, latestSeq: 4 });
    expect(await db.getAllAsync('SELECT id FROM bodyweight_entries')).toEqual([{ id: 'bw-restored' }]);
    expect((await loadDeltaSyncState(db)).pendingCursorAdvance).toBeUndefined();
  });

  it('does not let a remote op overwrite a row edited locally while the pull was in flight', async () => {
    const db = await createTestDb();
    await db.runAsync('INSERT INTO bodyweight_entries (id, date, bodyweight, notes) VALUES (?, ?, ?, ?)', [
      'bw-shared', '2026-12-28', 82, 'v1',
    ]);
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 0, fingerprints: (await captureTableState(db)).fingerprints });
    const cloud = createCloudLog(
      [bodyweightOp(1, 'bw-shared', 'phone', { payload: { id: 'bw-shared', date: '2026-12-28', bodyweight: 82, notes: 'remote' } })],
      {
        onPull: async (sinceSeq) => {
          if (sinceSeq === 0) {
            await db.runAsync('UPDATE bodyweight_entries SET notes = ? WHERE id = ?', ['local during pull', 'bw-shared']);
          }
        },
      },
    );

    const first = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(first).toMatchObject({ appliedRemoteOps: 0, pushedOps: 0, latestSeq: 1 });
    expect(await db.getFirstAsync('SELECT notes FROM bodyweight_entries WHERE id = ?', ['bw-shared']))
      .toEqual({ notes: 'local during pull' });

    const second = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
    expect(second.pushedOps).toBe(1);
    expect(cloud.pushes[0].ops).toEqual([
      expect.objectContaining({ rowId: 'bw-shared', payload: expect.objectContaining({ notes: 'local during pull' }) }),
    ]);
  });

  it('forced cloud overwrite re-baselines at the cloud head instead of replaying historical remote ops', async () => {
    const db = await createTestDb();
    jest.mocked(getActiveDatabase).mockReturnValue(db);
    const meta = { id: 'forced', createdAt: '2026-12-28T12:00:00.000Z', sizeBytes: 1, sha256: 'c'.repeat(64), schemaVersion: 1 };
    jest.mocked(createSnapshotUploadPayload).mockResolvedValue({
      bytes: new Uint8Array([1]),
      meta: { sha256: meta.sha256, schemaVersion: 1, appVersion: 'test', platform: 'web' },
    });
    const upload = jest.spyOn(syncService, 'uploadSnapshot').mockResolvedValue(meta);
    // This device is behind (cursor 2) and the user chose "overwrite cloud with this device".
    // The phone row at seq 3 is exactly what the overwrite discards.
    await saveDeltaSyncState(db, { initialized: true, lastSeq: 2, fingerprints: (await captureTableState(db)).fingerprints });
    const cloud = createCloudLog([
      bodyweightOp(1, 'bw-ancient', 'phone'),
      bodyweightOp(3, 'bw-discarded', 'phone'),
      bodyweightOp(4, 'bw-discarded-2', 'phone'),
    ]);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(cloud.fetchImpl);

    try {
      await expect(overwriteCloudWithLocal()).resolves.toEqual(meta);
      expect(upload).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        expect.any(Object),
        'manual',
        expect.objectContaining({ force: true, deltaSeq: 2 }),
      );
      expect(pullUrls(fetchSpy as unknown as jest.MockedFunction<typeof fetch>)).toEqual([
        '/api/sync/delta/pull?sinceSeq=2&limit=1',
      ]);
      expect(await loadDeltaSyncState(db)).toMatchObject({
        initialized: true, lastSeq: 4, fingerprints: (await captureTableState(db)).fingerprints,
      });

      const next = await syncDeltaWithCloud(db, { fetchImpl: cloud.fetchImpl, clientId: 'desktop' });
      expect(next).toMatchObject({ pulledOps: 0, appliedRemoteOps: 0, pushedOps: 0 });
      expect(await db.getAllAsync('SELECT id FROM bodyweight_entries')).toEqual([]);
    } finally {
      jest.mocked(getActiveDatabase).mockReturnValue(null);
    }
  });

  // ---------------------------------------------------------------------------
  // Phase 5.1 regressions: A1 SQLite state, A2 archival checkpoints & tail restore,
  // A3 server-monotonic seq conflict authority & truncation detection.
  // ---------------------------------------------------------------------------

  it('Phase 5.1 A1: migrates legacy localStorage delta state into SQLite and frees localStorage', async () => {
    const db = await createTestDb();
    setScopedLocalStorageItem('ironbase-delta-sync-state-v1', JSON.stringify({
      version: 1,
      initialized: true,
      lastSeq: 19,
      rowHashes: { rest_days: { '2026-12-28': '{"date":"2026-12-28"}' } },
    }));

    const loaded = await loadDeltaSyncState(db);
    expect(loaded).toMatchObject({
      initialized: true,
      lastSeq: 19,
      fingerprints: expect.objectContaining({
        rest_days: { '2026-12-28': '{"date":"2026-12-28"}' },
      }),
    });
    expect(getScopedLocalStorageItem('ironbase-delta-sync-state-v1')).toBeNull();

    const rowCount = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM _sync_row_fingerprints',
    );
    expect(rowCount?.count).toBe(1);
    await clearDeltaSyncState(db);
    expect((await loadDeltaSyncState(db)).initialized).toBe(false);
  });

  it('Phase 5.1 A2: evaluates archival snapshot checkpoint cadence and resets counter on record', async () => {
    const db = await createTestDb();
    const baseMs = Date.parse('2026-12-28T00:00:00.000Z');
    const state0 = await loadDeltaSyncState(db);
    expect(shouldUploadSnapshotCheckpoint(state0, baseMs)).toBe(true);

    const afterCheckpoint = await recordSnapshotCheckpoint(db, {
      snapshotAt: '2026-12-28T00:00:00.000Z',
      sha256: 'a'.repeat(64),
      seq: 15,
    });
    expect(afterCheckpoint.deltaOpsSinceSnapshot).toBe(0);
    expect(shouldUploadSnapshotCheckpoint(afterCheckpoint, baseMs + 60_000)).toBe(false);
    expect(
      shouldUploadSnapshotCheckpoint(afterCheckpoint, baseMs + SNAPSHOT_CHECKPOINT_INTERVAL_MS),
    ).toBe(true);
    expect(
      shouldUploadSnapshotCheckpoint(
        { ...afterCheckpoint, deltaOpsSinceSnapshot: SNAPSHOT_CHECKPOINT_DELTA_OPS_THRESHOLD },
        baseMs + 60_000,
      ),
    ).toBe(true);
  });

  it('Phase 5.1 A2: cloud snapshot restore with deltaSeq replays tail delta ops instead of skipping them', async () => {
    const db = await createTestDb();
    const timestamp = '2026-12-28T08:00:00.000Z';
    const meta = {
      id: 'snap-ckpt',
      createdAt: timestamp,
      sizeBytes: 1,
      sha256: 'd'.repeat(64),
      schemaVersion: 24,
      deltaSeq: 10,
    };
    const bytes = new Uint8Array([1]);
    jest.mocked(getDatabase).mockResolvedValue(db);

    const cloud = createCloudLog([
      bodyweightOp(10, 'bw-already-in-snap', 'phone'),
      bodyweightOp(11, 'bw-tail-1', 'phone', {
        payload: { id: 'bw-tail-1', date: '2026-12-28', bodyweight: 84.5, notes: 'tail 1' },
      }),
      bodyweightOp(12, 'bw-tail-2', 'phone', {
        payload: { id: 'bw-tail-2', date: '2026-12-29', bodyweight: 84.2, notes: 'tail 2' },
      }),
    ]);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(cloud.fetchImpl);

    try {
      await restoreLatestCloudSnapshot({
        downloadLatestSnapshot: async () => ({ bytes, meta }),
        sha256Hex: async () => meta.sha256,
        exportLocalSnapshot: async () => new Uint8Array([0]),
        createPreRestoreBackup: async () => ({ backupId: 'pre-restore', createdAt: timestamp }),
        validateDatabaseSnapshot: jest.fn<CloudSnapshotRestoreDependencies['validateDatabaseSnapshot']>(),
        validateLocalDatabaseSnapshot: jest.fn<CloudSnapshotRestoreDependencies['validateLocalDatabaseSnapshot']>(),
        replaceLocalSnapshot: async () => {
          await db.runAsync(
            'INSERT INTO bodyweight_entries (id, date, bodyweight, notes) VALUES (?, ?, ?, ?)',
            ['bw-already-in-snap', '2026-12-27', 84.0, 'from snapshot'],
          );
        },
      });

      expect(pullUrls(fetchSpy as unknown as jest.MockedFunction<typeof fetch>)).toEqual([
        '/api/sync/delta/pull?sinceSeq=10&limit=200',
      ]);
      const rows = await db.getAllAsync<{ id: string }>(
        'SELECT id FROM bodyweight_entries ORDER BY id ASC',
      );
      expect(rows.map((r) => r.id)).toEqual(['bw-already-in-snap', 'bw-tail-1', 'bw-tail-2']);
      expect((await loadDeltaSyncState(db)).lastSeq).toBe(12);
    } finally {
      cancelScheduledAutoSync();
    }
  });

  it('Phase 5.1 A3: resolves remote conflicts by server-monotonic seq over skewed client clocks and ignores stale ops', async () => {
    const db = await createTestDb();
    const ops: RemoteDeltaOp[] = [
      {
        seq: 5,
        id: 'op-skewed-future-clock',
        tableName: 'bodyweight_entries',
        rowId: 'bw-race',
        opType: 'upsert',
        payload: { id: 'bw-race', date: '2026-12-28', bodyweight: 99.9, notes: 'skewed clock' },
        updatedAt: '2030-01-01T00:00:00.000Z',
        clientId: 'phone-skewed',
      },
      {
        seq: 10,
        id: 'op-newer-server-seq',
        tableName: 'bodyweight_entries',
        rowId: 'bw-race',
        opType: 'upsert',
        payload: { id: 'bw-race', date: '2026-12-28', bodyweight: 82.3, notes: 'canonical server seq' },
        updatedAt: '2026-12-28T08:00:00.000Z',
        clientId: 'phone-real',
      },
    ];

    const first = await applyRemoteDeltaOps(db, ops, 'desktop', new Set());
    expect(first.appliedTotal).toBe(1);
    expect(first.appliedRowSeqs.get('bodyweight_entries:bw-race')).toBe(10);
    expect(await db.getFirstAsync('SELECT bodyweight, notes FROM bodyweight_entries WHERE id = ?', ['bw-race']))
      .toEqual({ bodyweight: 82.3, notes: 'canonical server seq' });

    // Stale remote op with seq <= 10 must be ignored when existingRowServerSeqs has 10.
    const staleAttempt = await applyRemoteDeltaOps(
      db,
      [{ ...ops[0], seq: 9, id: 'op-stale-9' }],
      'desktop',
      new Set(),
      { bodyweight_entries: { 'bw-race': 10 } },
    );
    expect(staleAttempt.appliedTotal).toBe(0);
    expect(await db.getFirstAsync('SELECT bodyweight FROM bodyweight_entries WHERE id = ?', ['bw-race']))
      .toEqual({ bodyweight: 82.3 });
  });

  it('Phase 5.1 A3: surfaces historyTruncated when backend reports pruned delta log gap', async () => {
    const db = await createTestDb();
    await saveDeltaSyncState(db, {
      initialized: true,
      lastSeq: 5,
      fingerprints: (await captureTableState(db)).fingerprints,
    });
    const truncatedFetch = jest.fn(async () =>
      jsonResponse({
        data: { ops: [], nextSeq: 5, latestSeq: 6000, hasMore: false, earliestSeq: 1001, historyTruncated: true },
      }),
    ) as unknown as typeof fetch;

    const result = await syncDeltaWithCloud(db, { fetchImpl: truncatedFetch, clientId: 'desktop' });
    expect(result.historyTruncated).toBe(true);
  });
});
