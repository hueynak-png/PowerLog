import {
  getDatabase,
  getLocalBackupKeyPrefix,
  listLocalBackupKeys,
  loadSqlJs,
  readIndexedDbSnapshot,
} from '@/src/db/database';
import {
  exportLocalSnapshot,
  getLocalSnapshotMeta,
  restoreSnapshotBytes,
} from '@/src/db/snapshot';

import { getAppVersion } from './versionService';

export interface SnapshotUploadPayload {
  bytes: Uint8Array;
  meta: {
    sha256: string;
    schemaVersion: number;
    appVersion: string;
    platform: string;
  };
}

export interface DatabaseSnapshotMeta {
  sizeBytes: number;
  programCount: number;
  workoutSessionCount: number;
}

export const createSnapshotUploadPayload = async (): Promise<SnapshotUploadPayload> => {
  const [bytes, localMeta] = await Promise.all([exportLocalSnapshot(), getLocalSnapshotMeta()]);
  return {
    bytes,
    meta: {
      sha256: localMeta.sha256,
      schemaVersion: localMeta.schemaVersion,
      appVersion: getAppVersion(),
      platform: 'web',
    },
  };
};

export const formatSnapshotSize = (sizeBytes: number): string => {
  if (sizeBytes < 1024 * 1024) return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  return `${Math.round((sizeBytes / 1024 / 1024) * 10) / 10} MB`;
};

const getTimestampForFile = (): string => new Date().toISOString().replace(/[:.]/g, '-');

export const exportBackupFile = async (): Promise<string> => {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Backup export is available on web only.');
  }

  const bytes = await exportLocalSnapshot();
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const filename = `powerlog-backup-v${getAppVersion()}-${getTimestampForFile()}.sqlite`;
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return filename;
};

export const importBackupFile = async (
  file: File,
): Promise<{ backupId: string; createdAt: string }> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const result = await restoreSnapshotBytes(bytes);
  return { backupId: result.backupId, createdAt: result.createdAt };
};

export async function listBackupKeys(): Promise<string[]> {
  return listLocalBackupKeys();
}

async function inspectSnapshotMeta(bytes: Uint8Array): Promise<DatabaseSnapshotMeta> {
  const SQL = await loadSqlJs();
  const db = new SQL.Database(bytes);
  try {
    const programResult = db.exec('SELECT COUNT(*) FROM programs');
    const workoutSessionResult = db.exec('SELECT COUNT(*) FROM workout_sessions');
    const programCount =
      (programResult[0]?.values[0]?.[0] as number | undefined) ?? 0;
    const workoutSessionCount =
      (workoutSessionResult[0]?.values[0]?.[0] as number | undefined) ?? 0;

    return {
      sizeBytes: bytes.byteLength,
      programCount,
      workoutSessionCount,
    };
  } finally {
    db.close();
  }
}

export async function getBackupMeta(
  key: string,
): Promise<(DatabaseSnapshotMeta & { createdAt: string }) | null> {
  const bytes = await readIndexedDbSnapshot(key);
  if (!bytes) return null;

  const createdAt = key.replace(getLocalBackupKeyPrefix(), '');
  return { createdAt, ...(await inspectSnapshotMeta(bytes)) };
}

export async function getCurrentDbMeta(): Promise<DatabaseSnapshotMeta | null> {
  const bytes = await readIndexedDbSnapshot();
  if (!bytes) return null;

  return inspectSnapshotMeta(bytes);
}

export async function restoreFromBackup(
  backupKey: string,
): Promise<{ preRestoreBackupId: string }> {
  const bytes = await readIndexedDbSnapshot(backupKey);
  if (!bytes) {
    throw new Error(`Backup not found: ${backupKey}`);
  }

  const result = await restoreSnapshotBytes(bytes, { allowMissingOriginal: true });
  return { preRestoreBackupId: result.backupId };
}

/**
 * Counts completed workouts directly against the live open database without
 * loading a second SQLite copy into memory.
 */
export async function countCompletedWorkouts(): Promise<number> {
  try {
    const db = await getDatabase();
    const row = await db.getFirstAsync<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM workout_sessions WHERE ended_at IS NOT NULL',
    );
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}
