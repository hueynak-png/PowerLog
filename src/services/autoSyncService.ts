import { createSnapshotUploadPayload } from './localBackupService';
import {
  loadDeltaSyncState,
  recordSnapshotCheckpoint,
  resetDeltaSyncBaseline,
  shouldUploadSnapshotCheckpoint,
  syncDeltaWithCloud,
  type DeltaSyncCycleResult,
} from './deltaSyncService';
import {
  getLocalSyncStatus,
  getSyncStatus,
  isSyncConflictError,
  type RemoteSnapshotMeta,
  subscribeToSyncStatus,
  updateCloudBackupStatus,
  uploadSnapshot,
  type UploadSnapshotOptions,
} from './syncService';
import { getActiveDatabase } from '@/src/db/database';
import { subscribeToDatabasePersisted } from '@/src/db/persistenceEvents';
import type { LocalReplacementOptions } from '@/src/db/snapshot';
import type { PowerLogDatabase } from '@/src/db/types';
import { getActiveUserId } from '@/src/lib/storageNamespace';

const UPLOAD_DELAY_MS = 8_000;
const PENDING_CHECK_MS = 15 * 60_000;
const ERROR_RETRY_DELAYS_MS = [15_000, 30_000, 60_000] as const;

type SnapshotUploadPayload = Awaited<ReturnType<typeof createSnapshotUploadPayload>>;
type DeltaSyncState = Awaited<ReturnType<typeof loadDeltaSyncState>>;

export interface FlushAutoSyncOptions {
  keepalive?: boolean;
  allowRetryFromError?: boolean;
}

let uploadTimer: ReturnType<typeof setTimeout> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryAttempts = 0;
let pendingCheckTimer: ReturnType<typeof setInterval> | undefined;
let disposePersistence: (() => void) | undefined;
let uploadInFlight: Promise<boolean> | undefined;
let uploadInFlightUserId: string | null | undefined;
let deltaSyncInFlight: Promise<DeltaSyncCycleResult | null> | undefined;
// > 0 while a local database replacement or forced overwrite runs; blocks automatic sync work.
let suspensionDepth = 0;

const isAutoSyncSuspended = (): boolean => suspensionDepth > 0;

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const normalizedHash = (value: string | undefined) => value?.toLowerCase();
const isBlockedAutoSyncState = (state: ReturnType<typeof getLocalSyncStatus>['state']) =>
  state === 'error' || state === 'unavailable' || state === 'checking' || state === 'initial-backup-required';
const isConflictOrDivergentState = (status: ReturnType<typeof getLocalSyncStatus>) =>
  Boolean(status.conflict) ||
  status.state === 'conflict' ||
  status.state === 'needs-choice' ||
  status.state === 'remote-update';
const isSameUser = (capturedUserId: string | null) => getActiveUserId() === capturedUserId;

const clearRetryTimer = (): void => {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
};

const resetRetryBackoff = (): void => {
  clearRetryTimer();
  retryAttempts = 0;
};

export const cancelScheduledAutoSync = (): void => {
  if (uploadTimer) {
    clearTimeout(uploadTimer);
    uploadTimer = undefined;
  }
  resetRetryBackoff();
};

const isAuthFailureError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : '';
  return /\b401\b|unauthori[sz]ed|访问会话无效/i.test(message);
};

const scheduleErrorRetry = (capturedUserId: string | null): void => {
  if (isOffline()) return;
  if (retryAttempts >= ERROR_RETRY_DELAYS_MS.length) return;
  clearRetryTimer();
  const delayMs = ERROR_RETRY_DELAYS_MS[retryAttempts];
  retryAttempts += 1;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    if (!isSameUser(capturedUserId)) return;
    if (isOffline()) return;
    const current = getLocalSyncStatus();
    if (current.state !== 'error') return;
    void flushAutoSync({ allowRetryFromError: true });
  }, delayMs);
};

const safeSyncError = (error: unknown, fallback: string): string => {
  const message = error instanceof Error ? error.message : '';
  if (/\b401\b|unauthori[sz]ed/i.test(message)) return '访问会话无效，请重新解锁应用。';
  if (/\b503\b|service.*unavailable|temporarily unavailable/i.test(message)) return 'Cloud backup service is unavailable';
  if (!message || message.length > 200 || /https?:\/\/|recovery key|token|cookie/i.test(message)) return fallback;
  return message;
};

