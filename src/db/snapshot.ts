import type { Database } from 'sql.js';

import {
  createDatabaseSnapshotBackup,
  exportDatabaseSnapshot,
  getDatabase,
  loadSqlJs,
  replaceDatabaseSnapshot,
} from './database';
import { CURRENT_SCHEMA_VERSION } from './migrations';
import type { PowerLogDatabase } from './types';

const REQUIRED_SNAPSHOT_TABLES = new Set(['schema_version', 'profile', 'workout_sessions']);

export interface SnapshotValidationResult {
  schemaVersion: number;
}

export interface LocalReplacementOptions {
  deltaRestoreCursorSeq?: number;
  snapshotMeta?: { createdAt?: string; sha256?: string };
}

export type LocalReplacementRunner = <T>(
  replace: () => Promise<T>,
  options?: LocalReplacementOptions,
) => Promise<T>;

export interface RestoreSnapshotOptions {
  supportedSchemaVersion?: number;
  /**
   * Wraps the local replacement window. Defaults to `runLocalDatabaseReplacement`
   * from `autoSyncService` so automatic sync is quiesced before replacement and
   * delta sync is re-baselined immediately afterwards.
   */
  runReplacement?: LocalReplacementRunner;
  /**
   * Optional cloud snapshot delta watermark (`X-PowerLog-Snapshot-Delta-Seq`).
   * When present, post-restore delta sync resumes from this seq and replays tail ops
   * instead of skipping to the cloud head.
   */
  deltaRestoreCursorSeq?: number;
  snapshotMeta?: { createdAt?: string; sha256?: string };
  /**
   * Optional callback executed inside the replacement window immediately after
   * post-replacement validation succeeds (e.g., `markSnapshotRestored`).
   */
  onValidated?: (validation: SnapshotValidationResult) => void | Promise<void>;
  /**
   * Optional post-restore client runtime reset (`true` or `{ reloadWeb?: boolean }`).
   * Runs after `runReplacement` completes successfully.
   */
  resetRuntime?: boolean | { reloadWeb?: boolean };
  /**
   * When true, permits restoring into an environment where no existing database
   * snapshot can be exported yet (e.g., recovery from an empty/corrupt current DB).
   */
  allowMissingOriginal?: boolean;
  /** Dependency overrides for isolated unit tests. */
  exportLocalSnapshot?: () => Promise<Uint8Array>;
  createPreRestoreBackup?: (snapshot?: Uint8Array) => Promise<{ backupId: string; createdAt: string }>;
  replaceLocalSnapshot?: (bytes: Uint8Array) => Promise<void>;
  validateDatabaseSnapshot?: (bytes: Uint8Array, supportedSchemaVersion: number) => Promise<SnapshotValidationResult>;
  validateLocalDatabaseSnapshot?: (supportedSchemaVersion: number) => Promise<SnapshotValidationResult>;
}

export interface RestoreSnapshotResult {
  backupId: string;
  createdAt: string;
  schemaVersion: number;
}

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

export const sha256Hex = async (bytes: Uint8Array): Promise<string> =>
  toHex(await crypto.subtle.digest('SHA-256', bytes));

export const exportLocalSnapshot = async (): Promise<Uint8Array> => exportDatabaseSnapshot();

export const createPreRestoreBackup = async (
  snapshot?: Uint8Array,
): Promise<{ backupId: string; createdAt: string }> => createDatabaseSnapshotBackup(snapshot);

export const replaceLocalSnapshot = async (bytes: Uint8Array): Promise<void> => {
  await replaceDatabaseSnapshot(bytes);
};

const assertRequiredTables = (tableNames: Iterable<string>): void => {
  const actualTables = new Set(tableNames);
  const missingTables = [...REQUIRED_SNAPSHOT_TABLES].filter((tableName) => !actualTables.has(tableName));
  if (missingTables.length > 0) {
    throw new Error(`Database snapshot is missing required table(s): ${missingTables.join(', ')}.`);
  }
};

const assertSupportedSchemaVersion = (value: unknown, supportedSchemaVersion: number): number => {
  const schemaVersion = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion <= 0) {
    throw new Error('Database snapshot schema version is missing or invalid.');
  }
  if (schemaVersion > supportedSchemaVersion) {
    throw new Error('Cloud snapshot uses a newer database schema. Update the app before restoring it.');
  }
  return schemaVersion;
};

/**
 * Opens a downloaded snapshot only in SQL.js memory and verifies that it is a
 * database the current application can safely restore. This deliberately does
 * not touch IndexedDB.
 */
