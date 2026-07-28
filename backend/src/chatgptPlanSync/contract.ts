import type { ChatGPTPlanSyncRequest } from '../../../src/services/chatgptPlanSyncTypes';

export interface PendingChatGPTPlanRecord {
  syncId: string;
  sourcePlanId: string;
  idempotencyKey: string;
  payloadHash: string;
  payload: ChatGPTPlanSyncRequest;
  status: 'pending' | 'imported' | 'rejected';
  createdAt: string;
  importedAt?: string;
  localPlanId?: string;
  savedWeekCount?: number;
}

export interface ChatGPTPlanAckRequest {
  status: 'imported';
  localPlanId: string;
  savedWeekCount: number;
}

export interface ChatGPTPlanStorage {
  findByIdempotencyKey(idempotencyKey: string): Promise<PendingChatGPTPlanRecord | null>;
  /** Implementations must atomically enforce idempotencyKey uniqueness. */
  createIfAbsent(record: PendingChatGPTPlanRecord): Promise<{ record: PendingChatGPTPlanRecord; created: boolean }>;
  findPending(): Promise<PendingChatGPTPlanRecord[]>;
  findBySyncId(syncId: string): Promise<PendingChatGPTPlanRecord | null>;
  update(record: PendingChatGPTPlanRecord): Promise<void>;
}

export class DurableStorageUnavailableError extends Error {
  constructor() { super('ChatGPT plan inbox durable storage is not configured'); }
}

export class DurableStorageAckConflictError extends Error {
  constructor() { super('ChatGPT plan inbox record was already acknowledged with different import details'); }
}

export class DurableStorageRecordNotFoundError extends Error {
  constructor() { super('ChatGPT plan inbox record was not found'); }
}
