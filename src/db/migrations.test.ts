import { afterEach, describe, expect, it } from '@jest/globals';
import initSqlJs from 'sql.js/dist/sql-asm.js';

import { CURRENT_SCHEMA_VERSION, runMigrations } from '@/src/db/migrations';
import { MIGRATION_TABLE_COLUMNS } from '@/src/db/schemaDescriptor';
import type { PowerLogDatabase } from '@/src/db/types';

const createSqlJsTestDb = async (): Promise<{
  db: PowerLogDatabase;
  queries: string[];
}> => {
  const SQL = await initSqlJs();
  const raw = new SQL.Database();
  const queries: string[] = [];

  const normalize = (params?: unknown[]) =>
    (params ?? []).map((value) => (value === undefined ? null : value)) as (
      | string
      | number
      | null
      | Uint8Array
    )[];

  const getAllAsync = async <T,>(sql: string, params?: unknown[]): Promise<T[]> => {
    queries.push(sql);
    const stmt = raw.prepare(sql);
    stmt.bind(normalize(params));
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    stmt.free();
    return rows;
  };

  const db: PowerLogDatabase = {
    execAsync: async (sql: string) => {
      queries.push(sql);
      raw.exec(sql);
    },
    runAsync: async (sql: string, params?: unknown[]) => {
      queries.push(sql);
      raw.run(sql, normalize(params));
      return { changes: raw.getRowsModified(), lastInsertRowId: 0 };
    },
    getAllAsync,
    getFirstAsync: async <T,>(sql: string, params?: unknown[]): Promise<T | null> => {
      const rows = await getAllAsync<T>(sql, params);
      return rows[0] ?? null;
    },
  };

  return { db, queries };
};

