import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { useAuthStore } from '@/src/stores/useAuthStore';
import {
  getLatestSnapshotMeta,
  getLocalSyncStatus,
  SyncConflictError,
  updateCloudBackupStatus,
  uploadSnapshot,
} from './syncService.web';

const jsonResponse = (body: unknown, status: number) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

const snapshotMeta = {
  id: 'snap-1',
  createdAt: '2024-01-01T00:00:00.000Z',
  sizeBytes: 3,
  sha256: 'a'.repeat(64),
  schemaVersion: 1,
};

describe('web snapshot metadata compatibility', () => {
  const originalFetch = global.fetch;
  let fetchMock: {
    mockResolvedValue: (value: Response) => void;
    mock: { calls: unknown[][] };
  };

  beforeEach(() => {
    const mock = jest.fn();
    global.fetch = mock as unknown as typeof global.fetch;
    fetchMock = mock as unknown as typeof fetchMock;
  });

  afterEach(() => {
    useAuthStore.getState().clearAuthSession();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('converts the explicit no-snapshot 404 from the metadata endpoint into null', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'No snapshot found' }, 404));

    await expect(getLatestSnapshotMeta()).resolves.toBeNull();
  });

  it.each([401, 403, 500, 502, 503, 504])('does not convert HTTP %i into an empty cloud backup', async (status) => {
    fetchMock.mockResolvedValue(jsonResponse({ error: `HTTP ${status}` }, status));

    await expect(getLatestSnapshotMeta()).rejects.toThrow(`HTTP ${status}`);
  });

  it('sends client id and expected snapshot hash headers for conditional uploads', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: snapshotMeta }, 200));

    await uploadSnapshot(
      new Uint8Array([1, 2, 3]),
      { sha256: snapshotMeta.sha256, schemaVersion: 1, appVersion: '1.0.0', platform: 'web' },
      'manual',
      { expectedSha256: 'b'.repeat(64) }
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-PowerLog-Client-Id']).toEqual(expect.any(String));
    expect(headers['X-PowerLog-Client-Id'].length).toBeGreaterThan(0);
    expect(headers['X-PowerLog-Expected-Sha256']).toBe('b'.repeat(64));
  });

  it('omits the expected snapshot hash header when uploading with force', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: snapshotMeta }, 200));

    await uploadSnapshot(
      new Uint8Array([1, 2, 3]),
      { sha256: snapshotMeta.sha256, schemaVersion: 1 },
      'manual',
      { expectedSha256: 'b'.repeat(64), force: true }
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-PowerLog-Client-Id']).toEqual(expect.any(String));
    expect(headers).not.toHaveProperty('X-PowerLog-Expected-Sha256');
  });

  it('throws SyncConflictError containing the latest snapshot on HTTP 409', async () => {
    const latestSnapshot = { ...snapshotMeta, id: 'snap-latest' };
    fetchMock.mockResolvedValue(jsonResponse({
      error: 'Remote snapshot has changed',
      latestSnapshot,
    }, 409));

    let caught: unknown;
    try {
      await uploadSnapshot(
        new Uint8Array([1, 2, 3]),
        { sha256: snapshotMeta.sha256, schemaVersion: 1 }
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SyncConflictError);
    expect((caught as SyncConflictError).latestSnapshot).toEqual(latestSnapshot);
  });

  it('keeps local sync status isolated per authenticated user', () => {
    const store = new Map<string, string>();
    const storageMock = {
      getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
    };
    const originalWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { ...(typeof originalWindow === 'object' && originalWindow ? originalWindow : {}), localStorage: storageMock },
    });

    try {
      storageMock.clear();

      useAuthStore.getState().setAuthSession({
        userId: 'user-a',
        email: 'a@example.com',
        role: 'owner',
      });
      updateCloudBackupStatus({
        state: 'synced',
        lastSyncedSha256: 'a'.repeat(64),
      });
      const userAStatus = { ...getLocalSyncStatus() };

      useAuthStore.getState().setAuthSession({
        userId: 'user-b',
        email: 'b@example.com',
        role: 'member',
      });
      expect(getLocalSyncStatus()).toEqual({});

      updateCloudBackupStatus({
        state: 'pending',
        pending: true,
        lastError: 'b error',
      });
      const userBStatus = { ...getLocalSyncStatus() };

      expect(userAStatus).toMatchObject({
        state: 'synced',
        lastSyncedSha256: 'a'.repeat(64),
      });
      expect(userAStatus).not.toHaveProperty('lastError');
      expect(userBStatus).toMatchObject({
        state: 'pending',
        pending: true,
        lastError: 'b error',
      });
      expect(userBStatus).not.toHaveProperty('lastSyncedSha256');
      expect(userBStatus).not.toEqual(userAStatus);

      useAuthStore.getState().setAuthSession({
        userId: 'user-a',
        email: 'a@example.com',
        role: 'owner',
      });
      expect(getLocalSyncStatus()).toEqual(userAStatus);
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });
});
