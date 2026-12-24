import { Platform } from 'react-native';

const STORAGE_KEY = 'powerlog-sync-config';
const SYNC_STATUS_KEY = 'powerlog-sync-status';

export interface SyncConfig {
  baseUrl: string;
  recoveryKey: string;
  clientId: string;
}

export interface RemoteSnapshotMeta {
  id: string;
  createdAt: string;
  sizeBytes: number;
  sha256: string;
  schemaVersion: number;
  appVersion?: string;
  platform?: string;
  clientId?: string;
}

export interface UploadSnapshotOptions {
  expectedSha256?: string | null;
  force?: boolean;
}

export class SyncConflictError extends Error {
  readonly latestSnapshot: RemoteSnapshotMeta | null;

  constructor(message: string, latestSnapshot: RemoteSnapshotMeta | null) {
    super(message);
    this.name = 'SyncConflictError';
    this.latestSnapshot = latestSnapshot;
  }
}

export const isSyncConflictError = (error: unknown): error is SyncConflictError =>
  error instanceof SyncConflictError || (error instanceof Error && error.name === 'SyncConflictError');

interface SyncStatusResponse {
  syncId: string;
  createdAt: string;
  latestSnapshot: RemoteSnapshotMeta | null;
}

export interface SyncStatusMeta {
  lastManualUploadAt?: string;
  lastAutoUploadAt?: string;
  lastRestoreAt?: string;
  lastCheckAt?: string;
  latestSnapshot?: RemoteSnapshotMeta | null;
  lastSyncedSha256?: string;
  lastSyncedAt?: string;
  pending?: boolean;
  conflict?: boolean;
  lastError?: string;
  state?: CloudBackupState;
}

export type CloudBackupState = 'checking' | 'synced' | 'pending' | 'uploading' | 'offline' | 'remote-update' | 'conflict' | 'needs-choice' | 'initial-backup-required' | 'unavailable' | 'error' | 'idle';

const statusListeners = new Set<() => void>();

const normalizeSyncBaseUrl = (baseUrl: string): string =>
  baseUrl.trim().replace(/\/+$/, '').replace(/\/sync$/i, '');

