import type { PendingChatGPTPlanRecord } from './types';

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
