import { Platform } from 'react-native';

import { getDatabase } from '@/src/db/database';
import { CURRENT_SCHEMA_VERSION } from '@/src/db/migrations';
import {
  createPreRestoreBackup,
  exportLocalSnapshot,
  replaceLocalSnapshot,
  sha256Hex,
  validateDatabaseSnapshot,
  validateLocalDatabaseSnapshot,
  type SnapshotValidationResult,
} from '@/src/db/snapshot';

import { runLocalDatabaseReplacement } from './autoSyncService.web';
import {
  downloadLatestSnapshot,
  downloadSnapshotById,
  markSnapshotRestored,
  type RemoteSnapshotMeta,
} from './syncService';

type DownloadedSnapshot = { bytes: Uint8Array; meta: RemoteSnapshotMeta };
type LocalReplacementRunner = <T>(replace: () => Promise<T>) => Promise<T>;

export interface CloudSnapshotRestoreDependencies {
  downloadLatestSnapshot: () => Promise<DownloadedSnapshot>;
  sha256Hex: (bytes: Uint8Array) => Promise<string>;
  validateDatabaseSnapshot: (bytes: Uint8Array, supportedSchemaVersion: number) => Promise<SnapshotValidationResult>;
  exportLocalSnapshot: () => Promise<Uint8Array>;
  createPreRestoreBackup: (snapshot?: Uint8Array) => Promise<{ backupId: string; createdAt: string }>;
  replaceLocalSnapshot: (bytes: Uint8Array) => Promise<void>;
  validateLocalDatabaseSnapshot: (supportedSchemaVersion: number) => Promise<SnapshotValidationResult>;
  markSnapshotRestored: (meta: RemoteSnapshotMeta) => void;
  supportedSchemaVersion: number;
  /**
   * Wraps the local replacement: quiesces automatic sync before it and re-baselines delta sync
   * after it. Defaults to the web runner (pass-through elsewhere).
   */
  runLocalReplacement?: LocalReplacementRunner;
}

const runLocalReplacementOnWeb: LocalReplacementRunner = (replace) =>
  Platform.OS === 'web' ? runLocalDatabaseReplacement(replace, getDatabase) : replace();

const defaultDependencies: CloudSnapshotRestoreDependencies = {
  downloadLatestSnapshot,
  sha256Hex,
  validateDatabaseSnapshot,
  exportLocalSnapshot,
  createPreRestoreBackup,
  replaceLocalSnapshot,
  validateLocalDatabaseSnapshot,
  markSnapshotRestored,
  supportedSchemaVersion: CURRENT_SCHEMA_VERSION,
  runLocalReplacement: runLocalReplacementOnWeb,
};

const assertRemoteMetadata = (meta: RemoteSnapshotMeta): void => {
  if (!Number.isSafeInteger(meta.schemaVersion) || meta.schemaVersion <= 0) {
    throw new Error('Invalid cloud snapshot metadata: schema version is missing or invalid.');
  }
  if (!/^[a-f0-9]{64}$/i.test(meta.sha256)) {
    throw new Error('Invalid cloud snapshot metadata: checksum is missing or invalid.');
  }
};

export const restoreLatestCloudSnapshot = async (
  overrides: Partial<CloudSnapshotRestoreDependencies> = {},
): Promise<{ meta: RemoteSnapshotMeta; backupId: string }> => {
  const dependencies = { ...defaultDependencies, ...overrides };
  const runLocalReplacement = dependencies.runLocalReplacement ?? runLocalReplacementOnWeb;
  const { bytes, meta } = await dependencies.downloadLatestSnapshot();
  assertRemoteMetadata(meta);

  const downloadedHash = await dependencies.sha256Hex(bytes);
  if (downloadedHash.toLowerCase() !== meta.sha256.toLowerCase()) {
    throw new Error('Cloud snapshot checksum does not match its metadata.');
  }

  // This is intentionally before every IndexedDB write or local status update.
  await dependencies.validateDatabaseSnapshot(bytes, dependencies.supportedSchemaVersion);

  const backup = await runLocalReplacement(async () => {
    // Read the rollback source only once in-flight sync work has settled, keeping the exact
    // original bytes in memory while also retaining the user-visible pre-restore backup.
    const originalBytes = await dependencies.exportLocalSnapshot();
    const preRestoreBackup = await dependencies.createPreRestoreBackup(originalBytes);

    try {
      await dependencies.replaceLocalSnapshot(bytes);
      await dependencies.validateLocalDatabaseSnapshot(dependencies.supportedSchemaVersion);

      // Status is intentionally written only after the post-replacement checks.
      dependencies.markSnapshotRestored(meta);
    } catch (restoreError) {
      try {
        await dependencies.replaceLocalSnapshot(originalBytes);
        await dependencies.validateLocalDatabaseSnapshot(dependencies.supportedSchemaVersion);
      } catch (rollbackError) {
        throw new Error(
          `恢复失败且本地回滚失败。Restore error: ${restoreError instanceof Error ? restoreError.message : 'unknown error'}. Rollback error: ${rollbackError instanceof Error ? rollbackError.message : 'unknown error'}.`,
        );
      }

      throw restoreError;
    }

    return preRestoreBackup;
  });

  return { meta, backupId: backup.backupId };
};

export const restoreCloudSnapshotById = async (
  snapshotId: string,
  overrides: Partial<CloudSnapshotRestoreDependencies> = {},
): Promise<{ meta: RemoteSnapshotMeta; backupId: string }> =>
  restoreLatestCloudSnapshot({
    ...overrides,
    downloadLatestSnapshot: () => downloadSnapshotById(snapshotId),
  });