/** Runs a delta cycle serialized against the single process-wide in-flight slot. */
const runSerializedDeltaSync = async (db: PowerLogDatabase): Promise<DeltaSyncCycleResult> => {
  // Never run two cycles against the same persisted baseline at once.
  while (deltaSyncInFlight) await deltaSyncInFlight.catch(() => null);
  const run = syncDeltaWithCloud(db);
  const tracked = run.then(
    (result) => result,
    () => null,
  );
  deltaSyncInFlight = tracked;
  try {
    return await run;
  } finally {
    if (deltaSyncInFlight === tracked) deltaSyncInFlight = undefined;
  }
};

const trySyncDeltasBestEffort = async (
  capturedUserId: string | null,
): Promise<DeltaSyncCycleResult | null> => {
  if (isAutoSyncSuspended()) return null;
  const db = getActiveDatabase();
  if (!db || !isSameUser(capturedUserId) || isOffline()) return null;
  try {
    return await runSerializedDeltaSync(db);
  } catch {
    return null;
  }
};

/**
 * Delta cycle entry point used by `checkSyncStateInternal`. Serialized with `deltaSyncInFlight`
 * and never throws — callers fall back to the archival snapshot SHA comparison on failure.
 */
const trySyncDeltasWithResult = async (
  db: PowerLogDatabase,
  capturedUserId: string | null,
): Promise<DeltaSyncCycleResult | null> => {
  if (isAutoSyncSuspended()) return null;
  while (deltaSyncInFlight) await deltaSyncInFlight.catch(() => null);
  if (isAutoSyncSuspended()) return null;
  if (!isSameUser(capturedUserId) || isOffline()) return null;
  try {
    return await runSerializedDeltaSync(db);
  } catch {
    return null;
  }
};

const tryResolveConflictViaDeltaMerge = async (
  capturedUserId: string | null,
  conflictMeta: RemoteSnapshotMeta | null,
  keepalive?: boolean,
): Promise<boolean> => {
  if (keepalive || !conflictMeta?.sha256) return false;
  const deltaRes = await trySyncDeltasBestEffort(capturedUserId);
  if (!deltaRes || deltaRes.appliedRemoteOps <= 0 || !isSameUser(capturedUserId)) {
    return false;
  }
  try {
    const mergedPayload = await createSnapshotUploadPayload();
    if (!isSameUser(capturedUserId)) return false;
    await uploadAutoSnapshot(mergedPayload, normalizedHash(conflictMeta.sha256)!, false);
    resetRetryBackoff();
    return true;
  } catch {
    return false;
  }
};

/**
 * Restores the `synced` state after a purely archival snapshot upload failed for a transient
 * reason. The primary delta sync already succeeded, so the device must keep syncing normally and
 * simply retry the archival checkpoint on a later cycle.
 */
const restoreSyncedStateAfterArchivalFailure = (): void => {
  const current = getLocalSyncStatus();
  if (isConflictOrDivergentState(current)) return;
  updateCloudBackupStatus({ state: 'synced', pending: false, conflict: false, lastError: undefined });
};

/**
 * Low-frequency archival snapshot checkpoint. Delta sync is the primary path; this uploads a full
 * snapshot only when the delta history grew large enough to warrant one. Failures are best effort
 * so `deltaOpsSinceSnapshot` stays intact and the next cycle retries cleanly.
 */
