import type { ChatGPTPlanSyncRequest } from '../../../src/services/chatgptPlanSyncTypes';

export interface StructuredPlanPayload {
  kind: 'structured_plan';
  request: ChatGPTPlanSyncRequest;
}

export interface RawPlanTextPayload {
  kind: 'raw_plan_text';
  schemaVersion: 1;
  source: 'chatgpt_project';
  sourcePlanId: string;
  planName: string;
  durationWeeks: number;
  planText: string;
}

export type ChatGPTInboxPayload = StructuredPlanPayload | RawPlanTextPayload;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Existing D1 rows stored the structured request directly. Keep them readable
 * without rewriting payload_json, while all new records use an explicit kind.
 */
export const normalizeChatGPTInboxPayload = (payload: unknown): ChatGPTInboxPayload => {
  if (isRecord(payload) && payload.kind === 'structured_plan' && isRecord(payload.request)) {
    return payload as unknown as StructuredPlanPayload;
  }
  if (isRecord(payload) && payload.kind === 'raw_plan_text') {
    return payload as unknown as RawPlanTextPayload;
  }
  return { kind: 'structured_plan', request: payload as ChatGPTPlanSyncRequest };
};

export const expectedWeekCount = (payload: ChatGPTInboxPayload): number =>
  payload.kind === 'raw_plan_text' ? payload.durationWeeks : payload.request.plan.weeks.length;

export interface PendingChatGPTPlanRecord {
  syncId: string;
  sourcePlanId: string;
  idempotencyKey: string;
  payloadHash: string;
  payload: ChatGPTInboxPayload;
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
