import { Platform } from 'react-native';

import {
  getScopedLocalStorageItem,
  scopedStorageKey,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

const LEGACY_CONFIG_KEY = 'powerlog-sync-config';
const STATUS_KEY = 'ironbase-web-backup-status-v1';
const WEB_CLIENT_ID_KEY = 'ironbase-web-client-id-v1';
const API_BASE = '/api/sync';
const STATUS_TIMEOUT_MS = 12_000;
const TRANSFER_TIMEOUT_MS = 25_000;
const KEEPALIVE_MAX_BYTES = 60_000;

export interface SyncConfig { baseUrl: string; recoveryKey: string; clientId: string }
export interface RemoteSnapshotMeta {
  id: string; createdAt: string; sizeBytes: number; sha256: string; schemaVersion: number;
  appVersion?: string; platform?: string; clientId?: string;
}
export interface UploadSnapshotOptions {
  expectedSha256?: string | null;
  force?: boolean;
  keepalive?: boolean;
}
export class SyncConflictError extends Error {
  readonly latestSnapshot: RemoteSnapshotMeta | null;

  constructor(message: string, latestSnapshot: RemoteSnapshotMeta | null = null) {
    super(message);
    this.name = 'SyncConflictError';
    this.latestSnapshot = latestSnapshot;
  }
}
export const isSyncConflictError = (error: unknown): error is SyncConflictError =>
  error instanceof SyncConflictError || (error instanceof Error && error.name === 'SyncConflictError');
interface SyncStatusResponse { syncId: string; createdAt: string; latestSnapshot: RemoteSnapshotMeta | null }
export type CloudBackupState = 'checking' | 'synced' | 'pending' | 'uploading' | 'offline' | 'remote-update' | 'conflict' | 'needs-choice' | 'initial-backup-required' | 'unavailable' | 'error' | 'idle';
export interface SyncStatusMeta {
  lastManualUploadAt?: string; lastAutoUploadAt?: string; lastRestoreAt?: string; lastCheckAt?: string;
  latestSnapshot?: RemoteSnapshotMeta | null; lastSyncedSha256?: string; lastSyncedAt?: string;
  pending?: boolean; conflict?: boolean; lastError?: string; state?: CloudBackupState;
}

const listeners = new Set<() => void>();
const notifyListeners = () => listeners.forEach((listener) => listener());

let loadedStatusKey: string | null = null;
let syncStatus: SyncStatusMeta = {};

const ensureStatusLoaded = () => {
  const activeKey = scopedStorageKey(STATUS_KEY);
  if (loadedStatusKey === activeKey) return;

  const raw = getScopedLocalStorageItem(STATUS_KEY);
  try {
    syncStatus = raw ? JSON.parse(raw) as SyncStatusMeta : {};
  } catch {
    syncStatus = {};
  }
  loadedStatusKey = activeKey;
};

const saveStatus = () => {
  try {
    setScopedLocalStorageItem(STATUS_KEY, JSON.stringify(syncStatus));
  } catch {
    /* status is best effort */
  }
  notifyListeners();
};
const setStatus = (updates: Partial<SyncStatusMeta>) => {
  ensureStatusLoaded();
  syncStatus = { ...syncStatus, ...updates };
  saveStatus();
};

// Old Web-only configuration may contain a Recovery Key. Remove it without reading or reusing it.
if (typeof window !== 'undefined') {
  try { window.localStorage.removeItem(LEGACY_CONFIG_KEY); } catch { /* ignore */ }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event: StorageEvent) => {
    const activeKey = scopedStorageKey(STATUS_KEY);
    if (event.key !== activeKey) return;

    try {
      syncStatus = event.newValue ? JSON.parse(event.newValue) as SyncStatusMeta : {};
    } catch {
      syncStatus = {};
    }
    loadedStatusKey = activeKey;
    notifyListeners();
  });
}

let cachedWebClientId: string | null = null;

const generateWebClientId = (): string => {
  const cryptoApi = typeof globalThis !== 'undefined'
    ? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID();
    } catch {
      /* fall through to random hex */
    }
  }

  let fallback = '';
  for (let i = 0; i < 32; i += 1) {
    fallback += Math.floor(Math.random() * 16).toString(16);
  }
  return fallback;
};

