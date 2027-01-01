import { getScopedLocalStorageItem, removeScopedLocalStorageItem } from '@/src/lib/storageNamespace';

import {
  runPostSeedLegacyMigrations,
  runPreSeedLegacyMigrations,
} from './legacyMigrations';
import { createTables } from './schema';
import { MIGRATION_TABLE_COLUMNS } from './schemaDescriptor';
import { seedExercises } from './seedExercises';
import { seedPrograms } from './seedPrograms';
import { seedProgramSummaries } from './seedProgramSummaries';
import type { PowerLogDatabase } from './types';

export const CURRENT_SCHEMA_VERSION = 24;

const LEGACY_COACH_PROFILE_STORAGE_KEY = 'ironbase-athlete-coach-ssot';
const DEFAULT_COACH_PROFILE_ROW_ID = 'default';
const LEGACY_DELTA_SYNC_STATE_STORAGE_KEY = 'ironbase-delta-sync-state-v1';
const DEFAULT_SYNC_STATE_ROW_ID = 'default';

/**
 * Ensures all declarative columns for a table exist using a single
 * `PRAGMA table_info(table)` call per table.
 */
const ensureTableColumns = async (db: PowerLogDatabase): Promise<void> => {
  for (const [tableName, columnSpecs] of Object.entries(MIGRATION_TABLE_COLUMNS)) {
    const existingColumns = await db.getAllAsync<{ name: string }>(
      `PRAGMA table_info(${tableName})`,
    );
    const existingSet = new Set(existingColumns.map((col) => col.name));
    for (const spec of columnSpecs) {
      if (!existingSet.has(spec.name)) {
        await db.execAsync(spec.alterSql);
        existingSet.add(spec.name);
      }
    }
  }
};

type LegacyFoodItem = {
  unitFat?: unknown;
  quantity?: unknown;
  [key: string]: unknown;
};

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const backfillFoodItemsUnitFat = (
  raw: string,
): { items: LegacyFoodItem[]; changed: boolean } | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  let changed = false;
  const items = parsed.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry as LegacyFoodItem;
    }
    const item = entry as LegacyFoodItem;
    if (isFiniteNumber(item.unitFat)) {
      return item;
    }
    changed = true;
    return { ...item, unitFat: 0 };
  });

  return { items: items as LegacyFoodItem[], changed };
};

const computeFoodItemsTotalFat = (items: LegacyFoodItem[]): number => {
  const sum = items.reduce((acc, item) => {
    if (!item || typeof item !== 'object') {
      return acc;
    }
    const unitFat = isFiniteNumber(item.unitFat) ? item.unitFat : 0;
    const quantity = isFiniteNumber(item.quantity) ? item.quantity : 1;
    const contribution = unitFat * quantity;
    return Number.isFinite(contribution) ? acc + contribution : acc;
  }, 0);

  return Math.max(0, Math.round(sum * 10) / 10);
};

const backfillLegacyFoodItemFat = async (db: PowerLogDatabase): Promise<void> => {
  try {
    const entries = await db.getAllAsync<{ id: string; food_items_json: string | null }>(
      `SELECT id, food_items_json FROM nutrition_entries
       WHERE food_items_json IS NOT NULL
         AND food_items_json != ''
         AND food_items_json != '[]'`,
    );

    for (const row of entries) {
      const raw = row.food_items_json;
      if (typeof raw !== 'string' || raw.length === 0) continue;

      const result = backfillFoodItemsUnitFat(raw);
      if (!result || !result.changed) continue;

      const totalFat = computeFoodItemsTotalFat(result.items);
      try {
        await db.runAsync(
          `UPDATE nutrition_entries SET food_items_json = ?, total_fat = ? WHERE id = ?`,
          [JSON.stringify(result.items), totalFat, row.id],
        );
      } catch {
        // Best-effort per-row update: skip and keep migrating.
      }
    }
  } catch {
    // Best-effort: ignore unexpected shapes/databases and keep migrating.
  }

  try {
    const presets = await db.getAllAsync<{ id: string; food_items_json: string | null }>(
      `SELECT id, food_items_json FROM nutrition_presets
       WHERE food_items_json IS NOT NULL
         AND food_items_json != ''
         AND food_items_json != '[]'`,
    );

    for (const preset of presets) {
      const raw = preset.food_items_json;
      if (typeof raw !== 'string' || raw.length === 0) continue;

      const result = backfillFoodItemsUnitFat(raw);
      if (!result || !result.changed) continue;

      try {
        await db.runAsync(
          `UPDATE nutrition_presets SET food_items_json = ? WHERE id = ?`,
          [JSON.stringify(result.items), preset.id],
        );
      } catch {
        // Best-effort per-row update: skip and keep migrating.
      }
    }
  } catch {
    // Best-effort: ignore unexpected shapes/databases and keep migrating.
  }
};

/**
 * v21→v22: One-time best-effort migration of any existing localStorage
 * athlete-coach SSOT profile into SQLite `athlete_coach_profile` so it is
 * backed up and synced across devices.
 */
