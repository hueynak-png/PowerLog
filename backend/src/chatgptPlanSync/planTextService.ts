import {
  type ChatGPTPlanStorage,
  type PendingChatGPTPlanRecord,
  type RawPlanTextPayload,
} from './contract';
import { hashStableJson, IdempotencyConflictError } from './service';
import { InvalidPlanError } from './validate';

export const MAX_PLAN_TEXT_BYTES = 64 * 1024;

export interface ChatGPTPlanTextRequest {
  schemaVersion: 1;
  source: 'chatgpt_project';
  sourcePlanId: string;
  idempotencyKey: string;
  planName: string;
  durationWeeks: number;
  planText: string;
}

export interface ChatGPTPlanTextInboxService {
  receive(input: unknown): Promise<{ record: PendingChatGPTPlanRecord; idempotent: boolean }>;
}

export interface ChatGPTPlanTextInboxServiceOptions {
  storage: ChatGPTPlanStorage;
  createSyncId?: () => string;
  now?: () => string;
}

export const normalizePlanText = (planText: string): string =>
  planText.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/[ \t]+$/g, '')).join('\n');

const requireNonEmptyString = (value: unknown, path: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidPlanError(path, `${path} must be a non-empty string`);
  }
  return value;
};

const hasWeekMarker = (value: string): boolean => /\bweek\s+\d+\b/i.test(value);
const hasObviousElision = (value: string): boolean => /\.\.\.|…|同上|其余(?:周)?类似|remaining weeks similar/i.test(value);

export const validateChatGPTPlanTextRequest = (input: unknown): ChatGPTPlanTextRequest => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new InvalidPlanError('request', 'request must be an object');
  }
  const value = input as Record<string, unknown>;
  const allowedKeys = ['schemaVersion', 'source', 'sourcePlanId', 'idempotencyKey', 'planName', 'durationWeeks', 'planText'];
  if (Object.keys(value).some((key) => !allowedKeys.includes(key))) {
    throw new InvalidPlanError('request', 'request contains unsupported fields');
  }
  if (value.schemaVersion !== 1) throw new InvalidPlanError('schemaVersion', 'schemaVersion must equal 1');
  if (value.source !== 'chatgpt_project') throw new InvalidPlanError('source', 'source must equal chatgpt_project');
  const sourcePlanId = requireNonEmptyString(value.sourcePlanId, 'sourcePlanId');
  const idempotencyKey = requireNonEmptyString(value.idempotencyKey, 'idempotencyKey');
  if (idempotencyKey.length > 512) throw new InvalidPlanError('idempotencyKey', 'idempotencyKey must be at most 512 characters');
  const planName = requireNonEmptyString(value.planName, 'planName');
  if (!Number.isInteger(value.durationWeeks) || (value.durationWeeks as number) < 1 || (value.durationWeeks as number) > 52) {
    throw new InvalidPlanError('durationWeeks', 'durationWeeks must be an integer between 1 and 52');
  }
  if (typeof value.planText !== 'string' || value.planText.trim().length === 0) {
    throw new InvalidPlanError('planText', 'planText must be a non-empty string');
  }
  const planText = normalizePlanText(value.planText);
  if (new TextEncoder().encode(planText).byteLength > MAX_PLAN_TEXT_BYTES) {
    throw new InvalidPlanError('planText', 'planText exceeds 64 KB');
  }
  if (!hasWeekMarker(planText)) throw new InvalidPlanError('planText', 'planText must include a Week marker');
  if (hasObviousElision(planText)) throw new InvalidPlanError('planText', 'planText must not contain omitted-content markers');
  return {
    schemaVersion: 1,
    source: 'chatgpt_project',
    sourcePlanId,
    idempotencyKey,
    planName,
    durationWeeks: value.durationWeeks as number,
    planText,
  };
};

export const createChatGPTPlanTextInboxService = (
  options: ChatGPTPlanTextInboxServiceOptions,
): ChatGPTPlanTextInboxService => {
  const createSyncId = options.createSyncId ?? (() => `sync_${crypto.randomUUID()}`);
  const now = options.now ?? (() => new Date().toISOString());

  return {
    async receive(input) {
      const request = validateChatGPTPlanTextRequest(input);
      const payload: RawPlanTextPayload = {
        kind: 'raw_plan_text',
        schemaVersion: request.schemaVersion,
        source: request.source,
        sourcePlanId: request.sourcePlanId,
        planName: request.planName,
        durationWeeks: request.durationWeeks,
        planText: request.planText,
      };
      const payloadHash = await hashStableJson(payload);
      const existing = await options.storage.findByIdempotencyKey(request.idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== payloadHash) throw new IdempotencyConflictError();
        return { record: existing, idempotent: true };
      }
      const record: PendingChatGPTPlanRecord = {
        syncId: createSyncId(),
        sourcePlanId: request.sourcePlanId,
        idempotencyKey: request.idempotencyKey,
        payloadHash,
        payload,
        status: 'pending',
        createdAt: now(),
      };
      const saved = await options.storage.createIfAbsent(record);
      if (!saved.created) {
        if (saved.record.payloadHash !== payloadHash) throw new IdempotencyConflictError();
        return { record: saved.record, idempotent: true };
      }
      return { record: saved.record, idempotent: false };
    },
  };
};