const uploadArchivalSnapshotCheckpoint = async (
  db: PowerLogDatabase,
  deltaSeq: number,
  capturedUserId: string | null,
): Promise<void> => {
  if (!isSameUser(capturedUserId) || isOffline()) return;

  const recordCheckpoint = async (uploaded: RemoteSnapshotMeta, fallbackSeq: number): Promise<void> => {
    try {
      await recordSnapshotCheckpoint(db, {
        snapshotAt: uploaded.createdAt || new Date().toISOString(),
        sha256: uploaded.sha256.toLowerCase(),
        seq: uploaded.deltaSeq ?? fallbackSeq,
      });
    } catch {
      // Delta bookkeeping is best effort.
    }
  };

  let uploaded: RemoteSnapshotMeta | null = null;
  let checkpointSeq = deltaSeq;

  try {
    const payload = await createSnapshotUploadPayload();
    if (!isSameUser(capturedUserId)) return;
    uploaded = await uploadSnapshot(payload.bytes, payload.meta, 'auto', {
      expectedSha256: getLocalSyncStatus().lastSyncedSha256,
      deltaSeq,
    });
  } catch (error) {
    if (!isSyncConflictError(error)) {
      // Transient failure: leave the checkpoint pending instead of breaking the synced state.
      restoreSyncedStateAfterArchivalFailure();
      return;
    }
    if (!isSameUser(capturedUserId)) return;

    // Another device moved the cloud head. Catch up with one delta cycle and retry the
    // checkpoint against the head we conflicted with.
    try {
      await runSerializedDeltaSync(db);
    } catch {
      // Best effort; the retry below decides whether this is a safe conflict.
    }
    if (!isSameUser(capturedUserId)) return;

    try {
      const refreshed = await loadDeltaSyncState(db);
      if (
        typeof refreshed.lastSeq === 'number' &&
        Number.isSafeInteger(refreshed.lastSeq) &&
        refreshed.lastSeq >= 0
      ) {
        checkpointSeq = Math.max(checkpointSeq, refreshed.lastSeq);
      }
    } catch {
      // Keep the original seq.
    }

    const latestSnapshot = error.latestSnapshot;
    if (
      typeof latestSnapshot?.deltaSeq === 'number' &&
      Number.isSafeInteger(latestSnapshot.deltaSeq) &&
      latestSnapshot.deltaSeq >= 0
    ) {
      checkpointSeq = Math.max(checkpointSeq, latestSnapshot.deltaSeq);
    }

    try {
      const retryPayload = await createSnapshotUploadPayload();
      if (!isSameUser(capturedUserId)) return;
      uploaded = await uploadSnapshot(retryPayload.bytes, retryPayload.meta, 'auto', {
        expectedSha256: latestSnapshot?.sha256,
        deltaSeq: checkpointSeq,
      });
    } catch (retryError) {
      if (isSyncConflictError(retryError)) {
        updateCloudBackupStatus({
          conflict: true,
          pending: true,
          state: 'conflict',
          latestSnapshot: retryError.latestSnapshot ?? getLocalSyncStatus().latestSnapshot,
          lastError: undefined,
        });
      } else {
        restoreSyncedStateAfterArchivalFailure();
      }
      return;
    }
  }

  if (!uploaded) return;
  await recordCheckpoint(uploaded, checkpointSeq);
};

/**
 * Re-captures the delta baseline after a full snapshot upload. When delta history already exists
 * we only record a checkpoint; otherwise the baseline is initialized at the new cloud head.
 */
const recordSnapshotAfterFullUpload = async (
  db: PowerLogDatabase | null,
  uploaded: RemoteSnapshotMeta,
): Promise<void> => {
  if (!db) return;
  try {
    let deltaState: DeltaSyncState | null = null;
    try {
      deltaState = await loadDeltaSyncState(db);
    } catch {
      deltaState = null;
    }
    if (!deltaState?.initialized) {
      await resetDeltaSyncBaseline(db, {
        advanceRemoteCursor: true,
        snapshotMeta: { createdAt: uploaded.createdAt, sha256: uploaded.sha256 },
      });
      return;
    }
    await recordSnapshotCheckpoint(db, {
      snapshotAt: uploaded.createdAt || new Date().toISOString(),
      sha256: uploaded.sha256.toLowerCase(),
      seq: uploaded.deltaSeq ?? deltaState.lastSeq,
    });
  } catch {
    // Delta bookkeeping is best effort and must never fail the upload flow.
  }
};

const readLocalDeltaSeq = async (db: PowerLogDatabase | null): Promise<number | undefined> => {
  if (!db) return undefined;
  try {
    const state = await loadDeltaSyncState(db);
    if (
      state &&
      typeof state.lastSeq === 'number' &&
      Number.isSafeInteger(state.lastSeq) &&
      state.lastSeq >= 0
    ) {
      return state.lastSeq;
    }
  } catch {
    // Delta bookkeeping is best effort.
  }
  return undefined;
};

