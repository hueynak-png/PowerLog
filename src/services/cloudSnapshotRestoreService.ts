import { CURRENT_SCHEMA_VERSION } from '@/src/db/migrations';
import {
  createPreRestoreBackup,
  exportLocalSnapshot,
  replaceLocalSnapshot,
  restoreSnapshotBytes,
  sha256Hex,
  validateDatabaseSnapshot,
  validateLocalDatabaseSnapshot,
  type LocalReplacementRunner,
  type SnapshotValidationResult,
} from '@/src/db/snapshot';

import {
  downloadLatestSnapshot,
  downloadSnapshotById,
  markSnapshotRestored,
  type RemoteSnapshotMeta,
} from './syncService';

type DownloadedSnapshot = { bytes: Uint8Array; meta: RemoteSnapshotMeta };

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
  runLocalReplacement?: LocalReplacementRunner;
}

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
  const { bytes, meta } = await dependencies.downloadLatestSnapshot();
  assertRemoteMetadata(meta);

  const downloadedHash = await dependencies.sha256Hex(bytes);
  if (downloadedHash.toLowerCase() !== meta.sha256.toLowerCase()) {
    throw new Error('Cloud snapshot checksum does not match its metadata.');
  }

  const restored = await restoreSnapshotBytes(bytes, {
    supportedSchemaVersion: dependencies.supportedSchemaVersion,
    runReplacement: dependencies.runLocalReplacement,
    deltaRestoreCursorSeq: meta.deltaSeq,
    snapshotMeta: { createdAt: meta.createdAt, sha256: meta.sha256 },
    validateDatabaseSnapshot: dependencies.validateDatabaseSnapshot,
    exportLocalSnapshot: dependencies.exportLocalSnapshot,
    createPreRestoreBackup: dependencies.createPreRestoreBackup,
    replaceLocalSnapshot: dependencies.replaceLocalSnapshot,
    validateLocalDatabaseSnapshot: dependencies.validateLocalDatabaseSnapshot,
    onValidated: () => {
      // Status is intentionally written only after the post-replacement checks.
      dependencies.markSnapshotRestored(meta);
    },
  });

  return { meta, backupId: restored.backupId };
};

export const restoreCloudSnapshotById = async (
  snapshotId: string,
  overrides: Partial<CloudSnapshotRestoreDependencies> = {},
): Promise<{ meta: RemoteSnapshotMeta; backupId: string }> =>
  restoreLatestCloudSnapshot({
    ...overrides,
    downloadLatestSnapshot: () => downloadSnapshotById(snapshotId),
  });
