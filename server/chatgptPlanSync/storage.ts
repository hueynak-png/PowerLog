import type { PendingChatGPTPlanRecord } from './types';

const WORKER_TIMEOUT_MS = 15_000;

export interface ChatGPTPlanStorage {
  findByIdempotencyKey(idempotencyKey: string): Promise<PendingChatGPTPlanRecord | null>;
  /** Must atomically enforce uniqueness of idempotencyKey in a durable implementation. */
  createIfAbsent(record: PendingChatGPTPlanRecord): Promise<{ record: PendingChatGPTPlanRecord; created: boolean }>;
  findPending(): Promise<PendingChatGPTPlanRecord[]>;
  findBySyncId(syncId: string): Promise<PendingChatGPTPlanRecord | null>;
  update(record: PendingChatGPTPlanRecord): Promise<void>;
}

export class DurableStorageUnavailableError extends Error {
  constructor() {
    super('ChatGPT plan inbox durable storage is not configured');
  }
}

export class DurableStorageAckConflictError extends Error {
  constructor() { super('ChatGPT plan inbox record was already acknowledged with different import details'); }
}

export class DurableStorageRecordNotFoundError extends Error {
  constructor() { super('ChatGPT plan inbox record was not found'); }
}

/**
 * Vercel Functions cannot safely use process memory or local files as storage.
 * This fail-closed adapter keeps the API surface deployable without pretending
 * that a request has been durably accepted before an approved storage adapter exists.
 */
export const unavailableChatGPTPlanStorage: ChatGPTPlanStorage = {
  async findByIdempotencyKey() { throw new DurableStorageUnavailableError(); },
  async createIfAbsent() { throw new DurableStorageUnavailableError(); },
  async findPending() { throw new DurableStorageUnavailableError(); },
  async findBySyncId() { throw new DurableStorageUnavailableError(); },
  async update() { throw new DurableStorageUnavailableError(); },
};

interface WorkerEnvelope<T> {
  success: true;
  data: T;
}

const workerRecord = (value: unknown): PendingChatGPTPlanRecord => {
  if (typeof value !== 'object' || value === null) throw new DurableStorageUnavailableError();
  const record = value as Partial<PendingChatGPTPlanRecord>;
  if (
    typeof record.syncId !== 'string'
    || typeof record.sourcePlanId !== 'string'
    || typeof record.idempotencyKey !== 'string'
    || typeof record.payloadHash !== 'string'
    || typeof record.createdAt !== 'string'
    || (record.status !== 'pending' && record.status !== 'imported' && record.status !== 'rejected')
    || typeof record.payload !== 'object'
    || record.payload === null
  ) throw new DurableStorageUnavailableError();
  return record as PendingChatGPTPlanRecord;
};

const inboxWorkerUrl = (baseUrl: string, path: string): string | undefined => {
  try {
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
    const url = new URL(`${normalizedBaseUrl}/sync/chatgpt/plans${path === '/' ? '' : path}`);
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && process.env.NODE_ENV !== 'production';
    return url.protocol === 'https:' || localHttp ? url.toString() : undefined;
  } catch { return undefined; }
};

export class CloudflareD1ChatGPTPlanStorage implements ChatGPTPlanStorage {
  constructor(
    private readonly workerUrl: string,
    private readonly recoveryKey: string,
  ) {}

  private async request<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
    const url = inboxWorkerUrl(this.workerUrl, path);
    if (!url || !this.recoveryKey) throw new DurableStorageUnavailableError();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), WORKER_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${this.recoveryKey}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
      if (response.status === 404) throw new DurableStorageRecordNotFoundError();
      if (response.status === 409) throw new DurableStorageAckConflictError();
      if (!response.ok) throw new DurableStorageUnavailableError();
      const envelope = await response.json() as WorkerEnvelope<T>;
      if (!envelope || envelope.success !== true || !('data' in envelope)) throw new DurableStorageUnavailableError();
      return envelope.data;
    } catch (error) {
      if (error instanceof DurableStorageRecordNotFoundError || error instanceof DurableStorageAckConflictError || error instanceof DurableStorageUnavailableError) throw error;
      throw new DurableStorageUnavailableError();
    } finally { clearTimeout(timeout); }
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<PendingChatGPTPlanRecord | null> {
    const record = await this.request<unknown>('/lookup', 'POST', { idempotencyKey });
    return record === null ? null : workerRecord(record);
  }

  async createIfAbsent(record: PendingChatGPTPlanRecord): Promise<{ record: PendingChatGPTPlanRecord; created: boolean }> {
    const data = await this.request<{ record: unknown; created: unknown }>('/', 'POST', record);
    if (typeof data.created !== 'boolean') throw new DurableStorageUnavailableError();
    return { record: workerRecord(data.record), created: data.created };
  }

  async findPending(): Promise<PendingChatGPTPlanRecord[]> {
    const records = await this.request<unknown>('/pending', 'GET');
    if (!Array.isArray(records)) throw new DurableStorageUnavailableError();
    return records.map(workerRecord);
  }

  async findBySyncId(syncId: string): Promise<PendingChatGPTPlanRecord | null> {
    try {
      const record = await this.request<unknown>(`/${encodeURIComponent(syncId)}`, 'GET');
      return record === null ? null : workerRecord(record);
    } catch (error) {
      if (error instanceof DurableStorageRecordNotFoundError) return null;
      throw error;
    }
  }

  async update(record: PendingChatGPTPlanRecord): Promise<void> {
    await this.request(`/${encodeURIComponent(record.syncId)}/ack`, 'POST', {
      importedAt: record.importedAt,
      localPlanId: record.localPlanId,
      savedWeekCount: record.savedWeekCount,
    });
  }
}

export const chatGPTPlanStorageFromEnvironment = (): ChatGPTPlanStorage => {
  const workerUrl = process.env.IRONBASE_SYNC_WORKER_URL;
  const recoveryKey = process.env.IRONBASE_SYNC_RECOVERY_KEY;
  return workerUrl && recoveryKey
    ? new CloudflareD1ChatGPTPlanStorage(workerUrl, recoveryKey)
    : unavailableChatGPTPlanStorage;
};
