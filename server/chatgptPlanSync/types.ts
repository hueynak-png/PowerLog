export type {
  ChatGPTExercise,
  ChatGPTPlanSyncRequest,
  ChatGPTSetPrescription,
  ChatGPTSetRole,
  ChatGPTTrainingDay,
  ChatGPTTrainingPlan,
  ChatGPTTrainingWeek,
} from '../../src/services/chatgptPlanSyncTypes';

import type { ChatGPTPlanSyncRequest } from '../../src/services/chatgptPlanSyncTypes';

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
