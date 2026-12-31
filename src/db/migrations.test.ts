import { describe, expect, it } from '@jest/globals';
import initSqlJs from 'sql.js/dist/sql-asm.js';

import { CURRENT_SCHEMA_VERSION, runMigrations } from '@/src/db/migrations';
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

describe('runMigrations PRAGMA gate', () => {
  it('skips PRAGMA table_info ensureColumn checks when already at CURRENT_SCHEMA_VERSION', async () => {
    const { db, queries } = await createSqlJsTestDb();

    // First boot runs full initialization and stamps CURRENT_SCHEMA_VERSION.
    await runMigrations(db);
    expect(
      queries.some((sql) => sql.startsWith('PRAGMA table_info(')),
    ).toBe(true);

    // Subsequent boot at CURRENT_SCHEMA_VERSION must not run 38 PRAGMA table_info checks.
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
