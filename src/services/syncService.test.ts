import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { useAuthStore } from '@/src/stores/useAuthStore';
import {
  downloadLatestSnapshot,
  getLocalSyncStatus,
  getSyncStatus,
  SyncConflictError,
  updateCloudBackupStatus,
  uploadSnapshot,
} from './syncService';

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

  it('returns latestSnapshot: null when /status reports no snapshot yet', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, data: { syncId: 'sync-1', createdAt: '2024-01-01T00:00:00.000Z', latestSnapshot: null } }, 200),
    );

    await expect(getSyncStatus()).resolves.toMatchObject({ latestSnapshot: null });
  });

  it.each([401, 403, 500, 502, 503, 504])('rejects HTTP %i from /status instead of treating it as an empty cloud backup', async (status) => {
    fetchMock.mockResolvedValue(jsonResponse({ error: `HTTP ${status}` }, status));

    await expect(getSyncStatus()).rejects.toThrow(`HTTP ${status}`);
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

  it('verifies downloaded snapshot SHA-256 and rejects mismatched bytes', async () => {
    const payloadBytes = new Uint8Array([10, 20, 30, 40]);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', payloadBytes);
    const validSha256 = Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');

    fetchMock.mockResolvedValue(
      new Response(payloadBytes, {
        status: 200,
        headers: {
          'X-PowerLog-Schema-Version': '11',
          'X-PowerLog-Snapshot-Sha256': validSha256,
          'X-PowerLog-Snapshot-Id': 'snap-valid',
          'X-PowerLog-Created-At': '2026-07-24T00:00:00.000Z',
        },
      }),
    );

    const downloaded = await downloadLatestSnapshot();
    expect(Array.from(downloaded.bytes)).toEqual([10, 20, 30, 40]);
    expect(downloaded.meta.sha256).toBe(validSha256);

    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([99, 98, 97, 96]), {
        status: 200,
        headers: {
          'X-PowerLog-Schema-Version': '11',
          'X-PowerLog-Snapshot-Sha256': validSha256,
          'X-PowerLog-Snapshot-Id': 'snap-corrupt',
          'X-PowerLog-Created-At': '2026-07-24T00:00:00.000Z',
        },
      }),
    );

    await expect(downloadLatestSnapshot()).rejects.toThrow(/integrity mismatch/i);
  });

  it('enables keepalive without abort signal only for small uploads when requested', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: snapshotMeta }, 200));

    await uploadSnapshot(
      new Uint8Array(1024),
      { sha256: snapshotMeta.sha256, schemaVersion: 1 },
      'auto',
      { keepalive: true },
    );

    const [, smallInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(smallInit.keepalive).toBe(true);
    expect(smallInit.signal).toBeUndefined();

    fetchMock.mockResolvedValue(jsonResponse({ success: true, data: snapshotMeta }, 200));

    await uploadSnapshot(
      new Uint8Array(60_000),
      { sha256: snapshotMeta.sha256, schemaVersion: 1 },
      'auto',
      { keepalive: true },
    );

    const [, largeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(largeInit.keepalive).toBeUndefined();
    expect(largeInit.signal).toBeDefined();
  });
});