const migrateLegacyCoachProfileToSqlite = async (db: PowerLogDatabase): Promise<void> => {
  try {
    const existing = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM athlete_coach_profile WHERE id = ? LIMIT 1',
      [DEFAULT_COACH_PROFILE_ROW_ID],
    );
    if (existing) return;

    const raw = getScopedLocalStorageItem(LEGACY_COACH_PROFILE_STORAGE_KEY);
    if (!raw) return;

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return;

    await db.runAsync(
      `INSERT OR IGNORE INTO athlete_coach_profile (
        id, enabled, phase_and_goal, injury_status,
        blacklist_exercises, whitelist_exercises, rpe_deload_rules, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        DEFAULT_COACH_PROFILE_ROW_ID,
        parsed.enabled === true ? 1 : 0,
        typeof parsed.phaseAndGoal === 'string' ? parsed.phaseAndGoal : '',
        typeof parsed.injuryStatus === 'string' ? parsed.injuryStatus : '',
        typeof parsed.blacklistExercises === 'string' ? parsed.blacklistExercises : '',
        typeof parsed.whitelistExercises === 'string' ? parsed.whitelistExercises : '',
        typeof parsed.rpeDeloadRules === 'string' ? parsed.rpeDeloadRules : '',
        new Date().toISOString(),
      ],
    );
  } catch {
    // Best-effort migration: never block DB boot.
  }
};

/**
 * v23→v24: One-time best-effort migration of the legacy localStorage delta sync
 * state (`ironbase-delta-sync-state-v1`) into the local-only SQLite
 * `_sync_state` and `_sync_row_fingerprints` tables.
 *
 * Idempotent: bails out immediately when the `_sync_state` default row already
 * exists. On success the legacy localStorage key is removed so the 5 MB
 * localStorage quota is freed right away.
 */
const migrateLegacyDeltaSyncStateToSqlite = async (db: PowerLogDatabase): Promise<void> => {
  try {
    const existing = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM _sync_state WHERE id = ? LIMIT 1',
      [DEFAULT_SYNC_STATE_ROW_ID],
    );
    if (existing) return;

    const raw = getScopedLocalStorageItem(LEGACY_DELTA_SYNC_STATE_STORAGE_KEY);
    if (!raw) return;

    let parsed: Record<string, unknown>;
    try {
      const json = JSON.parse(raw) as unknown;
      if (!json || typeof json !== 'object' || Array.isArray(json)) return;
      parsed = json as Record<string, unknown>;
    } catch {
      return;
    }

    const initialized = parsed.initialized === true ? 1 : 0;
    const numericLastSeq = Number(parsed.lastSeq);
    const lastSeq =
      Number.isFinite(numericLastSeq) && numericLastSeq >= 0 ? Math.floor(numericLastSeq) : 0;
    const pendingCursorAdvance = parsed.pendingCursorAdvance === true ? 1 : 0;
    const deferredOpsJson =
      Array.isArray(parsed.deferredOps) && parsed.deferredOps.length > 0
        ? JSON.stringify(parsed.deferredOps)
        : null;
    const rawHashes = parsed.rowHashes ?? parsed.fingerprints;

    const fingerprints: Array<{ tableName: string; rowId: string; fingerprint: string }> = [];
    if (rawHashes && typeof rawHashes === 'object' && !Array.isArray(rawHashes)) {
      for (const [tableName, rowMap] of Object.entries(rawHashes as Record<string, unknown>)) {
        if (typeof tableName !== 'string' || tableName.length === 0) continue;
        if (!rowMap || typeof rowMap !== 'object' || Array.isArray(rowMap)) continue;
        for (const [rowId, rawFingerprint] of Object.entries(rowMap as Record<string, unknown>)) {
          if (typeof rowId !== 'string' || rowId.length === 0) continue;
          if (rawFingerprint === null || rawFingerprint === undefined) continue;
          const fingerprint =
            typeof rawFingerprint === 'string' ? rawFingerprint : String(rawFingerprint);
          if (fingerprint.length === 0) continue;
          fingerprints.push({ tableName, rowId, fingerprint });
        }
      }
    }

    const updatedAt = new Date().toISOString();

    const writeState = async (): Promise<void> => {
      await db.runAsync(
        `INSERT OR REPLACE INTO _sync_state (
          id, initialized, last_seq, pending_cursor_advance, deferred_ops_json,
          delta_ops_since_snapshot, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          DEFAULT_SYNC_STATE_ROW_ID,
          initialized,
          lastSeq,
          pendingCursorAdvance,
          deferredOpsJson,
          0,
          updatedAt,
        ],
      );

      for (const entry of fingerprints) {
        await db.runAsync(
          `INSERT OR REPLACE INTO _sync_row_fingerprints (table_name, row_id, fingerprint, last_server_seq)
           VALUES (?, ?, ?, ?)`,
          [entry.tableName, entry.rowId, entry.fingerprint, 0],
        );
      }
    };

    const batchRunner = (
      db as unknown as { withBatchAsync?: (task: () => Promise<void>) => Promise<void> }
    ).withBatchAsync;

    if (typeof batchRunner === 'function') {
      await batchRunner.call(db, writeState);
    } else {
      await writeState();
    }

    removeScopedLocalStorageItem(LEGACY_DELTA_SYNC_STATE_STORAGE_KEY);
  } catch {
    // Best-effort migration: never block DB boot.
  }
};

