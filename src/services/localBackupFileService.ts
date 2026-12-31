import { Platform } from 'react-native';

import { getDatabase } from '@/src/db/database';
import { CURRENT_SCHEMA_VERSION } from '@/src/db/migrations';
import {
  createPreRestoreBackup,
  exportLocalSnapshot,
  replaceLocalSnapshot,
  validateDatabaseSnapshot,
} from '@/src/db/snapshot';
import { runLocalDatabaseReplacement } from './autoSyncService.web';
import { getAppVersion } from './versionService';

// Quiesces automatic sync around the replacement and re-baselines delta sync afterwards.
const runLocalReplacement = <T>(replace: () => Promise<T>): Promise<T> =>
  Platform.OS === 'web' ? runLocalDatabaseReplacement(replace, getDatabase) : replace();

const getTimestampForFile = (): string => new Date().toISOString().replace(/[:.]/g, '-');

export const exportBackupFile = async (): Promise<string> => {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || typeof URL === 'undefined') {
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

export const importBackupFile = async (file: File): Promise<{ backupId: string; createdAt: string }> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  await validateDatabaseSnapshot(bytes, CURRENT_SCHEMA_VERSION);

  return runLocalReplacement(async () => {
    const originalBytes = await exportLocalSnapshot();
    const backup = await createPreRestoreBackup(originalBytes);

    try {
      await replaceLocalSnapshot(bytes);
    } catch (error) {
      await replaceLocalSnapshot(originalBytes).catch(() => undefined);
      throw error;
    }

    return backup;
  });
};