describe('runMigrations PRAGMA gate and v22 migration', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    });
  });

  it('runs at most one PRAGMA table_info per table when upgrading and zero on subsequent v22 boot', async () => {
    const { db, queries } = await createSqlJsTestDb();

    // First boot runs full initialization and stamps CURRENT_SCHEMA_VERSION.
    await runMigrations(db);
    const firstBootPragmas = queries.filter((sql) => sql.startsWith('PRAGMA table_info('));
    expect(firstBootPragmas.length).toBe(Object.keys(MIGRATION_TABLE_COLUMNS).length);

    // Subsequent boot at CURRENT_SCHEMA_VERSION must run zero PRAGMA table_info checks.
    queries.length = 0;
    await runMigrations(db);
    const pragmaQueries = queries.filter((sql) =>
      sql.startsWith('PRAGMA table_info('),
    );
    expect(pragmaQueries).toEqual([]);

    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBe(24);
  });

  it('migrates legacy localStorage athlete-coach SSOT profile into SQLite during v21 -> v22 upgrade', async () => {
    const storage = new Map<string, string>();
    storage.set(
      'ironbase-athlete-coach-ssot',
      JSON.stringify({
        enabled: true,
        phaseAndGoal: 'Meet prep peak block',
        injuryStatus: 'Mild left shoulder impingement',
        blacklistExercises: 'Behind-the-neck press',
        whitelistExercises: 'Incline DB press',
        rpeDeloadRules: 'Cap main lifts at RPE 8',
      }),
    );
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

    const { db } = await createSqlJsTestDb();
    await db.execAsync(`
      CREATE TABLE schema_version (version INTEGER NOT NULL);
      INSERT INTO schema_version (version) VALUES (21);
    `);

    await runMigrations(db);

    const row = await db.getFirstAsync<{
      id: string;
      enabled: number;
      phase_and_goal: string;
      injury_status: string;
      blacklist_exercises: string;
      whitelist_exercises: string;
      rpe_deload_rules: string;
      updated_at: string;
    }>('SELECT * FROM athlete_coach_profile WHERE id = ?', ['default']);

    expect(row).toMatchObject({
      id: 'default',
      enabled: 1,
      phase_and_goal: 'Meet prep peak block',
      injury_status: 'Mild left shoulder impingement',
      blacklist_exercises: 'Behind-the-neck press',
      whitelist_exercises: 'Incline DB press',
      rpe_deload_rules: 'Cap main lifts at RPE 8',
    });
    expect(typeof row?.updated_at).toBe('string');

    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(CURRENT_SCHEMA_VERSION);
  });

  it('upgrades a v22 database to v23 adding VBT provenance and intervention ledger columns with zero subsequent PRAGMAs', async () => {
    const { db, queries } = await createSqlJsTestDb();

    // Simulate a legacy v22 database lacking all v23 columns.
    await db.execAsync(`
      CREATE TABLE schema_version (version INTEGER NOT NULL);
      INSERT INTO schema_version (version) VALUES (22);
      CREATE TABLE workout_sets (
        id TEXT PRIMARY KEY,
        workout_exercise_id TEXT NOT NULL,
        set_number INTEGER NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        is_warmup INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE set_form_analyses (
        id TEXT PRIMARY KEY NOT NULL,
        workout_set_id TEXT,
        workout_session_id TEXT,
        exercise_id TEXT,
        exercise_name_en TEXT NOT NULL DEFAULT '',
        exercise_name_zh TEXT NOT NULL DEFAULT '',
        lift_family TEXT NOT NULL DEFAULT 'generic',
        analyzed_at TEXT NOT NULL,
        analyzed_date TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'video',
        rep_count INTEGER NOT NULL DEFAULT 0,
        calibrated INTEGER NOT NULL DEFAULT 0,
        suggested_rpe REAL,
        flag_summary_json TEXT NOT NULL DEFAULT '{}',
        reps_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE plan_adjustment_history (
        id TEXT PRIMARY KEY NOT NULL,
        program_id TEXT NOT NULL,
        cycle_id TEXT,
        scope TEXT NOT NULL,
        trigger_source TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'targeted_load',
        status TEXT NOT NULL DEFAULT 'applied',
        summary_text TEXT NOT NULL,
        reason_codes_json TEXT NOT NULL DEFAULT '[]',
        operations_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        rolled_back_at TEXT
      );
      INSERT INTO workout_sets (id, workout_exercise_id, set_number, completed, is_warmup)
      VALUES ('ws-v22', 'we-1', 1, 1, 0);
    `);

    await runMigrations(db);

    const workoutSetCols = new Set(
      (await db.getAllAsync<{ name: string }>('PRAGMA table_info(workout_sets)')).map((c) => c.name),
    );
    expect(workoutSetCols.has('vbt_suggested_rpe')).toBe(true);

    const formCols = new Set(
      (await db.getAllAsync<{ name: string }>('PRAGMA table_info(set_form_analyses)')).map((c) => c.name),
    );
    expect(formCols.has('tracking_mode')).toBe(true);
    expect(formCols.has('avg_confidence')).toBe(true);
    expect(formCols.has('warnings_json')).toBe(true);
    expect(formCols.has('suggested_rpe')).toBe(true);

    const adjustmentCols = new Set(
      (await db.getAllAsync<{ name: string }>('PRAGMA table_info(plan_adjustment_history)')).map((c) => c.name),
    );
    expect(adjustmentCols.has('baseline_metrics_json')).toBe(true);
    expect(adjustmentCols.has('outcome_metrics_json')).toBe(true);
    expect(adjustmentCols.has('outcome_evaluated_at')).toBe(true);

    // Existing rows are preserved.
    const preserved = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM workout_sets WHERE id = ?',
      ['ws-v22'],
    );
    expect(preserved?.id).toBe('ws-v22');

    // Subsequent boot at v23 runs 0 PRAGMA table_info checks.
    queries.length = 0;
    await runMigrations(db);
    expect(queries.filter((sql) => sql.startsWith('PRAGMA table_info('))).toEqual([]);
  });

  it('migrates legacy localStorage delta sync state into SQLite _sync_state and _sync_row_fingerprints during v23 -> v24 upgrade and clears localStorage', async () => {
    const storage = new Map<string, string>();
    storage.set(
      'ironbase-delta-sync-state-v1',
      JSON.stringify({
        version: 1,
        initialized: true,
        lastSeq: 42,
        rowHashes: {
          rest_days: {
            '2026-12-28': '{"date":"2026-12-28"}',
          },
        },
        deferredOps: [],
        pendingCursorAdvance: true,
      }),
    );
    const localStorageMock = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: localStorageMock,
      },
    });

    const { db } = await createSqlJsTestDb();
    await db.execAsync(`
      CREATE TABLE schema_version (version INTEGER NOT NULL);
      INSERT INTO schema_version (version) VALUES (23);
    `);

    await runMigrations(db);

    const syncState = await db.getFirstAsync<{
      id: string;
      initialized: number;
      last_seq: number;
      pending_cursor_advance: number;
    }>('SELECT * FROM _sync_state WHERE id = ?', ['default']);
    expect(syncState).toMatchObject({
      id: 'default',
      initialized: 1,
      last_seq: 42,
      pending_cursor_advance: 1,
    });

    const fingerprintRow = await db.getFirstAsync<{
      table_name: string;
      row_id: string;
      fingerprint: string;
      last_server_seq: number;
    }>('SELECT * FROM _sync_row_fingerprints WHERE table_name = ? AND row_id = ?', [
      'rest_days',
      '2026-12-28',
    ]);
    expect(fingerprintRow).toMatchObject({
      table_name: 'rest_days',
      row_id: '2026-12-28',
      fingerprint: '{"date":"2026-12-28"}',
      last_server_seq: 0,
    });

    expect(localStorageMock.getItem('ironbase-delta-sync-state-v1')).toBeNull();

    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(24);
  });

  it('still adds missing columns when upgrading from an older schema version (< CURRENT_SCHEMA_VERSION)', async () => {
    const { db } = await createSqlJsTestDb();

    // Simulate a legacy v19 database missing the v20 profile/nutrition columns.
    await db.execAsync(`
      CREATE TABLE schema_version (version INTEGER NOT NULL);
      INSERT INTO schema_version (version) VALUES (19);
      CREATE TABLE profile (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT 'Athlete',
        preferred_unit TEXT NOT NULL DEFAULT 'kg',
        default_session_duration INTEGER NOT NULL DEFAULT 90,
        preferred_training_days_per_week INTEGER NOT NULL DEFAULT 4
      );
    `);

    await runMigrations(db);

    const profileCols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(profile)');
    const colNames = new Set(profileCols.map((c) => c.name));
    expect(colNames.has('nutrition_goal')).toBe(true);
    expect(colNames.has('estimated_tdee')).toBe(true);
    expect(colNames.has('tdee_updated_at')).toBe(true);
  });
});