export const runMigrations = async (db: PowerLogDatabase): Promise<void> => {
  await db.execAsync(`
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);
`);

  const current = await db.getFirstAsync<{ version: number }>(
    'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
  );
  const fromVersion = current?.version ?? 0;

  // ---------------------------------------------------------------------------
  // 1. DDL: tables, columns, and indexes. Do NOT bump schema_version yet —
  //    the bump only happens after every migration step below succeeds.
  // ---------------------------------------------------------------------------
  await createTables(db);
  // v18→v19: adds `set_form_analyses` table.
  // v19→v20: adds nutrition target/cycling/rollover + resolved targets columns.
  // v20→v21: adds `plan_adjustment_history` table + backfills `base_target_load`.
  // v21→v22: adds `athlete_coach_profile` table and migrates legacy localStorage SSOT.
  // v22→v23: adds VBT provenance columns (`set_form_analyses`, `workout_sets`) and
  //          intervention outcome ledger columns (`plan_adjustment_history`).
  // v23→v24: adds local-only `_sync_state` and `_sync_row_fingerprints` tables and
  //          migrates legacy `localStorage` delta sync state
  //          (`ironbase-delta-sync-state-v1`) into SQLite.

  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    await ensureTableColumns(db);
  }

  // Performance indexes on frequently-queried FK columns
  await db.execAsync(`
    CREATE INDEX IF NOT EXISTS idx_we_session ON workout_exercises(workout_session_id);
    CREATE INDEX IF NOT EXISTS idx_ws_exercise ON workout_sets(workout_exercise_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_date ON workout_sessions(date);
    CREATE INDEX IF NOT EXISTS idx_exercises_family ON exercises(lift_family);
    CREATE INDEX IF NOT EXISTS idx_exercises_role ON exercises(role);
    CREATE INDEX IF NOT EXISTS idx_bodyweight_date ON bodyweight_entries(date);
    CREATE INDEX IF NOT EXISTS idx_nutrition_date ON nutrition_entries(date);
    CREATE INDEX IF NOT EXISTS idx_nutrition_presets_updated ON nutrition_presets(updated_at);
    CREATE INDEX IF NOT EXISTS idx_nutrition_target_history_created ON nutrition_target_history(created_at);
    CREATE INDEX IF NOT EXISTS idx_pah_program_created ON plan_adjustment_history(program_id, created_at);
  `);

  // ---------------------------------------------------------------------------
  // 2. Pre-seed legacy data migrations (v < 10)
  // ---------------------------------------------------------------------------
  await runPreSeedLegacyMigrations(db, fromVersion);

  // ---------------------------------------------------------------------------
  // 3. Seeding — only when this database is behind the current schema version.
  // ---------------------------------------------------------------------------
  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    await seedExercises(db);
    await seedProgramSummaries(db);
    await seedPrograms(db);
  }

  // ---------------------------------------------------------------------------
  // 4. Post-seed legacy data migrations (v < 18) & recent upgrades (v20..v23)
  // ---------------------------------------------------------------------------
  await runPostSeedLegacyMigrations(db, fromVersion);

  // v19→v20: Backfill `unitFat` on legacy food items (entries + presets).
  if (fromVersion < 20) {
    await backfillLegacyFoodItemFat(db);
  }

  // v20→v21: Ensure existing planned_sets with an explicit target_load also carry
  // base_target_load so repeated microcycle adjustments never compound drift.
  if (fromVersion < 21) {
    try {
      await db.runAsync(
        `UPDATE planned_sets
         SET base_target_load = target_load
         WHERE target_load IS NOT NULL
           AND target_load > 0
           AND base_target_load IS NULL`,
      );
    } catch {
      // Best-effort backfill: never block migration.
    }
  }

  // v21→v22: Migrate any existing localStorage coach profile into SQLite.
  if (fromVersion < 22) {
    await migrateLegacyCoachProfileToSqlite(db);
  }

  // v23→v24: Migrate legacy localStorage delta sync state into SQLite `_sync_state`.
  if (fromVersion < 24) {
    await migrateLegacyDeltaSyncStateToSqlite(db);
  }

  // ---------------------------------------------------------------------------
  // 5. Only after all DDL, data migrations, and seeding succeed: record the
  //    new schema version.
  // ---------------------------------------------------------------------------
  if (fromVersion < CURRENT_SCHEMA_VERSION) {
    await db.runAsync('DELETE FROM schema_version');
    await db.runAsync('INSERT INTO schema_version (version) VALUES (?)', [CURRENT_SCHEMA_VERSION]);
  }
};