const createClientId = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `client-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const loadConfig = (): SyncConfig => {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as SyncConfig;
        return {
          baseUrl: normalizeSyncBaseUrl(parsed.baseUrl ?? ''),
          recoveryKey: parsed.recoveryKey ?? '',
          clientId: parsed.clientId ?? createClientId(),
        };
      }
    } catch {
      return { baseUrl: '', recoveryKey: '', clientId: createClientId() };
    }
  }

  return { baseUrl: '', recoveryKey: '', clientId: createClientId() };
};

let config: SyncConfig = loadConfig();

const loadSyncStatus = (): SyncStatusMeta => {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      const stored = window.localStorage.getItem(SYNC_STATUS_KEY);
      return stored ? JSON.parse(stored) as SyncStatusMeta : {};
    } catch {
      return {};
    }
  }
  return {};
};

let syncStatus: SyncStatusMeta = loadSyncStatus();

const saveSyncStatus = () => {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(SYNC_STATUS_KEY, JSON.stringify(syncStatus));
    } catch {
      return false;
    }
  }
  statusListeners.forEach((listener) => listener());
  return false;
};

const saveConfig = () => {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch {
      return false;
    }
  }
  return false;
};

export const configureSync = (baseUrl: string, recoveryKey: string) => {
  config = {
    baseUrl: normalizeSyncBaseUrl(baseUrl),
    recoveryKey: recoveryKey.trim().toUpperCase(),
    clientId: config.clientId || createClientId(),
  };
  saveConfig();
};

export const getSyncConfig = (): SyncConfig => config;

export const isSyncConfigured = (): boolean =>
  config.baseUrl.length > 0 && config.recoveryKey.length > 0;

export const getLocalSyncStatus = (): SyncStatusMeta => syncStatus;

export const subscribeToSyncStatus = (listener: () => void): (() => void) => {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
};

export const updateCloudBackupStatus = (updates: Partial<SyncStatusMeta>): void => {
  syncStatus = { ...syncStatus, ...updates };
  saveSyncStatus();
};

export const markSnapshotRestored = (meta: RemoteSnapshotMeta) => {
  syncStatus = { ...syncStatus, lastRestoreAt: new Date().toISOString(), latestSnapshot: meta };
  saveSyncStatus();
};

const readJsonResponse = async <T>(response: Response): Promise<T> => {
  const payload = await response.json() as { success?: boolean; data?: T; error?: string; message?: string };
  if (!response.ok || payload.success === false) {
    throw new Error(payload.message ?? payload.error ?? `HTTP ${response.status}`);
  }
  return payload.data as T;
};

const syncRequest = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  if (!isSyncConfigured()) throw new Error('Cloud Sync is not configured.');

  const response = await fetch(`${config.baseUrl}/sync${path}`, {
    ...init,
    headers: {
      ...(init.headers ?? {}),
      Authorization: `Bearer ${config.recoveryKey}`,
    },
  });

  return readJsonResponse<T>(response);
};

export const createRecoveryKey = async (baseUrl: string): Promise<{ recoveryKey: string; syncId: string; createdAt: string }> => {
  const normalizedBaseUrl = normalizeSyncBaseUrl(baseUrl);
  if (!normalizedBaseUrl) throw new Error('Backend URL is required.');

  const response = await fetch(`${normalizedBaseUrl}/sync/create`, { method: 'POST' });
  const data = await readJsonResponse<{ recoveryKey: string; syncId: string; createdAt: string }>(response);
  configureSync(normalizedBaseUrl, data.recoveryKey);
  return data;
};

export const getSyncStatus = async (): Promise<SyncStatusResponse> =>
  syncRequest<SyncStatusResponse>('/status').then((status) => {
    syncStatus = { ...syncStatus, lastCheckAt: new Date().toISOString(), latestSnapshot: status.latestSnapshot };
    saveSyncStatus();
    return status;
  });

export const getLatestSnapshotMeta = async (): Promise<RemoteSnapshotMeta | null> =>
  syncRequest<RemoteSnapshotMeta | null>('/snapshot/latest/meta').then((meta) => {
    syncStatus = { ...syncStatus, lastCheckAt: new Date().toISOString(), latestSnapshot: meta };
    saveSyncStatus();
    return meta;
  });

export const uploadSnapshot = async (
  bytes: Uint8Array,
  meta: { sha256: string; schemaVersion: number; appVersion?: string; platform?: string },
  mode: 'manual' | 'auto' = 'manual',
  options?: UploadSnapshotOptions,
): Promise<RemoteSnapshotMeta> => {
  if (!isSyncConfigured()) throw new Error('Cloud Sync is not configured.');

  const expectedSha256 = !options?.force && options?.expectedSha256
    ? options.expectedSha256.trim()
    : '';

  const response = await fetch(`${config.baseUrl}/sync/snapshot/latest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.recoveryKey}`,
      'Content-Type': 'application/octet-stream',
      ...(expectedSha256 ? { 'X-PowerLog-Expected-Sha256': expectedSha256 } : {}),
      'X-PowerLog-App-Version': meta.appVersion ?? '1.0.0',
      'X-PowerLog-Client-Id': config.clientId,
      'X-PowerLog-Platform': meta.platform ?? Platform.OS,
      'X-PowerLog-Schema-Version': String(meta.schemaVersion),
      'X-PowerLog-Snapshot-Sha256': meta.sha256,
    },
    body: bytes,
  });

  if (response.status === 409) {
    const payload = await response.json().catch(() => ({})) as {
      error?: string;
      message?: string;
      latestSnapshot?: RemoteSnapshotMeta | null;
    };
    throw new SyncConflictError(
      payload?.error ?? payload?.message ?? 'Remote snapshot has changed',
      payload?.latestSnapshot ?? null,
    );
  }

  const uploaded = await readJsonResponse<RemoteSnapshotMeta>(response);
  syncStatus = {
    ...syncStatus,
    latestSnapshot: uploaded,
    ...(mode === 'auto' ? { lastAutoUploadAt: new Date().toISOString() } : { lastManualUploadAt: new Date().toISOString() }),
  };
  saveSyncStatus();
  return uploaded;
};

export const downloadLatestSnapshot = async (): Promise<{ bytes: Uint8Array; meta: RemoteSnapshotMeta }> => {
  if (!isSyncConfigured()) throw new Error('Cloud Sync is not configured.');

  const response = await fetch(`${config.baseUrl}/sync/snapshot/latest/download`, {
    headers: { Authorization: `Bearer ${config.recoveryKey}` },
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as { error?: string; message?: string };
    throw new Error(error.message ?? error.error ?? `HTTP ${response.status}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    bytes,
    meta: {
      id: response.headers.get('X-PowerLog-Snapshot-Id') ?? '',
      createdAt: response.headers.get('X-PowerLog-Created-At') ?? '',
      sizeBytes: bytes.byteLength,
      sha256: response.headers.get('X-PowerLog-Snapshot-Sha256') ?? '',
      schemaVersion: Number(response.headers.get('X-PowerLog-Schema-Version') ?? 1),
    },
  };
};

export const listCloudSnapshots = async (): Promise<RemoteSnapshotMeta[]> => {
  if (!isSyncConfigured()) return [];
  const data = await syncRequest<RemoteSnapshotMeta[]>('/snapshots');
  return Array.isArray(data) ? data : [];
};

export const downloadSnapshotById = async (
  snapshotId: string,
): Promise<{ bytes: Uint8Array; meta: RemoteSnapshotMeta }> => {
  if (!isSyncConfigured()) throw new Error('Cloud Sync is not configured.');

  const response = await fetch(
    `${config.baseUrl}/sync/snapshots/${encodeURIComponent(snapshotId)}/download`,
    {
      headers: { Authorization: `Bearer ${config.recoveryKey}` },
    },
  );

  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as { error?: string; message?: string };
    throw new Error(error.message ?? error.error ?? `HTTP ${response.status}`);
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    bytes,
    meta: {
      id: response.headers.get('X-PowerLog-Snapshot-Id') ?? '',
      createdAt: response.headers.get('X-PowerLog-Created-At') ?? '',
      sizeBytes: bytes.byteLength,
      sha256: response.headers.get('X-PowerLog-Snapshot-Sha256') ?? '',
      schemaVersion: Number(response.headers.get('X-PowerLog-Schema-Version') ?? 1),
    },
  };
};