const checkSyncStateInternal = async (
  precomputedPayload?: SnapshotUploadPayload,
  internalOptions?: { skipDeltaSync?: boolean },
): Promise<{ status: ReturnType<typeof getLocalSyncStatus>; payload: SnapshotUploadPayload | null }> => {
  const capturedUserId = getActiveUserId();
  if (isOffline()) {
    updateCloudBackupStatus({ pending: true, state: 'offline' });
    return { status: getLocalSyncStatus(), payload: precomputedPayload ?? null };
  }
  updateCloudBackupStatus({ state: 'checking', lastError: undefined });
  try {
    const [payload, status] = await Promise.all([
      precomputedPayload ? Promise.resolve(precomputedPayload) : createSnapshotUploadPayload(),
      getSyncStatus(),
    ]);
    if (!isSameUser(capturedUserId)) {
      return { status: getLocalSyncStatus(), payload };
    }
    const remote = status.latestSnapshot;

    // Delta-first divergence check: once delta history is initialized, an older archival
    // snapshot SHA on the server is expected. Reconcile via delta ops instead of flagging a
    // false "本机与云端数据存在差异" conflict or forcing a full snapshot upload.
    if (!internalOptions?.skipDeltaSync && remote && getLocalSyncStatus().lastSyncedSha256) {
      const db = getActiveDatabase();
      if (db) {
        let deltaState: DeltaSyncState | null = null;
        try {
          deltaState = await loadDeltaSyncState(db);
        } catch {
          deltaState = null;
        }
        if (!isSameUser(capturedUserId)) {
          return { status: getLocalSyncStatus(), payload };
        }
        if (deltaState?.initialized && !isAutoSyncSuspended() && !isOffline()) {
          const localBeforeDelta = getLocalSyncStatus();
          const deltaRes = await trySyncDeltasWithResult(db, capturedUserId);
          if (!isSameUser(capturedUserId)) {
            return { status: getLocalSyncStatus(), payload };
          }
          if (deltaRes && !deltaRes.historyTruncated) {
            const now = new Date().toISOString();
            if (deltaRes.pulledOps > 0 || deltaRes.pushedOps > 0 || localBeforeDelta.pending) {
              updateCloudBackupStatus({
                state: 'synced',
                pending: false,
                conflict: false,
                lastSyncedAt: now,
                lastCheckAt: now,
                latestSnapshot: remote,
                lastError: undefined,
              });
              resetRetryBackoff();
              return { status: getLocalSyncStatus(), payload };
            }
            updateCloudBackupStatus({
              state: 'synced',
              pending: false,
              conflict: false,
              lastCheckAt: now,
              latestSnapshot: remote,
            });
            resetRetryBackoff();
            return { status: getLocalSyncStatus(), payload };
          }
        }
      }
    }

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
    const nextStatus = getLocalSyncStatus();
    if (nextStatus.state !== 'pending') {
      resetRetryBackoff();
    }
    return { status: nextStatus, payload };
  } catch (error) {
    const message = safeSyncError(error, 'Cloud backup check failed');
    if (!isSameUser(capturedUserId)) throw new Error(message);
    const state = getLocalSyncStatus().state === 'unavailable' ? 'unavailable' : 'error';
    updateCloudBackupStatus({ state, lastError: message });
    throw new Error(message);
  }
};

export const checkSyncState = async (
  precomputedPayload?: SnapshotUploadPayload,
): Promise<ReturnType<typeof getLocalSyncStatus>> => {
  resetRetryBackoff();
  const result = await checkSyncStateInternal(precomputedPayload);
  return result.status;
};

export const markSyncDirty = (): void => {
  const current = getLocalSyncStatus();
  if (isConflictOrDivergentState(current)) {
    if (!current.pending) {
      updateCloudBackupStatus({ pending: true });
    }
    return;
  }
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
  const current = getLocalSyncStatus();
  if (isOffline() || isBlockedAutoSyncState(current.state) || isConflictOrDivergentState(current)) return;
  const capturedUserId = getActiveUserId();
  uploadTimer = setTimeout(() => {
    uploadTimer = undefined;
    if (!isSameUser(capturedUserId)) return;
    void flushAutoSync();
  }, UPLOAD_DELAY_MS);
};

