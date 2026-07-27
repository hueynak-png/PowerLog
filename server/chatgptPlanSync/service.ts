import { createHash } from 'node:crypto';

import {
  chatGPTPlanStorageFromEnvironment,
  DurableStorageAckConflictError,
  DurableStorageRecordNotFoundError,
  DurableStorageUnavailableError,
  type ChatGPTPlanStorage,
} from './storage';
import type { ChatGPTPlanAckRequest, ChatGPTPlanSyncRequest, PendingChatGPTPlanRecord } from './types';
import { InvalidPlanError, validateChatGPTPlanSyncRequest } from './validate';

export { DurableStorageUnavailableError, InvalidPlanError };

export class IdempotencyConflictError extends Error {
  constructor() { super('Idempotency-Key has already been used with a different payload'); }
}

export class SyncPlanNotFoundError extends Error {
  constructor() { super('Plan sync record was not found'); }
}

export class AckConflictError extends Error {
  constructor() { super('Plan sync record was already acknowledged with different import details'); }
}

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
};

export const hashChatGPTPlanPayload = (payload: ChatGPTPlanSyncRequest): string =>
  createHash('sha256').update(stableStringify(payload)).digest('hex');

export interface ChatGPTPlanSyncService {
  receive(input: unknown, idempotencyKey: string): Promise<{ record: PendingChatGPTPlanRecord; idempotent: boolean }>;
  listPending(): Promise<PendingChatGPTPlanRecord[]>;
  acknowledge(syncId: string, input: unknown): Promise<{ record: PendingChatGPTPlanRecord; idempotent: boolean }>;
}

export interface ChatGPTPlanSyncServiceOptions {
  storage?: ChatGPTPlanStorage;
  createSyncId?: () => string;
  now?: () => string;
}

const validateAck = (input: unknown): ChatGPTPlanAckRequest => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new InvalidPlanError('request', 'request must be an object');
  }
  const value = input as Record<string, unknown>;
  if (value.status !== 'imported') throw new InvalidPlanError('status', 'status must equal imported');
  if (typeof value.localPlanId !== 'string' || value.localPlanId.trim().length === 0) {
    throw new InvalidPlanError('localPlanId', 'localPlanId must be a non-empty string');
  }
  if (typeof value.savedWeekCount !== 'number' || !Number.isInteger(value.savedWeekCount) || value.savedWeekCount < 1) {
    throw new InvalidPlanError('savedWeekCount', 'savedWeekCount must be a positive integer');
  }
  return value as unknown as ChatGPTPlanAckRequest;
};

export const createChatGPTPlanSyncService = (
  options: ChatGPTPlanSyncServiceOptions = {},
): ChatGPTPlanSyncService => {
  const storage = options.storage ?? chatGPTPlanStorageFromEnvironment();
  const createSyncId = options.createSyncId ?? (() => `sync_${crypto.randomUUID()}`);
  const now = options.now ?? (() => new Date().toISOString());

  const ensureSamePayload = (record: PendingChatGPTPlanRecord, payloadHash: string) => {
    if (record.payloadHash !== payloadHash) throw new IdempotencyConflictError();
  };

  return {
    async receive(input, idempotencyKey) {
      const payload = validateChatGPTPlanSyncRequest(input);
      const payloadHash = hashChatGPTPlanPayload(payload);
      const existing = await storage.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        ensureSamePayload(existing, payloadHash);
        return { record: existing, idempotent: true };
      }

      const record: PendingChatGPTPlanRecord = {
        syncId: createSyncId(),
        sourcePlanId: payload.sourcePlanId,
        idempotencyKey,
        payloadHash,
        payload,
        status: 'pending',
        createdAt: now(),
      };
      const saved = await storage.createIfAbsent(record);
      if (!saved.created) {
        ensureSamePayload(saved.record, payloadHash);
        return { record: saved.record, idempotent: true };
      }
      return { record: saved.record, idempotent: false };
    },

    async listPending() {
      return storage.findPending();
    },

    async acknowledge(syncId, input) {
      const ack = validateAck(input);
      const record = await storage.findBySyncId(syncId);
      if (!record) throw new SyncPlanNotFoundError();
      const expectedWeekCount = record.payload.plan.weeks.length;
      if (ack.savedWeekCount !== expectedWeekCount) {
        throw new InvalidPlanError('savedWeekCount', 'savedWeekCount must equal the stored plan week count');
      }
      if (record.status === 'imported') {
        if (record.localPlanId === ack.localPlanId && record.savedWeekCount === ack.savedWeekCount) {
          return { record, idempotent: true };
        }
        throw new AckConflictError();
      }
      if (record.status !== 'pending') throw new AckConflictError();

      const imported: PendingChatGPTPlanRecord = {
        ...record,
        status: 'imported',
        importedAt: now(),
        localPlanId: ack.localPlanId,
        savedWeekCount: ack.savedWeekCount,
      };
      try {
        await storage.update(imported);
      } catch (error) {
        if (error instanceof DurableStorageRecordNotFoundError) throw new SyncPlanNotFoundError();
        if (error instanceof DurableStorageAckConflictError) throw new AckConflictError();
        throw error;
      }
      return { record: imported, idempotent: false };
    },
  };
};
