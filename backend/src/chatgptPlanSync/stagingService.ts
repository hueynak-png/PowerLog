import type { ChatGPTPlanSyncRequest, ChatGPTTrainingWeek } from '../../../src/services/chatgptPlanSyncTypes';
import {
  IncompletePlanUploadError,
  PlanStagingStorageError,
  PlanUploadConflictError,
  PlanUploadFinalizedError,
  PlanUploadNotFoundError,
  type ChatGPTPlanStagingStorage,
  type ChatGPTPlanUploadManifest,
} from './stagingContract';
import { hashStableJson } from './service';
import {
  validateChatGPTPlanUploadBeginRequest,
  validateChatGPTTrainingWeek,
} from './validate';

export interface ChatGPTPlanStagingServiceOptions {
  storage: ChatGPTPlanStagingStorage;
  now?: () => string;
}

const sameHeader = (left: ChatGPTPlanUploadManifest, right: ChatGPTPlanUploadManifest): boolean =>
  left.sourcePlanId === right.sourcePlanId
  && left.idempotencyKey === right.idempotencyKey
  && left.plan.name === right.plan.name
  && left.plan.description === right.plan.description
  && left.expectedWeeks === right.expectedWeeks;

const createUploadId = async (idempotencyKey: string): Promise<string> =>
  `upload_${(await hashStableJson({ idempotencyKey })).slice(0, 32)}`;

const receivedWeekNumbers = (manifest: ChatGPTPlanUploadManifest): number[] =>
  Object.keys(manifest.weekPayloadHashes).map(Number).sort((left, right) => left - right);

export const createChatGPTPlanStagingService = (options: ChatGPTPlanStagingServiceOptions) => {
  const { storage } = options;
  const now = options.now ?? (() => new Date().toISOString());

  return {
    async begin(input: unknown) {
      const request = validateChatGPTPlanUploadBeginRequest(input);
      const uploadId = await createUploadId(request.idempotencyKey);
      const proposed: ChatGPTPlanUploadManifest = {
        uploadId,
        sourcePlanId: request.sourcePlanId,
        idempotencyKey: request.idempotencyKey,
        plan: request.plan,
        expectedWeeks: request.plan.durationWeeks,
        status: 'uploading',
        createdAt: now(),
        weekPayloadHashes: {},
      };
      const existing = await storage.getManifest(uploadId);
      if (existing) {
        if (!sameHeader(existing, proposed)) throw new PlanUploadConflictError();
        return { manifest: existing, created: false };
      }
      await storage.putManifest(proposed);
      return { manifest: proposed, created: true };
    },

    async uploadWeek(uploadId: string, pathWeekNumber: number, input: unknown) {
      const manifest = await storage.getManifest(uploadId);
      if (!manifest) throw new PlanUploadNotFoundError();
      if (manifest.status === 'finalized') throw new PlanUploadFinalizedError();
      const week = validateChatGPTTrainingWeek(input);
      if (week.weekNumber !== pathWeekNumber) {
        throw new PlanUploadConflictError('path weekNumber must equal body weekNumber');
      }
      if (!Number.isInteger(pathWeekNumber) || pathWeekNumber < 1 || pathWeekNumber > manifest.expectedWeeks) {
        throw new PlanUploadConflictError('weekNumber is outside the expected upload range');
      }

      const payloadHash = await hashStableJson(week);
      const existingHash = manifest.weekPayloadHashes[String(pathWeekNumber)];
      if (existingHash) {
        if (existingHash !== payloadHash) throw new PlanUploadConflictError('This weekNumber was already uploaded with different content');
        return { manifest, week, idempotent: true };
      }

      const existingWeek = await storage.getWeek(uploadId, pathWeekNumber);
      if (existingWeek) {
        if (await hashStableJson(existingWeek) !== payloadHash) {
          throw new PlanUploadConflictError('This weekNumber was already uploaded with different content');
        }
      } else {
        await storage.putWeek(uploadId, week);
      }

      const updated: ChatGPTPlanUploadManifest = {
        ...manifest,
        weekPayloadHashes: { ...manifest.weekPayloadHashes, [String(pathWeekNumber)]: payloadHash },
      };
      await storage.putManifest(updated);
      return { manifest: updated, week, idempotent: false };
    },

    async finalize(uploadId: string): Promise<{ manifest: ChatGPTPlanUploadManifest; payload?: ChatGPTPlanSyncRequest; idempotent: boolean }> {
      const manifest = await storage.getManifest(uploadId);
      if (!manifest) throw new PlanUploadNotFoundError();
      if (manifest.status === 'finalized') return { manifest, idempotent: true };

      const weekNumbers = Array.from({ length: manifest.expectedWeeks }, (_, index) => index + 1);
      const weeks = await Promise.all(weekNumbers.map((weekNumber) => storage.getWeek(uploadId, weekNumber)));
      const missingWeeks = weekNumbers.filter((weekNumber, index) => weeks[index] === null);
      if (missingWeeks.length > 0) throw new IncompletePlanUploadError(missingWeeks);

      const verifiedWeeks = await Promise.all(weeks.map(async (week, index) => {
        const expectedHash = manifest.weekPayloadHashes[String(index + 1)];
        if (!week || !expectedHash || await hashStableJson(week) !== expectedHash) throw new PlanStagingStorageError();
        return week;
      }));
      const payload: ChatGPTPlanSyncRequest = {
        schemaVersion: 1,
        source: 'chatgpt_project',
        sourcePlanId: manifest.sourcePlanId,
        plan: { ...manifest.plan, weeks: verifiedWeeks as ChatGPTTrainingWeek[] },
      };
      return { manifest, payload, idempotent: false };
    },

    async markFinalized(manifest: ChatGPTPlanUploadManifest, syncId: string) {
      const finalized: ChatGPTPlanUploadManifest = {
        ...manifest,
        status: 'finalized',
        finalizedAt: now(),
        finalSyncId: syncId,
      };
      await storage.putManifest(finalized);
      return finalized;
    },

    receivedWeekNumbers,
  };
};