export const getWebClientId = (): string => {
  if (cachedWebClientId) return cachedWebClientId;

  let existing: string | null = null;
  try {
    if (typeof window !== 'undefined') existing = window.localStorage?.getItem(WEB_CLIENT_ID_KEY) ?? null;
  } catch {
    /* storage may be disabled */
  }

  if (existing && existing.trim()) {
    cachedWebClientId = existing;
    return cachedWebClientId;
  }

  const generated = generateWebClientId();
  cachedWebClientId = generated;

  try {
    if (typeof window !== 'undefined') window.localStorage?.setItem(WEB_CLIENT_ID_KEY, generated);
  } catch {
    /* best effort */
  }

  return generated;
};

export const subscribeToSyncStatus = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const configureSync = (_baseUrl: string, _recoveryKey: string) => undefined;
export const getSyncConfig = (): SyncConfig => ({ baseUrl: '', recoveryKey: '', clientId: '' });
export const isSyncConfigured = (): boolean => {
  ensureStatusLoaded();
  return syncStatus.state !== 'unavailable';
};
export const getLocalSyncStatus = (): SyncStatusMeta => {
  ensureStatusLoaded();
  return syncStatus;
};
export const createRecoveryKey = async (): Promise<never> => { throw new Error('Cloud backup is configured by the server.'); };

const readJsonResponse = async <T>(response: Response): Promise<T> => {
  const payload = await response.json() as { success?: boolean; data?: T; error?: string; message?: string };
  if (response.status === 503) setStatus({ state: 'unavailable', lastError: payload.message ?? payload.error ?? 'Cloud backup service is unavailable' });
  if (!response.ok || payload.success === false) throw new Error(payload.message ?? payload.error ?? `HTTP ${response.status}`);
  setStatus({ state: syncStatus.state === 'unavailable' ? 'idle' : syncStatus.state, lastError: undefined });
  return payload.data as T;
};

const withAbortTimeout = async <T>(
  timeoutMs: number,
  skipAbort: boolean,
  run: (signal?: AbortSignal) => Promise<T>,
): Promise<T> => {
  if (skipAbort || typeof AbortController === 'undefined') {
    return run(undefined);
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timeoutId);
  }
};