const uploadAutoSnapshot = (
  payload: SnapshotUploadPayload,
  expectedSha256: string,
  keepalive?: boolean,
): Promise<RemoteSnapshotMeta> => {
  const options: UploadSnapshotOptions = keepalive
    ? { expectedSha256, keepalive: true }
    : { expectedSha256 };
  return uploadSnapshot(payload.bytes, payload.meta, 'auto', options);
};

export const flushAutoSync = async (options?: FlushAutoSyncOptions): Promise<boolean> => {
  if (isAutoSyncSuspended()) return false;
  const capturedUserId = getActiveUserId();
  if (uploadInFlight) {
    if (uploadInFlightUserId === capturedUserId) return uploadInFlight;
    const staleInFlight = uploadInFlight;
    await staleInFlight.catch(() => false);
    if (!isSameUser(capturedUserId)) return false;
    if (uploadInFlight) {
      return uploadInFlightUserId === capturedUserId ? uploadInFlight : false;
    }
  }
  if (!isSameUser(capturedUserId)) return false;
  if (uploadTimer) {
    clearTimeout(uploadTimer);
    uploadTimer = undefined;
  }
  const inFlight = (async () => {
    if (isOffline()) {
      updateCloudBackupStatus({ pending: true, state: 'offline' });
      return false;
    }
    const currentStatus = getLocalSyncStatus();
    if (isBlockedAutoSyncState(currentStatus.state)) {
      if (!(options?.allowRetryFromError && currentStatus.state === 'error')) {
        return false;
      }
    }
    if (isConflictOrDivergentState(currentStatus)) return false;

    // ------------------------------------------------------------------
    // Phase 5.1 (A2): delta-first primary sync.
    // Normal edits only push/pull delta ops; full snapshots are reserved
    // for low-frequency archival checkpoints or gap reconciliation.
    // ------------------------------------------------------------------
    const db = getActiveDatabase();
    const isDeltaFirstEligible =
      db !== null &&
      Boolean(currentStatus.lastSyncedSha256) &&
      currentStatus.state !== 'initial-backup-required';

    let deltaState: DeltaSyncState | null = null;
    if (isDeltaFirstEligible && db) {
      try {
        deltaState = await loadDeltaSyncState(db);
      } catch {
        deltaState = null;
      }
      if (!isSameUser(capturedUserId) || isAutoSyncSuspended()) return false;
    }

    if (isDeltaFirstEligible && db && deltaState?.initialized === true) {
      if (!options?.keepalive) {
        updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
      }
      let deltaRes: DeltaSyncCycleResult | null = null;
      let deltaError: unknown = null;
      try {
        deltaRes = await runSerializedDeltaSync(db);
      } catch (error) {
        deltaError = error;
      }
      // A user switch or a database replacement started mid-flight: leave the status alone.
      if (!isSameUser(capturedUserId) || isAutoSyncSuspended()) return false;

      if (deltaRes && !deltaRes.historyTruncated) {
        const now = new Date().toISOString();
        updateCloudBackupStatus({
          pending: false,
          conflict: false,
          state: 'synced',
          lastSyncedAt: now,
          lastAutoUploadAt: now,
          lastError: undefined,
        });
        resetRetryBackoff();
        if (!options?.keepalive) {
          let latestDeltaState: DeltaSyncState | null = null;
          try {
            latestDeltaState = await loadDeltaSyncState(db);
          } catch {
            latestDeltaState = null;
          }
          if (latestDeltaState && shouldUploadSnapshotCheckpoint(latestDeltaState)) {
            await uploadArchivalSnapshotCheckpoint(db, latestDeltaState.lastSeq, capturedUserId);
          }
        }
        return true;
      }

      if (!deltaRes && deltaError) {
        const message = deltaError instanceof Error ? deltaError.message : 'Delta sync failed';
        const shouldFallBack = /\b503\b|delta sync migration is not initialized/i.test(message);
        if (!shouldFallBack) {
          if (isOffline()) {
            updateCloudBackupStatus({ state: 'offline', pending: true });
            return false;
          }
          updateCloudBackupStatus({ state: 'error', pending: true, lastError: message });
          if (!isAuthFailureError(deltaError) && !options?.keepalive) {
            scheduleErrorRetry(capturedUserId);
          }
          return false;
        }
      }
      // `historyTruncated` (or a not-yet-migrated delta endpoint) falls through to the
      // full-snapshot reconciliation path below so the pruned gap is reconciled via snapshot.
    }

    const canFastPath =
      (currentStatus.state === 'pending' ||
        currentStatus.state === 'offline' ||
        (options?.allowRetryFromError && currentStatus.state === 'error')) &&
      currentStatus.pending &&
      Boolean(currentStatus.lastSyncedSha256);

    if (canFastPath) {
      const lastSyncedHash = normalizedHash(currentStatus.lastSyncedSha256)!;
      let localHash: string | undefined;
      try {
        const payload = await createSnapshotUploadPayload();
        if (!isSameUser(capturedUserId)) return false;
        localHash = normalizedHash(payload.meta.sha256)!;
        if (localHash === lastSyncedHash) {
          updateCloudBackupStatus({
            pending: false,
            conflict: false,
            state: 'synced',
            lastSyncedSha256: localHash,
            lastSyncedAt: new Date().toISOString(),
          });
          resetRetryBackoff();
          return false;
        }
        updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
        const uploaded = await uploadAutoSnapshot(payload, lastSyncedHash, options?.keepalive);
        resetRetryBackoff();
        await recordSnapshotAfterFullUpload(db, uploaded);
        if (!options?.keepalive) {
          void trySyncDeltasBestEffort(capturedUserId);
        }
        return true;
      } catch (error) {
        if (!isSameUser(capturedUserId)) return false;
        if (isSyncConflictError(error)) {
          resetRetryBackoff();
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
          const merged = await tryResolveConflictViaDeltaMerge(
            capturedUserId,
            error.latestSnapshot,
            options?.keepalive,
          );
          if (merged) return true;
          updateCloudBackupStatus({
            conflict: true,
            pending: true,
            state: 'conflict',
            latestSnapshot: error.latestSnapshot ?? getLocalSyncStatus().latestSnapshot,
            lastError: undefined,
          });
          return false;
        }
        const message = safeSyncError(error, 'Cloud backup upload failed');
        const nextState = getLocalSyncStatus().state === 'unavailable' ? 'unavailable' : 'error';
        updateCloudBackupStatus({ state: nextState, lastError: message });
        if (nextState === 'error' && !isAuthFailureError(error) && !options?.keepalive) {
          scheduleErrorRetry(capturedUserId);
        }
        return false;
      }
    }

    let payload: SnapshotUploadPayload;
    try {
      payload = await createSnapshotUploadPayload();
    } catch (error) {
      if (!isSameUser(capturedUserId)) return false;
      const message = safeSyncError(error, 'Cloud backup check failed');
      updateCloudBackupStatus({ state: 'error', lastError: message });
      if (!isAuthFailureError(error) && !options?.keepalive) {
        scheduleErrorRetry(capturedUserId);
      }
      return false;
    }
    if (!isSameUser(capturedUserId)) return false;

    let state: ReturnType<typeof getLocalSyncStatus>;
    try {
      const checked = await checkSyncStateInternal(payload, { skipDeltaSync: true });
      state = checked.status;
    } catch (error) {
      if (
        isSameUser(capturedUserId) &&
        getLocalSyncStatus().state === 'error' &&
        !isAuthFailureError(error) &&
        !options?.keepalive
      ) {
        scheduleErrorRetry(capturedUserId);
      }
      return false;
    }
    if (!isSameUser(capturedUserId)) return false;
    if (state.state !== 'pending' || !state.pending || !state.lastCheckAt || state.conflict) return false;
    updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
    try {
      const remote = state.latestSnapshot;
      if (normalizedHash(remote?.sha256) === normalizedHash(payload.meta.sha256)) {
        updateCloudBackupStatus({ pending: false, conflict: false, state: 'synced', lastSyncedSha256: payload.meta.sha256, lastSyncedAt: new Date().toISOString() });
        resetRetryBackoff();
        return false;
      }
      const nextStatus = getLocalSyncStatus();
      const expectedSha256 = normalizedHash(nextStatus.lastSyncedSha256) ?? normalizedHash(nextStatus.latestSnapshot?.sha256) ?? 'none';
      const uploaded = await uploadAutoSnapshot(payload, expectedSha256, options?.keepalive);
      resetRetryBackoff();
      await recordSnapshotAfterFullUpload(db, uploaded);
      if (!options?.keepalive) {
        void trySyncDeltasBestEffort(capturedUserId);
      }
      return true;
    } catch (error) {
      if (!isSameUser(capturedUserId)) return false;
      if (isSyncConflictError(error)) {
        resetRetryBackoff();
        const merged = await tryResolveConflictViaDeltaMerge(
          capturedUserId,
          error.latestSnapshot,
          options?.keepalive,
        );
        if (merged) return true;
        updateCloudBackupStatus({
          conflict: true,
          pending: true,
          state: 'conflict',
          latestSnapshot: error.latestSnapshot ?? getLocalSyncStatus().latestSnapshot,
          lastError: undefined,
        });
        return false;
      }
      const message = safeSyncError(error, 'Cloud backup upload failed');
      const nextState = getLocalSyncStatus().state === 'unavailable' ? 'unavailable' : 'error';
      updateCloudBackupStatus({ state: nextState, lastError: message });
      if (nextState === 'error' && !isAuthFailureError(error) && !options?.keepalive) {
        scheduleErrorRetry(capturedUserId);
      }
      return false;
    }
  })();
  uploadInFlight = inFlight;
  uploadInFlightUserId = capturedUserId;
  try {
    return await inFlight;
  } finally {
    if (uploadInFlight === inFlight) {
      uploadInFlight = undefined;
      uploadInFlightUserId = undefined;
    }
  }
};

