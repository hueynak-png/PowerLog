import { createHash } from 'node:crypto';

import {
  createChatGPTPlanSyncService as createCoreChatGPTPlanSyncService,
  stableStringify,
  type ChatGPTPlanSyncService,
} from '../../backend/src/chatgptPlanSync/service';
import type { ChatGPTPlanSyncRequest } from './types';
import { chatGPTPlanStorageFromEnvironment, type ChatGPTPlanStorage } from './storage';

export {
  AckConflictError,
  DurableStorageUnavailableError,
  IdempotencyConflictError,
  InvalidPlanError,
  SyncPlanNotFoundError,
  type ChatGPTPlanSyncService,
} from '../../backend/src/chatgptPlanSync/service';

export const hashChatGPTPlanPayload = (payload: ChatGPTPlanSyncRequest): string =>
  createHash('sha256').update(stableStringify(payload)).digest('hex');

export interface ChatGPTPlanSyncServiceOptions {
  storage?: ChatGPTPlanStorage;
  createSyncId?: () => string;
  now?: () => string;
}

export const createChatGPTPlanSyncService = (
  options: ChatGPTPlanSyncServiceOptions = {},
): ChatGPTPlanSyncService =>
  createCoreChatGPTPlanSyncService({
    storage: options.storage ?? chatGPTPlanStorageFromEnvironment(),
    createSyncId: options.createSyncId,
    now: options.now,
    hashPayload: async (payload) => hashChatGPTPlanPayload(payload),
  });