const computeSha256Hex = async (bytes: Uint8Array): Promise<string | null> => {
  const subtle =
    typeof globalThis !== 'undefined'
      ? (globalThis as { crypto?: { subtle?: { digest?: SubtleCrypto['digest'] } } }).crypto?.subtle
      : undefined;
  if (!subtle || typeof subtle.digest !== 'function') {
    return null;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
};

const syncRequest = async <T>(path: string, init: RequestInit = {}, timeoutMs = STATUS_TIMEOUT_MS): Promise<T> =>
  withAbortTimeout(timeoutMs, init.keepalive === true, async (signal) => {
    const response = await fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    return readJsonResponse<T>(response);
  });

export const getSyncStatus = async (): Promise<SyncStatusResponse> => syncRequest<SyncStatusResponse>('/status', {}, STATUS_TIMEOUT_MS).then((status) => {
  setStatus({ lastCheckAt: new Date().toISOString(), latestSnapshot: status.latestSnapshot });
  return status;
});
export const getLatestSnapshotMeta = async (): Promise<RemoteSnapshotMeta | null> =>
  withAbortTimeout(STATUS_TIMEOUT_MS, false, async (signal) => {
    const response = await fetch(`${API_BASE}/snapshot/latest/meta`, {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    // Older Workers may use 404 to mean that this sync identity has no snapshot yet.
    // Keep that compatibility at this narrow boundary; authentication and service errors
    // must still reject so callers never mistake them for an empty cloud backup.
    if (response.status === 404) {
      setStatus({ lastCheckAt: new Date().toISOString(), latestSnapshot: null });
      return null;
    }
    const meta = await readJsonResponse<RemoteSnapshotMeta | null>(response);
    setStatus({ lastCheckAt: new Date().toISOString(), latestSnapshot: meta });
    return meta;
  });
export const uploadSnapshot = async (
  bytes: Uint8Array,
  meta: { sha256: string; schemaVersion: number; appVersion?: string; platform?: string },
  mode: 'manual' | 'auto' = 'manual',
  options?: UploadSnapshotOptions
): Promise<RemoteSnapshotMeta> => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/octet-stream',
    'X-PowerLog-App-Version': meta.appVersion ?? '1.0.0',
    'X-PowerLog-Platform': meta.platform ?? Platform.OS,
    'X-PowerLog-Schema-Version': String(meta.schemaVersion),
    'X-PowerLog-Snapshot-Sha256': meta.sha256,
    'X-PowerLog-Client-Id': getWebClientId(),
  };
  const expectedSha256 = options?.expectedSha256?.trim();
  if (!options?.force && expectedSha256) {
    headers['X-PowerLog-Expected-Sha256'] = expectedSha256;
  }

  const useKeepalive = options?.keepalive === true && bytes.byteLength < KEEPALIVE_MAX_BYTES;

  const uploaded = await withAbortTimeout(TRANSFER_TIMEOUT_MS, useKeepalive, async (signal) => {
    const response = await fetch(`${API_BASE}/snapshot/latest`, {
      method: 'POST',
      credentials: 'same-origin',
      body: bytes,
      headers,
      ...(useKeepalive ? { keepalive: true } : {}),
      ...(signal ? { signal } : {}),
    });

    if (response.status === 409) {
      const payload = await response.json().catch(() => null) as {
        error?: string;
        message?: string;
        latestSnapshot?: RemoteSnapshotMeta | null;
      } | null;
      throw new SyncConflictError(
        payload?.error ?? payload?.message ?? 'Remote snapshot has changed',
        payload?.latestSnapshot ?? null
      );
    }

    return readJsonResponse<RemoteSnapshotMeta>(response);
  });

  const now = new Date().toISOString();
  setStatus({ latestSnapshot: uploaded, lastSyncedSha256: uploaded.sha256.toLowerCase(), lastSyncedAt: now, pending: false, conflict: false, state: 'synced', ...(mode === 'auto' ? { lastAutoUploadAt: now } : { lastManualUploadAt: now }) });
  return uploaded;
};
const parseDownloadedSnapshot = async (response: Response): Promise<{ bytes: Uint8Array; meta: RemoteSnapshotMeta }> => {
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string; message?: string };
    if (response.status === 503) setStatus({ state: 'unavailable', lastError: payload.message ?? payload.error });
    throw new Error(payload.message ?? payload.error ?? `HTTP ${response.status}`);
  }
  const schemaVersion = Number(response.headers.get('X-PowerLog-Schema-Version'));
  const sha256 = response.headers.get('X-PowerLog-Snapshot-Sha256') ?? '';
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion <= 0 || !/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('Invalid cloud snapshot metadata');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (/^[a-f0-9]{64}$/i.test(sha256)) {
    const computedSha256 = await computeSha256Hex(bytes);
    if (computedSha256 && computedSha256.toLowerCase() !== sha256.toLowerCase()) {
      throw new Error('Downloaded cloud snapshot integrity mismatch');
    }
  }
  return { bytes, meta: { id: response.headers.get('X-PowerLog-Snapshot-Id') ?? '', createdAt: response.headers.get('X-PowerLog-Created-At') ?? '', sizeBytes: bytes.byteLength, sha256, schemaVersion } };
};
export const downloadLatestSnapshot = async (): Promise<{ bytes: Uint8Array; meta: RemoteSnapshotMeta }> =>
  withAbortTimeout(TRANSFER_TIMEOUT_MS, false, async (signal) => {
    const response = await fetch(`${API_BASE}/snapshot/latest/download`, {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    return parseDownloadedSnapshot(response);
  });
export const listCloudSnapshots = async (): Promise<RemoteSnapshotMeta[]> =>
  withAbortTimeout(STATUS_TIMEOUT_MS, false, async (signal) => {
    const response = await fetch(`${API_BASE}/snapshots`, {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    if (response.status === 404) return [];
    const data = await readJsonResponse<RemoteSnapshotMeta[]>(response);
    return Array.isArray(data) ? data : [];
  });
export const downloadSnapshotById = async (snapshotId: string): Promise<{ bytes: Uint8Array; meta: RemoteSnapshotMeta }> =>
  withAbortTimeout(TRANSFER_TIMEOUT_MS, false, async (signal) => {
    const response = await fetch(`${API_BASE}/snapshots/${encodeURIComponent(snapshotId)}/download`, {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    return parseDownloadedSnapshot(response);
  });
export const markSnapshotRestored = (meta: RemoteSnapshotMeta) => {
  setStatus({ lastRestoreAt: new Date().toISOString(), latestSnapshot: meta, lastSyncedSha256: meta.sha256.toLowerCase(), lastSyncedAt: new Date().toISOString(), pending: false, conflict: false, state: 'synced' });
};
export const updateCloudBackupStatus = (updates: Partial<SyncStatusMeta>) => setStatus(updates);
