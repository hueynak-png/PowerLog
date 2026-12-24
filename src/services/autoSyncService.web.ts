import { createSnapshotUploadPayload } from './snapshotBackupService';
import {
  getLocalSyncStatus,
  getSyncStatus,
  isSyncConflictError,
  type RemoteSnapshotMeta,
  subscribeToSyncStatus,
  updateCloudBackupStatus,
  uploadSnapshot,
} from './syncService';
import { subscribeToDatabasePersisted } from '@/src/db/persistenceEvents';

const UPLOAD_DELAY_MS = 8_000;
const PENDING_CHECK_MS = 15 * 60_000;
let uploadTimer: ReturnType<typeof setTimeout> | undefined;
let pendingCheckTimer: ReturnType<typeof setInterval> | undefined;
let disposePersistence: (() => void) | undefined;
let uploadInFlight: Promise<boolean> | undefined;

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const normalizedHash = (value: string | undefined) => value?.toLowerCase();
const isBlockedAutoSyncState = (state: ReturnType<typeof getLocalSyncStatus>['state']) =>
  state === 'error' || state === 'unavailable' || state === 'checking' || state === 'initial-backup-required';

const safeSyncError = (error: unknown, fallback: string): string => {
  const message = error instanceof Error ? error.message : '';
  if (/\b401\b|unauthori[sz]ed/i.test(message)) return '访问会话无效，请重新解锁应用。';
  if (/\b503\b|service.*unavailable|temporarily unavailable/i.test(message)) return 'Cloud backup service is unavailable';
  if (!message || message.length > 200 || /https?:\/\/|recovery key|token|cookie/i.test(message)) return fallback;
  return message;
};

export const checkSyncState = async (): Promise<ReturnType<typeof getLocalSyncStatus>> => {
  if (isOffline()) {
    updateCloudBackupStatus({ pending: true, state: 'offline' });
    return getLocalSyncStatus();
  }
  updateCloudBackupStatus({ state: 'checking', lastError: undefined });
  try {
    const [payload, status] = await Promise.all([createSnapshotUploadPayload(), getSyncStatus()]);
    const remote = status.latestSnapshot;
    const localHash = normalizedHash(payload.meta.sha256)!;
    const remoteHash = normalizedHash(remote?.sha256);
    const lastSyncedHash = normalizedHash(getLocalSyncStatus().lastSyncedSha256);
    const checked = { lastCheckAt: new Date().toISOString(), latestSnapshot: remote };
    if (!remote) updateCloudBackupStatus({ ...checked, pending: false, conflict: false, state: 'initial-backup-required' });
    else if (localHash === remoteHash) updateCloudBackupStatus({ ...checked, lastSyncedSha256: localHash, lastSyncedAt: new Date().toISOString(), pending: false, conflict: false, state: 'synced' });
    else if (!lastSyncedHash) updateCloudBackupStatus({ ...checked, pending: false, conflict: false, state: 'needs-choice' });
    else if (remoteHash === lastSyncedHash) updateCloudBackupStatus({ ...checked, pending: true, conflict: false, state: 'pending' });
    else if (localHash === lastSyncedHash) updateCloudBackupStatus({ ...checked, pending: false, conflict: false, state: 'remote-update' });
    else updateCloudBackupStatus({ ...checked, pending: false, conflict: true, state: 'conflict' });
  } catch (error) {
    const state = getLocalSyncStatus().state === 'unavailable' ? 'unavailable' : 'error';
    const message = safeSyncError(error, 'Cloud backup check failed');
    updateCloudBackupStatus({ state, lastError: message });
    throw new Error(message);
  }
  return getLocalSyncStatus();
};

export const markSyncDirty = (): void => {
  const current = getLocalSyncStatus();
  if (current.conflict || current.state === 'needs-choice' || current.state === 'remote-update') return;
  if (current.state === 'initial-backup-required') {
    updateCloudBackupStatus({ pending: false, conflict: false });
    return;
  }
  if (isBlockedAutoSyncState(current.state)) {
    updateCloudBackupStatus({ pending: true });
    return;
  }
  updateCloudBackupStatus({ pending: true, state: isOffline() ? 'offline' : 'pending' });
  scheduleAutoUpload();
};

export const scheduleAutoUpload = (): void => {
  if (uploadTimer) clearTimeout(uploadTimer);
  if (isOffline() || isBlockedAutoSyncState(getLocalSyncStatus().state)) return;
  uploadTimer = setTimeout(() => { void flushAutoSync(); }, UPLOAD_DELAY_MS);
};