export const resetAutoSyncForUserSwitch = cancelScheduledAutoSync;

/**
 * Cancels pending automatic uploads/retries and waits until no upload or delta cycle is in flight.
 * Call before replacing the local database so no sync work reads or writes it mid-replacement.
 */
export const cancelAndAwaitAutoSync = async (): Promise<void> => {
  cancelScheduledAutoSync();
  // A settling upload may still start a best-effort delta cycle, so drain until idle.
  for (let round = 0; round < 5 && (uploadInFlight || deltaSyncInFlight); round += 1) {
    await Promise.allSettled([uploadInFlight, deltaSyncInFlight]);
  }
};

const rebaselineDeltaSyncBestEffort = async (
  resolveDatabase: () => PowerLogDatabase | null | Promise<PowerLogDatabase | null>,
  snapshotMeta?: { createdAt?: string; sha256?: string },
): Promise<void> => {
  let db: PowerLogDatabase | null = null;
  try {
    db = await resolveDatabase();
  } catch {
    db = null;
  }
  try {
    await resetDeltaSyncBaseline(
      db,
      snapshotMeta ? { advanceRemoteCursor: true, snapshotMeta } : { advanceRemoteCursor: true },
    );
  } catch {
    // Sync bookkeeping is best effort; it must never fail the user-visible operation.
  }
};

