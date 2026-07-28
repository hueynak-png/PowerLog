import type { ChatGPTTrainingPlan, ChatGPTTrainingWeek } from '../../../src/services/chatgptPlanSyncTypes';

export type StagedPlanHeader = Pick<ChatGPTTrainingPlan, 'name' | 'description' | 'durationWeeks'>;

export interface ChatGPTPlanUploadBeginRequest {
  schemaVersion: 1;
  source: 'chatgpt_project';
  sourcePlanId: string;
  idempotencyKey: string;
  plan: StagedPlanHeader;
}

export interface ChatGPTPlanUploadManifest {
  uploadId: string;
  sourcePlanId: string;
  idempotencyKey: string;
  plan: StagedPlanHeader;
  expectedWeeks: number;
  status: 'uploading' | 'finalized';
  createdAt: string;
  finalizedAt?: string;
  finalSyncId?: string;
  weekPayloadHashes: Record<string, string>;
}

export interface ChatGPTPlanStagingStorage {
  getManifest(uploadId: string): Promise<ChatGPTPlanUploadManifest | null>;
  putManifest(manifest: ChatGPTPlanUploadManifest): Promise<void>;
  getWeek(uploadId: string, weekNumber: number): Promise<ChatGPTTrainingWeek | null>;
  putWeek(uploadId: string, week: ChatGPTTrainingWeek): Promise<void>;
}

export class PlanUploadNotFoundError extends Error {
  constructor() { super('Plan upload was not found'); }
}

export class PlanUploadConflictError extends Error {
  constructor(message = 'This upload already contains different content for the requested revision') { super(message); }
}

export class PlanUploadFinalizedError extends Error {
  constructor() { super('Plan upload was already finalized'); }
}

export class IncompletePlanUploadError extends Error {
  constructor(readonly missingWeeks: number[]) { super('Plan upload is missing required weeks'); }
}

export class PlanStagingStorageError extends Error {
  constructor() { super('ChatGPT plan staging storage is unavailable'); }
}