export const flushAutoSync = async (): Promise<boolean> => {
  if (uploadInFlight) return uploadInFlight;
  if (uploadTimer) {
    clearTimeout(uploadTimer);
    uploadTimer = undefined;
  }
  uploadInFlight = (async () => {
    if (isOffline()) {
      updateCloudBackupStatus({ pending: true, state: 'offline' });
      return false;
    }
    const currentStatus = getLocalSyncStatus();
    if (isBlockedAutoSyncState(currentStatus.state)) return false;
    if (currentStatus.conflict || currentStatus.state === 'needs-choice' || currentStatus.state === 'remote-update') return false;

    if ((currentStatus.state === 'pending' || currentStatus.state === 'offline') && currentStatus.pending && Boolean(currentStatus.lastSyncedSha256)) {
      const lastSyncedHash = normalizedHash(currentStatus.lastSyncedSha256)!;
      let localHash: string | undefined;
      try {
        const payload = await createSnapshotUploadPayload();
        localHash = normalizedHash(payload.meta.sha256)!;
        if (localHash === lastSyncedHash) {
          updateCloudBackupStatus({
            pending: false,
            conflict: false,
            state: 'synced',
            lastSyncedSha256: localHash,
            lastSyncedAt: new Date().toISOString(),
          });
          return false;
        }
        updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
        await uploadSnapshot(payload.bytes, payload.meta, 'auto', { expectedSha256: lastSyncedHash });
        return true;
      } catch (error) {
        if (isSyncConflictError(error)) {
          if (error.latestSnapshot?.sha256 && normalizedHash(error.latestSnapshot.sha256) === localHash) {
            updateCloudBackupStatus({
              pending: false,
              conflict: false,
              state: 'synced',
              latestSnapshot: error.latestSnapshot,
              lastSyncedSha256: localHash,
              lastSyncedAt: new Date().toISOString(),
              lastError: undefined,
            });
            return false;
          }
          updateCloudBackupStatus({
            conflict: true,
            pending: true,
            state: 'conflict',
            latestSnapshot: error.latestSnapshot ?? getLocalSyncStatus().latestSnapshot,
            lastError: undefined,
          });
          return false;
        }
        updateCloudBackupStatus({ state: 'error', lastError: safeSyncError(error, 'Cloud backup upload failed') });
        return false;
      }
    }

    let state: ReturnType<typeof getLocalSyncStatus>;
    try {
      state = await checkSyncState();
    } catch {
      return false;
    }
    if (state.state !== 'pending' || !state.pending || !state.lastCheckAt || state.conflict) return false;
    updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
    try {
      const payload = await createSnapshotUploadPayload();
      const remote = state.latestSnapshot;
      if (normalizedHash(remote?.sha256) === normalizedHash(payload.meta.sha256)) {
        updateCloudBackupStatus({ pending: false, conflict: false, state: 'synced', lastSyncedSha256: payload.meta.sha256, lastSyncedAt: new Date().toISOString() });
        return false;
      }
      const currentStatus = getLocalSyncStatus();
      const expectedSha256 = normalizedHash(currentStatus.lastSyncedSha256) ?? normalizedHash(currentStatus.latestSnapshot?.sha256) ?? 'none';
      await uploadSnapshot(payload.bytes, payload.meta, 'auto', { expectedSha256 });
      return true;
    } catch (error) {
      if (isSyncConflictError(error)) {
        updateCloudBackupStatus({
          conflict: true,
          pending: true,
          state: 'conflict',
          latestSnapshot: error.latestSnapshot ?? getLocalSyncStatus().latestSnapshot,
          lastError: undefined,
        });
        return false;
      }
      updateCloudBackupStatus({ state: 'error', lastError: safeSyncError(error, 'Cloud backup upload failed') });
      return false;
    }
  })();
  try { return await uploadInFlight; } finally { uploadInFlight = undefined; }
};

export const overwriteCloudWithLocal = async (): Promise<RemoteSnapshotMeta> => {
  const payload = await createSnapshotUploadPayload();
  updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
  return uploadSnapshot(payload.bytes, payload.meta, 'manual', { force: true });
};

export const createInitialCloudBackup = async (
  confirm: () => boolean,
): Promise<RemoteSnapshotMeta | null> => {
  const checked = await checkSyncState();
  if (checked.state !== 'initial-backup-required' || checked.latestSnapshot) {
    throw new Error('云端状态已变化，请重新检查后再备份。');
  }
  if (!confirm()) return null;

  // The confirmation may have been open while another device uploaded. Recheck before
  // writing so the first-backup action can never silently become an overwrite.
  const rechecked = await checkSyncState();
  if (rechecked.state !== 'initial-backup-required' || rechecked.latestSnapshot) {
    throw new Error('云端状态已变化，请重新检查后再备份。');
  }

  updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
  try {
    const payload = await createSnapshotUploadPayload();
    return await uploadSnapshot(payload.bytes, payload.meta, 'manual', { expectedSha256: 'none' });
  } catch (error) {
    if (isSyncConflictError(error)) {
      updateCloudBackupStatus({
        conflict: true,
        pending: true,
        state: 'needs-choice',
        latestSnapshot: error.latestSnapshot ?? getLocalSyncStatus().latestSnapshot,
        lastError: undefined,
      });
      throw new Error('云端已存在备份，请先选择恢复云端版本或用本机覆盖。');
    }
    const message = safeSyncError(error, 'Cloud backup upload failed');
    updateCloudBackupStatus({ state: 'error', lastError: message });
    throw new Error(message);
  }
};

export const initializeAutoSync = (): (() => void) => {
  if (disposePersistence) return disposeAutoSync;
  disposePersistence = subscribeToDatabasePersisted(markSyncDirty);
  void checkSyncState()
    .then((state) => { if (state.state === 'pending' && state.pending) void flushAutoSync(); })
    .catch(() => undefined);
  pendingCheckTimer = setInterval(() => { if (getLocalSyncStatus().pending) void flushAutoSync(); }, PENDING_CHECK_MS);
  const onOnline = () => { void flushAutoSync(); };
  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') void flushAutoSync();
  };
  const onPageHide = () => { void flushAutoSync(); };
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    const s = getLocalSyncStatus();
    if (s.state === 'uploading' || (s.state === 'pending' && s.pending)) {
      void flushAutoSync();
      event.preventDefault();
      event.returnValue = '';
    }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  return () => {
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
    disposeAutoSync();
  };
};

export const disposeAutoSync = (): void => {
  if (uploadTimer) clearTimeout(uploadTimer);
  if (pendingCheckTimer) clearInterval(pendingCheckTimer);
  uploadTimer = undefined; pendingCheckTimer = undefined;
  disposePersistence?.(); disposePersistence = undefined;
};

export const uploadCompletedWorkoutSnapshot = async (): Promise<boolean> => flushAutoSync();
export { subscribeToSyncStatus };