const rebaselineDeltaSyncAfterReplacement = async (
  resolveDatabase: () => PowerLogDatabase | null | Promise<PowerLogDatabase | null>,
  options?: LocalReplacementOptions,
): Promise<void> => {
  let db: PowerLogDatabase | null = null;
  try {
    db = await resolveDatabase();
  } catch {
    db = null;
  }

  const restoreSeq = options?.deltaRestoreCursorSeq;
  const hasRestoreCursor =
    typeof restoreSeq === 'number' && Number.isSafeInteger(restoreSeq) && restoreSeq >= 0;

  if (hasRestoreCursor) {
    // Cloud restore: resume from the restored snapshot's delta watermark instead of jumping to
    // the cloud head, so tail ops uploaded after that checkpoint are replayed immediately.
    try {
      await resetDeltaSyncBaseline(db, {
        cursorSeq: restoreSeq as number,
        snapshotMeta: options?.snapshotMeta,
      });
    } catch {
      return;
    }
    if (db) {
      try {
        await runSerializedDeltaSync(db);
      } catch {
        // Tail replay is best effort; the next sync cycle retries it.
      }
    }
    return;
  }

  try {
    await resetDeltaSyncBaseline(db, {
      advanceRemoteCursor: true,
      snapshotMeta: options?.snapshotMeta,
    });
  } catch {
    // Sync bookkeeping is best effort; it must never fail the user-visible operation.
  }
};

