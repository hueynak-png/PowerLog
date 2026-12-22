import type { ChatGPTPlanAck, PendingChatGPTPlan } from './chatgptPlanSyncTypes';

export type ChatGPTPlanSyncErrorCode = 'SYNC_CODE_MISSING' | 'UNAUTHORIZED' | 'DURABLE_STORAGE_UNAVAILABLE' | 'NETWORK_ERROR' | 'INVALID_RESPONSE' | 'ACK_FAILED';

export class ChatGPTPlanSyncError extends Error {
  constructor(readonly code: ChatGPTPlanSyncErrorCode, message: string) { super(message); }
}

const messageForStatus = (status: number): ChatGPTPlanSyncError => {
  if (status === 401 || status === 403) {
    return new ChatGPTPlanSyncError('UNAUTHORIZED', '登录状态已过期或无访问权限，请重新通过 Cloudflare Access 登录。');
  }
  if (status === 503) return new ChatGPTPlanSyncError('DURABLE_STORAGE_UNAVAILABLE', 'ChatGPT 计划同步服务暂时不可用。');
  return new ChatGPTPlanSyncError('INVALID_RESPONSE', 'ChatGPT 计划同步响应无效。');
};

const buildHeaders = (syncCode?: string, initial?: HeadersInit): Headers => {
  const headers = new Headers(initial);
  const trimmed = syncCode?.trim();
  if (trimmed) headers.set('X-IronBase-Sync-Code', trimmed);
  return headers;
};

const request = async <T>(path: string, syncCode?: string, init: RequestInit = {}): Promise<T> => {
  let response: Response;
  try {
    const headers = buildHeaders(syncCode, init.headers);
    response = await fetch(path, { ...init, credentials: 'include', headers });
  } catch { throw new ChatGPTPlanSyncError('NETWORK_ERROR', '网络连接失败，现有计划和训练数据未受影响。'); }
  if (!response.ok) throw messageForStatus(response.status);
  try {
    const payload = await response.json() as { success?: boolean; items?: T; error?: { code?: string } };
    if (payload.success !== true || payload.items === undefined) throw new Error('Invalid response');
    return payload.items;
  } catch (error) {
    if (error instanceof ChatGPTPlanSyncError) throw error;
    throw new ChatGPTPlanSyncError('INVALID_RESPONSE', 'ChatGPT 计划同步响应无效。');
  }
};

export const listPendingChatGPTPlans = (syncCode?: string): Promise<PendingChatGPTPlan[]> =>
  request<PendingChatGPTPlan[]>('/api/sync/chatgpt/plans/pending', syncCode);

export const ackImportedChatGPTPlan = async (syncId: string, ack: ChatGPTPlanAck, syncCode?: string): Promise<void> => {
  let response: Response;
  try {
    const headers = buildHeaders(syncCode, { 'Content-Type': 'application/json' });
    response = await fetch(`/api/sync/chatgpt/plans/${encodeURIComponent(syncId)}/ack`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify(ack),
    });
  } catch { throw new ChatGPTPlanSyncError('NETWORK_ERROR', '网络连接失败，现有计划和训练数据未受影响。'); }
  if (!response.ok) {
    throw new ChatGPTPlanSyncError(
      'ACK_FAILED',
      response.status === 401 || response.status === 403
        ? '登录状态已过期或无访问权限，请重新通过 Cloudflare Access 登录。'
        : '计划已保存在本地，但同步确认失败，可以重试确认。',
    );
  }
  try {
    const payload = await response.json() as { success?: boolean };
    if (payload.success !== true) throw new Error('Invalid response');
  } catch { throw new ChatGPTPlanSyncError('ACK_FAILED', '计划已保存在本地，但同步确认失败，可以重试确认。'); }
};