export const validateDatabaseSnapshot = async (
  bytes: Uint8Array,
  supportedSchemaVersion: number,
): Promise<SnapshotValidationResult> => {
  let snapshotDb: Database | null = null;

  try {
    const SQL = await loadSqlJs();
    snapshotDb = new SQL.Database(bytes);
    snapshotDb.exec('SELECT 1');

    const tables = snapshotDb.exec("SELECT name FROM sqlite_master WHERE type = 'table'");
    const tableNames = tables.flatMap((result) => result.values.map((row) => String(row[0])));
    assertRequiredTables(tableNames);

    const versionResult = snapshotDb.exec('SELECT version FROM schema_version ORDER BY version DESC LIMIT 1');
    const version = versionResult[0]?.values[0]?.[0];
    const schemaVersion = assertSupportedSchemaVersion(version, supportedSchemaVersion);

    // These read-only queries ensure the required tables are queryable, not
    // merely listed in sqlite_master.
    snapshotDb.exec('SELECT COUNT(*) FROM profile');
    snapshotDb.exec('SELECT COUNT(*) FROM workout_sessions');

    return { schemaVersion };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Database snapshot')) throw error;
    if (error instanceof Error && error.message.startsWith('Cloud snapshot')) throw error;
    throw new Error(`Database snapshot validation failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  } finally {
    snapshotDb?.close();
  }
};

/** Verifies the database that is currently open after a replacement. */
export const validateLocalDatabaseSnapshot = async (
  supportedSchemaVersion: number,
): Promise<SnapshotValidationResult> => {
  const db: PowerLogDatabase = await getDatabase();
  const coreTables = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('schema_version', 'profile', 'workout_sessions')",
  );
  assertRequiredTables(coreTables.map((table) => table.name));

  const versionRow = await db.getFirstAsync<{ version: unknown }>(
    'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
  );
  const schemaVersion = assertSupportedSchemaVersion(versionRow?.version, supportedSchemaVersion);

  await db.getFirstAsync('SELECT COUNT(*) AS count FROM profile');
  await db.getFirstAsync('SELECT COUNT(*) AS count FROM workout_sessions');

  return { schemaVersion };
};

const defaultRunReplacement: LocalReplacementRunner = async (replace, options) => {
  const { runLocalDatabaseReplacement } =
    require('@/src/services/autoSyncService') as typeof import('@/src/services/autoSyncService');
  return runLocalDatabaseReplacement(replace, getDatabase, options);
};

/**
 * Single canonical snapshot restore pipeline shared by cloud snapshot restore,
 * local `.sqlite` file import, and local IndexedDB backup recovery:
 *   1. Validate incoming bytes in memory (zero IndexedDB mutation on failure).
 *   2. Quiesce automatic sync & await in-flight uploads/delta cycles.
 *   3. Capture original bytes & create a user-visible pre-restore backup.
 *   4. Atomically replace local DB & validate the live database post-restore.
 *   5. On any failure, roll back to original bytes & re-validate.
 *   6. Re-baseline delta sync at the current cloud head (inside `runReplacement`).
 *   7. Optionally reset client runtime stores/caches (`resetRuntime`).
 */
export const restoreSnapshotBytes = async (
  bytes: Uint8Array,
  options: RestoreSnapshotOptions = {},
): Promise<RestoreSnapshotResult> => {
  const supportedSchemaVersion = options.supportedSchemaVersion ?? CURRENT_SCHEMA_VERSION;
  const validateIncoming = options.validateDatabaseSnapshot ?? validateDatabaseSnapshot;
  const exportOriginal = options.exportLocalSnapshot ?? exportLocalSnapshot;
  const createBackup = options.createPreRestoreBackup ?? createPreRestoreBackup;
  const replaceLocal = options.replaceLocalSnapshot ?? replaceLocalSnapshot;
  const validateLocal = options.validateLocalDatabaseSnapshot ?? validateLocalDatabaseSnapshot;
  const runReplacement = options.runReplacement ?? defaultRunReplacement;

  // Step 1: validate before touching IndexedDB, backups, or sync state.
  await validateIncoming(bytes, supportedSchemaVersion);

  const restored = await runReplacement(
    async () => {
      let originalBytes: Uint8Array | null = null;
      try {
        originalBytes = await exportOriginal();
      } catch (exportError) {
        if (!options.allowMissingOriginal) throw exportError;
      }

      const backup =
        originalBytes !== null
          ? await createBackup(originalBytes)
          : { backupId: 'none', createdAt: new Date().toISOString() };

      try {
        await replaceLocal(bytes);
        const localValidation = await validateLocal(supportedSchemaVersion);
        await options.onValidated?.(localValidation ?? { schemaVersion: supportedSchemaVersion });
        return {
          backupId: backup.backupId,
          createdAt: backup.createdAt,
          schemaVersion: localValidation?.schemaVersion ?? supportedSchemaVersion,
        };
      } catch (restoreError) {
        if (originalBytes) {
          try {
            await replaceLocal(originalBytes);
            await validateLocal(supportedSchemaVersion);
          } catch (rollbackError) {
            throw new Error(
              `恢复失败且本地回滚失败。Restore error: ${restoreError instanceof Error ? restoreError.message : 'unknown error'}. Rollback error: ${rollbackError instanceof Error ? rollbackError.message : 'unknown error'}.`,
            );
          }
        }
        throw restoreError;
      }
    },
    options.deltaRestoreCursorSeq !== undefined || options.snapshotMeta !== undefined
      ? {
          deltaRestoreCursorSeq: options.deltaRestoreCursorSeq,
          snapshotMeta: options.snapshotMeta,
        }
      : undefined,
  );

  if (options.resetRuntime) {
    const { resetClientRuntimeAfterRestore } =
      require('@/src/services/restoreRuntimeService') as typeof import('@/src/services/restoreRuntimeService');
    const resetOptions = typeof options.resetRuntime === 'object' ? options.resetRuntime : undefined;
    await resetClientRuntimeAfterRestore(resetOptions);
  }

  return restored;
};

const getCurrentSchemaVersion = async (): Promise<number> => {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{ version: unknown }>(
    'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
  );
  const schemaVersion = typeof row?.version === 'number'
    ? row.version
    : Number(row?.version);

  if (!Number.isSafeInteger(schemaVersion) || schemaVersion <= 0) {
    throw new Error('Local database schema version is missing or invalid.');
  }

  return schemaVersion;
};

export const getLocalSnapshotMeta = async (): Promise<{
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  schemaVersion: number;
}> => {
  const [bytes, schemaVersion] = await Promise.all([
    exportLocalSnapshot(),
    getCurrentSchemaVersion(),
  ]);

  return {
    sizeBytes: bytes.byteLength,
    sha256: await sha256Hex(bytes),
    createdAt: new Date().toISOString(),
    schemaVersion,
  };
};
