import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { ackImportedChatGPTPlan, ChatGPTPlanSyncError, listPendingChatGPTPlans } from './chatgptPlanSyncClient';

const syncCode = 'never-log-this-secret';

describe('ChatGPT plan sync client', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('fetches pending plans using Cloudflare Access session cookies without requiring a manual sync code', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ success: true, items: [] }), { status: 200 }));
    await expect(listPendingChatGPTPlans()).resolves.toEqual([]);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/sync/chatgpt/plans/pending');
    expect((options?.headers as Headers).get('X-IronBase-Sync-Code')).toBeNull();
    expect(options?.credentials).toBe('include');
  });

  it('forwards an optional sync code only as a protected request header and never leaks it in errors', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ success: true, items: [] }), { status: 200 }));
    await expect(listPendingChatGPTPlans(syncCode)).resolves.toEqual([]);
    const [url, options] = fetchMock.mock.calls[0];
    expect((options?.headers as Headers).get('X-IronBase-Sync-Code')).toBe(syncCode);
    expect(String(url)).not.toContain(syncCode);

    fetchMock.mockRejectedValueOnce(new Error('offline'));
    try {
      await listPendingChatGPTPlans(syncCode);
      throw new Error('expected a network error');
    } catch (error) {
      expect(error).toBeInstanceOf(ChatGPTPlanSyncError);
      expect((error as Error).message).not.toContain(syncCode);
    }
  });

  it('maps authorization, storage, network and invalid responses to safe errors', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }));
    await expect(listPendingChatGPTPlans()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    await expect(listPendingChatGPTPlans()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    await expect(listPendingChatGPTPlans()).rejects.toMatchObject({ code: 'DURABLE_STORAGE_UNAVAILABLE' });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(listPendingChatGPTPlans()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    fetchMock.mockResolvedValueOnce(new Response('not json', { status: 200 }));
    await expect(listPendingChatGPTPlans()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('acks without a manual sync code using credentials include', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    await ackImportedChatGPTPlan('sync-42', { status: 'imported', localPlanId: 'local-1', savedWeekCount: 5 });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/sync/chatgpt/plans/sync-42/ack');
    expect(options?.method).toBe('POST');
    expect(options?.credentials).toBe('include');
    expect((options?.headers as Headers).get('X-IronBase-Sync-Code')).toBeNull();
    expect(options?.body).toBe(JSON.stringify({ status: 'imported', localPlanId: 'local-1', savedWeekCount: 5 }));
  });
});