/**
 * Runs a local database replacement (cloud snapshot, local backup or file restore) with automatic
 * sync quiesced: timers are cancelled and in-flight uploads/delta cycles are awaited before
 * `replace` starts, no automatic upload or delta cycle can start while it runs, and after a
 * successful replacement the delta baseline is re-captured. Without that rebaseline the next delta
 * sync diffs the restored rows against stale fingerprints and pushes mass upserts/deletes to the
 * cloud (and from there to other devices). For cloud restores the cursor resumes from the restored
 * snapshot's watermark and tail delta ops are replayed right away; local backups/overwrites instead
 * advance to the current cloud head. Offline or unconfigured sync only skips the cursor advance; it
 * never fails the local restore.
 */
export const runLocalDatabaseReplacement = async <T>(
  replace: () => Promise<T>,
  resolveDatabase: () => Promise<PowerLogDatabase | null>,
  options?: LocalReplacementOptions,
): Promise<T> => {
  suspensionDepth += 1;
  try {
    await cancelAndAwaitAutoSync();
    const result = await replace();
    await rebaselineDeltaSyncAfterReplacement(resolveDatabase, options);
    return result;
  } finally {
    // markSyncDirty() during the replacement may have scheduled an upload; drop it.
    cancelScheduledAutoSync();
    suspensionDepth -= 1;
  }
};

export const overwriteCloudWithLocal = async (): Promise<RemoteSnapshotMeta> => {
  suspensionDepth += 1;
  try {
    await cancelAndAwaitAutoSync();
    const deltaSeq = await readLocalDeltaSeq(getActiveDatabase());
    const payload = await createSnapshotUploadPayload();
    updateCloudBackupStatus({ state: 'uploading', lastError: undefined });
    const uploaded = await uploadSnapshot(payload.bytes, payload.meta, 'manual', {
      force: true,
      ...(deltaSeq !== undefined ? { deltaSeq } : {}),
    });
    resetRetryBackoff();
    // The forced snapshot is now the cloud truth. Re-baseline at the cloud head instead of clearing
    // the delta state: a cleared cursor (lastSeq 0) made the next delta sync replay every historical
    // remote op onto this device and resurrect rows the overwrite had just discarded.
    await rebaselineDeltaSyncBestEffort(() => getActiveDatabase(), {
      createdAt: uploaded.createdAt,
      sha256: uploaded.sha256,
    });
    return uploaded;
  } finally {
    suspensionDepth -= 1;
  }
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
    const deltaSeq = await readLocalDeltaSeq(getActiveDatabase());
    const payload = await createSnapshotUploadPayload();
    const uploaded = await uploadSnapshot(payload.bytes, payload.meta, 'manual', {
      expectedSha256: 'none',
      ...(deltaSeq !== undefined ? { deltaSeq } : {}),
    });
    resetRetryBackoff();
    await rebaselineDeltaSyncBestEffort(() => getActiveDatabase(), {
      createdAt: uploaded.createdAt,
      sha256: uploaded.sha256,
    });
    return uploaded;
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
  const onOnline = () => {
    resetRetryBackoff();
    void flushAutoSync({ allowRetryFromError: true });
  };
  const onVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') void flushAutoSync();
  };
  const onPageHide = () => { void flushAutoSync({ keepalive: true }); };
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
  cancelScheduledAutoSync();
  if (pendingCheckTimer) clearInterval(pendingCheckTimer);
  pendingCheckTimer = undefined;
  disposePersistence?.(); disposePersistence = undefined;
};

export const uploadCompletedWorkoutSnapshot = async (): Promise<boolean> => flushAutoSync();
export { subscribeToSyncStatus };
