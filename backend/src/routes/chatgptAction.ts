import { Hono, type Context } from 'hono';

import type { ChatGPTInboxPayload, ChatGPTPlanStorage } from '../chatgptPlanSync/contract';
import {
  createChatGPTPlanSyncService,
  IdempotencyConflictError,
  InvalidPlanError,
} from '../chatgptPlanSync/service';
import { createChatGPTPlanTextInboxService } from '../chatgptPlanSync/planTextService';
import {
  IncompletePlanUploadError,
  PlanStagingStorageError,
  PlanUploadConflictError,
  PlanUploadFinalizedError,
  PlanUploadNotFoundError,
  type ChatGPTPlanStagingStorage,
} from '../chatgptPlanSync/stagingContract';
import { createChatGPTPlanStagingService } from '../chatgptPlanSync/stagingService';
import type { Env } from '../index';
import {
  D1ChatGPTPlanInboxStorage,
  D1InboxIdempotencyConflictError,
} from '../services/chatgptPlanInboxStorage';
import { R2ChatGPTPlanStagingStorage } from '../services/chatgptPlanStagingStorage';
import type { ChatGPTTrainingPlan, ChatGPTTrainingWeek } from '../../../src/services/chatgptPlanSyncTypes';

const MAX_ACTION_BODY_BYTES = 256 * 1024;
const MAX_WEEK_JSON_BYTES = 128 * 1024;
const MAX_PLAN_JSON_BYTES = 192 * 1024;
const LEGACY_ACTION_ROUTE = 'POST /api/actions/chatgpt/plans';
const PLAN_JSON_ROUTE = 'POST /api/actions/chatgpt/plan-json';
const PLAN_TEXT_ROUTE = 'POST /api/actions/chatgpt/plan-text';
const BEGIN_UPLOAD_ROUTE = 'POST /api/actions/chatgpt/plan-uploads';
const UPLOAD_WEEK_ROUTE = 'PUT /api/actions/chatgpt/plan-uploads/{uploadId}/weeks/{weekNumber}';
const UPLOAD_WEEK_JSON_ROUTE = 'PUT /api/actions/chatgpt/plan-uploads/{uploadId}/week-json/{weekSlot}';
const FINALIZE_UPLOAD_ROUTE = 'POST /api/actions/chatgpt/plan-uploads/{uploadId}/finalize';

interface ActionLogEvent {
  route: string;
  result: 'created' | 'idempotent' | 'rejected' | 'unavailable' | 'staged' | 'finalized';
  status: number;
  durationMs: number;
  syncId?: string;
  sourcePlanIdHash?: string;
  errorCode?: string;
}

export interface ChatGPTActionRouteOptions {
  createStorage?: (env: Env) => ChatGPTPlanStorage;
  createStagingStorage?: (env: Env) => ChatGPTPlanStagingStorage;
  createSyncId?: () => string;
  now?: () => string;
  log?: (event: ActionLogEvent) => void;
}

const json = (_c: Context<{ Bindings: Env }>, body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });

const isJsonContentType = (contentType: string | undefined): boolean =>
  Boolean(contentType?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json');

const digest = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));

const secretMatches = async (received: string, expected: string): Promise<boolean> => {
  const [receivedHash, expectedHash] = await Promise.all([digest(received), digest(expected)]);
  let mismatch = received.length ^ expected.length;
  for (let index = 0; index < receivedHash.length; index += 1) mismatch |= receivedHash[index] ^ expectedHash[index];
  return mismatch === 0;
};

const sourcePlanIdHash = async (sourcePlanId: string): Promise<string> =>
  Array.from(await digest(sourcePlanId)).slice(0, 8).map((byte) => byte.toString(16).padStart(2, '0')).join('');

const bearerToken = (authorization: string | undefined): string =>
  authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : '';

const configuredError = (c: Context<{ Bindings: Env }>): Response => json(c, {
  success: false,
  error: { code: 'ACTION_NOT_CONFIGURED', message: 'GPT action ingress is unavailable' },
}, 503);

const unauthorizedError = (c: Context<{ Bindings: Env }>): Response => json(c, {
  success: false,
  error: { code: 'UNAUTHORIZED', message: 'Invalid action credentials' },
}, 401);

const requestError = (c: Context<{ Bindings: Env }>, status: number, code: string, message: string, path?: string): Response => json(c, {
  success: false,
  error: { code, message, ...(path ? { path } : {}) },
}, status);

type RouteLog = (event: Omit<ActionLogEvent, 'durationMs'>) => void;

const PREVIEW_ONLY_ACTION_ENVIRONMENTS = ['preview'] as const;
const PLAN_TEXT_ACTION_ENVIRONMENTS = ['preview', 'production'] as const;

const requireActionAuthorization = async (
  c: Context<{ Bindings: Env }>,
  route: string,
  logResult: RouteLog,
  allowedEnvironments: readonly string[] = PREVIEW_ONLY_ACTION_ENVIRONMENTS,
): Promise<Response | null> => {
  const expectedSecret = c.env.CHATGPT_SYNC_WRITE_SECRET;
  if (!allowedEnvironments.includes(c.env.ENVIRONMENT) || !expectedSecret) {
    logResult({ route, result: 'unavailable', status: 503, errorCode: 'ACTION_NOT_CONFIGURED' });
    return configuredError(c);
  }
  if (!await secretMatches(bearerToken(c.req.header('Authorization')), expectedSecret)) {
    logResult({ route, result: 'rejected', status: 401, errorCode: 'UNAUTHORIZED' });
    return unauthorizedError(c);
  }
  return null;
};

const parseJsonActionBody = async (
  c: Context<{ Bindings: Env }>,
  route: string,
  logResult: RouteLog,
): Promise<{ payload: unknown } | Response> => {
  if (!isJsonContentType(c.req.header('Content-Type'))) {
    logResult({ route, result: 'rejected', status: 415, errorCode: 'UNSUPPORTED_MEDIA_TYPE' });
    return requestError(c, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json');
  }
  const contentLength = Number(c.req.header('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_ACTION_BODY_BYTES) {
    logResult({ route, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
    return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB');
  }
  try {
    const raw = await c.req.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_ACTION_BODY_BYTES) {
      logResult({ route, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
      return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB');
    }
    return { payload: JSON.parse(raw) };
  } catch {
    logResult({ route, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
    return requestError(c, 400, 'INVALID_PLAN', 'request body must be valid JSON', 'request');
  }
};

const validUploadId = (uploadId: string): boolean => /^upload_[a-f0-9]{32}$/.test(uploadId);

const parseWeekNumber = (value: string): number | null =>
  /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;

const acceptedSummary = (week: ChatGPTTrainingWeek) => ({
  weekNumber: week.weekNumber,
  dayCount: week.days.length,
  exerciseCount: week.days.reduce((count, day) => count + day.exercises.length, 0),
  setPrescriptionCount: week.days.reduce(
    (count, day) => count + day.exercises.reduce((dayCount, exercise) => dayCount + exercise.sets.length, 0),
    0,
  ),
});

const acceptedPlanSummary = (plan: ChatGPTTrainingPlan) => ({
  weekCount: plan.weeks.length,
  dayCount: plan.weeks.reduce((count, week) => count + week.days.length, 0),
  exerciseCount: plan.weeks.reduce(
    (count, week) => count + week.days.reduce((weekCount, day) => weekCount + day.exercises.length, 0),
    0,
  ),
  setPrescriptionCount: plan.weeks.reduce(
    (count, week) => count + week.days.reduce(
      (weekCount, day) => weekCount + day.exercises.reduce((dayCount, exercise) => dayCount + exercise.sets.length, 0),
      0,
    ),
    0,
  ),
});

const structuredPlan = (payload: ChatGPTInboxPayload): ChatGPTTrainingPlan => {
  if (payload.kind !== 'structured_plan') throw new Error('UnexpectedInboxPayload');
  return payload.request.plan;
};

export const createChatGPTActionRoutes = (options: ChatGPTActionRouteOptions = {}) => {
  const routes = new Hono<{ Bindings: Env }>();
  const createStorage = options.createStorage ?? ((env: Env) => new D1ChatGPTPlanInboxStorage(env.SYNC_DB));
  const createStagingStorage = options.createStagingStorage ?? ((env: Env) => new R2ChatGPTPlanStagingStorage(env.SYNC_SNAPSHOTS));
  const log = options.log ?? ((event: ActionLogEvent) => console.log('chatgpt_action_ingress', event));

  routes.post('/chatgpt/plan-text', async (c) => {
    const startedAt = Date.now();
    const logResult: RouteLog = (event) => log({ ...event, durationMs: Date.now() - startedAt });
    const authorizationError = await requireActionAuthorization(c, PLAN_TEXT_ROUTE, logResult, PLAN_TEXT_ACTION_ENVIRONMENTS);
    if (authorizationError) return authorizationError;
    const body = await parseJsonActionBody(c, PLAN_TEXT_ROUTE, logResult);
    if (body instanceof Response) return body;
    try {
      const service = createChatGPTPlanTextInboxService({
        storage: createStorage(c.env),
        createSyncId: options.createSyncId,
        now: options.now,
      });
      const result = await service.receive(body.payload);
      const status = result.idempotent ? 200 : 201;
      const sourceHash = await sourcePlanIdHash(result.record.sourcePlanId);
      logResult({
        route: PLAN_TEXT_ROUTE,
        result: result.idempotent ? 'idempotent' : 'created',
        status,
        syncId: result.record.syncId,
        sourcePlanIdHash: sourceHash,
      });
      if (result.record.payload.kind !== 'raw_plan_text') throw new Error('UnexpectedInboxPayload');
      return json(c, {
        success: true,
        syncId: result.record.syncId,
        status: result.record.status,
        planName: result.record.payload.planName,
        expectedWeekCount: result.record.payload.durationWeeks,
        created: !result.idempotent,
        idempotent: result.idempotent,
      }, status);
    } catch (error) {
      if (error instanceof InvalidPlanError) {
        const status = error.path === 'planText' && /exceeds 64 KB/.test(error.message) ? 413 : 400;
        logResult({ route: PLAN_TEXT_ROUTE, result: 'rejected', status, errorCode: error.code });
        return requestError(c, status, error.code, error.message, error.path);
      }
      if (error instanceof IdempotencyConflictError || error instanceof D1InboxIdempotencyConflictError) {
        logResult({ route: PLAN_TEXT_ROUTE, result: 'rejected', status: 409, errorCode: 'IDEMPOTENCY_CONFLICT' });
        return requestError(c, 409, 'IDEMPOTENCY_CONFLICT', 'This plan revision key was already used for different content');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: PLAN_TEXT_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  routes.post('/chatgpt/plan-json', async (c) => {
    const startedAt = Date.now();
    const logResult: RouteLog = (event) => log({ ...event, durationMs: Date.now() - startedAt });
    const authorizationError = await requireActionAuthorization(c, PLAN_JSON_ROUTE, logResult);
    if (authorizationError) return authorizationError;
    const body = await parseJsonActionBody(c, PLAN_JSON_ROUTE, logResult);
    if (body instanceof Response) return body;
    if (!isPlainObject(body.payload)) {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'request must be an object', 'request');
    }
    if (body.payload.schemaVersion !== 1) {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'schemaVersion must equal 1', 'schemaVersion');
    }
    if (body.payload.source !== 'chatgpt_project') {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'source must equal chatgpt_project', 'source');
    }
    if (typeof body.payload.sourcePlanId !== 'string' || body.payload.sourcePlanId.trim().length === 0) {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'sourcePlanId must be a non-empty string', 'sourcePlanId');
    }
    if (typeof body.payload.idempotencyKey !== 'string' || body.payload.idempotencyKey.trim().length === 0) {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'idempotencyKey must be a non-empty string', 'idempotencyKey');
    }
    if (typeof body.payload.planJson !== 'string' || body.payload.planJson.trim().length === 0) {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'planJson must be a non-empty string', 'planJson');
    }
    if (new TextEncoder().encode(body.payload.planJson).byteLength > MAX_PLAN_JSON_BYTES) {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
      return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'planJson exceeds 192 KB', 'planJson');
    }

    let plan: unknown;
    try {
      plan = JSON.parse(body.payload.planJson);
    } catch {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN_JSON' });
      return requestError(c, 400, 'INVALID_PLAN_JSON', 'planJson must contain one valid JSON ChatGPTTrainingPlan object', 'planJson');
    }
    if (!isPlainObject(plan)) {
      logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN_JSON' });
      return requestError(c, 400, 'INVALID_PLAN_JSON', 'planJson must contain one valid JSON ChatGPTTrainingPlan object', 'planJson');
    }

    try {
      const service = createChatGPTPlanSyncService({
        storage: createStorage(c.env),
        createSyncId: options.createSyncId,
        now: options.now,
      });
      const result = await service.receive({
        schemaVersion: body.payload.schemaVersion,
        source: body.payload.source,
        sourcePlanId: body.payload.sourcePlanId,
        plan,
      }, body.payload.idempotencyKey);
      const status = result.idempotent ? 200 : 201;
      const sourceHash = await sourcePlanIdHash(result.record.sourcePlanId);
      logResult({
        route: PLAN_JSON_ROUTE,
        result: result.idempotent ? 'idempotent' : 'created',
        status,
        syncId: result.record.syncId,
        sourcePlanIdHash: sourceHash,
      });
      return json(c, {
        success: true,
        syncId: result.record.syncId,
        status: result.record.status,
        planName: structuredPlan(result.record.payload).name,
        weekCount: structuredPlan(result.record.payload).weeks.length,
        created: !result.idempotent,
        idempotent: result.idempotent,
        acceptedSummary: acceptedPlanSummary(structuredPlan(result.record.payload)),
      }, status);
    } catch (error) {
      if (error instanceof InvalidPlanError) {
        logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 400, errorCode: error.code });
        return requestError(c, 400, error.code, error.message, error.path);
      }
      if (error instanceof IdempotencyConflictError || error instanceof D1InboxIdempotencyConflictError) {
        logResult({ route: PLAN_JSON_ROUTE, result: 'rejected', status: 409, errorCode: 'IDEMPOTENCY_CONFLICT' });
        return requestError(c, 409, 'IDEMPOTENCY_CONFLICT', 'This plan revision key was already used for different content');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: PLAN_JSON_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  routes.post('/chatgpt/plan-uploads', async (c) => {
    const startedAt = Date.now();
    const logResult: RouteLog = (event) => log({ ...event, durationMs: Date.now() - startedAt });
    const authorizationError = await requireActionAuthorization(c, BEGIN_UPLOAD_ROUTE, logResult);
    if (authorizationError) return authorizationError;
    const body = await parseJsonActionBody(c, BEGIN_UPLOAD_ROUTE, logResult);
    if (body instanceof Response) return body;
    try {
      const service = createChatGPTPlanStagingService({
        storage: createStagingStorage(c.env),
        now: options.now,
      });
      const result = await service.begin(body.payload);
      const sourceHash = await sourcePlanIdHash(result.manifest.sourcePlanId);
      logResult({
        route: BEGIN_UPLOAD_ROUTE,
        result: result.created ? 'staged' : 'idempotent',
        status: result.created ? 201 : 200,
        sourcePlanIdHash: sourceHash,
      });
      return json(c, {
        success: true,
        uploadId: result.manifest.uploadId,
        expectedWeeks: result.manifest.expectedWeeks,
        status: result.manifest.status,
        created: result.created,
      }, result.created ? 201 : 200);
    } catch (error) {
      if (error instanceof InvalidPlanError) {
        logResult({ route: BEGIN_UPLOAD_ROUTE, result: 'rejected', status: 400, errorCode: error.code });
        return requestError(c, 400, error.code, error.message, error.path);
      }
      if (error instanceof PlanUploadConflictError) {
        logResult({ route: BEGIN_UPLOAD_ROUTE, result: 'rejected', status: 409, errorCode: 'UPLOAD_CONFLICT' });
        return requestError(c, 409, 'UPLOAD_CONFLICT', 'This plan revision is already associated with different upload metadata');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: BEGIN_UPLOAD_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  routes.put('/chatgpt/plan-uploads/:uploadId/weeks/:weekNumber', async (c) => {
    const startedAt = Date.now();
    const logResult: RouteLog = (event) => log({ ...event, durationMs: Date.now() - startedAt });
    const authorizationError = await requireActionAuthorization(c, UPLOAD_WEEK_ROUTE, logResult);
    if (authorizationError) return authorizationError;
    const uploadId = c.req.param('uploadId');
    const weekNumber = parseWeekNumber(c.req.param('weekNumber'));
    if (!validUploadId(uploadId) || weekNumber === null) {
      logResult({ route: UPLOAD_WEEK_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_REQUEST' });
      return requestError(c, 400, 'INVALID_REQUEST', 'uploadId and weekNumber must be valid', 'path');
    }
    const body = await parseJsonActionBody(c, UPLOAD_WEEK_ROUTE, logResult);
    if (body instanceof Response) return body;
    try {
      const service = createChatGPTPlanStagingService({ storage: createStagingStorage(c.env), now: options.now });
      const result = await service.uploadWeek(uploadId, weekNumber, body.payload);
      const receivedWeeks = service.receivedWeekNumbers(result.manifest);
      const remainingWeeks = Array.from(
        { length: result.manifest.expectedWeeks },
        (_, index) => index + 1,
      ).filter((number) => !receivedWeeks.includes(number));
      logResult({
        route: UPLOAD_WEEK_ROUTE,
        result: result.idempotent ? 'idempotent' : 'staged',
        status: result.idempotent ? 200 : 201,
      });
      return json(c, {
        success: true,
        uploadId,
        weekNumber,
        receivedWeeks,
        remainingWeeks,
        idempotent: result.idempotent,
      }, result.idempotent ? 200 : 201);
    } catch (error) {
      if (error instanceof InvalidPlanError) {
        logResult({ route: UPLOAD_WEEK_ROUTE, result: 'rejected', status: 400, errorCode: error.code });
        return requestError(c, 400, error.code, error.message, error.path);
      }
      if (error instanceof PlanUploadNotFoundError) {
        logResult({ route: UPLOAD_WEEK_ROUTE, result: 'rejected', status: 404, errorCode: 'UPLOAD_NOT_FOUND' });
        return requestError(c, 404, 'UPLOAD_NOT_FOUND', 'Plan upload was not found');
      }
      if (error instanceof PlanUploadConflictError || error instanceof PlanUploadFinalizedError) {
        logResult({ route: UPLOAD_WEEK_ROUTE, result: 'rejected', status: 409, errorCode: 'UPLOAD_CONFLICT' });
        return requestError(c, 409, 'UPLOAD_CONFLICT', error instanceof PlanUploadFinalizedError ? 'Plan upload was already finalized' : 'This week was already uploaded with different content');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: UPLOAD_WEEK_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  routes.put('/chatgpt/plan-uploads/:uploadId/week-json/:weekSlot', async (c) => {
    const startedAt = Date.now();
    const logResult: RouteLog = (event) => log({ ...event, durationMs: Date.now() - startedAt });
    const authorizationError = await requireActionAuthorization(c, UPLOAD_WEEK_JSON_ROUTE, logResult);
    if (authorizationError) return authorizationError;
    const body = await parseJsonActionBody(c, UPLOAD_WEEK_JSON_ROUTE, logResult);
    if (body instanceof Response) return body;

    const uploadId = c.req.param('uploadId');
    const weekSlot = parseWeekNumber(c.req.param('weekSlot'));
    if (!validUploadId(uploadId) || weekSlot === null) {
      logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_REQUEST' });
      return requestError(c, 400, 'INVALID_REQUEST', 'uploadId and weekSlot must be valid', 'path');
    }
    if (!isPlainObject(body.payload) || typeof body.payload.weekJson !== 'string' || body.payload.weekJson.trim().length === 0) {
      logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_REQUEST' });
      return requestError(c, 400, 'INVALID_REQUEST', 'weekJson must be a non-empty string', 'weekJson');
    }
    if (new TextEncoder().encode(body.payload.weekJson).byteLength > MAX_WEEK_JSON_BYTES) {
      logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
      return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'weekJson exceeds 128 KB', 'weekJson');
    }

    let weekPayload: unknown;
    try {
      weekPayload = JSON.parse(body.payload.weekJson);
    } catch {
      logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_WEEK_JSON' });
      return requestError(c, 400, 'INVALID_WEEK_JSON', 'weekJson must contain one valid JSON TrainingWeek object', 'weekJson');
    }
    if (!isPlainObject(weekPayload)) {
      logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_WEEK_JSON' });
      return requestError(c, 400, 'INVALID_WEEK_JSON', 'weekJson must contain one valid JSON TrainingWeek object', 'weekJson');
    }
    if (Object.hasOwn(weekPayload, 'weeks')) {
      logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_WEEK_JSON' });
      return requestError(c, 400, 'INVALID_WEEK_JSON', 'weekJson must contain one valid JSON TrainingWeek object', 'weekJson');
    }

    try {
      const service = createChatGPTPlanStagingService({ storage: createStagingStorage(c.env), now: options.now });
      const result = await service.uploadWeek(uploadId, weekSlot, weekPayload);
      const receivedWeeks = service.receivedWeekNumbers(result.manifest);
      const remainingWeeks = Array.from(
        { length: result.manifest.expectedWeeks },
        (_, index) => index + 1,
      ).filter((number) => !receivedWeeks.includes(number));
      logResult({
        route: UPLOAD_WEEK_JSON_ROUTE,
        result: result.idempotent ? 'idempotent' : 'staged',
        status: result.idempotent ? 200 : 201,
      });
      return json(c, {
        success: true,
        uploadId,
        weekNumber: result.week.weekNumber,
        receivedWeeks,
        remainingWeeks,
        idempotent: result.idempotent,
        acceptedSummary: acceptedSummary(result.week),
      }, result.idempotent ? 200 : 201);
    } catch (error) {
      if (error instanceof InvalidPlanError) {
        logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 400, errorCode: error.code });
        return requestError(c, 400, error.code, error.message, error.path);
      }
      if (error instanceof PlanUploadNotFoundError) {
        logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 404, errorCode: 'UPLOAD_NOT_FOUND' });
        return requestError(c, 404, 'UPLOAD_NOT_FOUND', 'Plan upload was not found');
      }
      if (error instanceof PlanUploadConflictError) {
        logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 409, errorCode: 'WEEK_UPLOAD_CONFLICT' });
        return requestError(c, 409, 'WEEK_UPLOAD_CONFLICT', 'This week was already uploaded with different content');
      }
      if (error instanceof PlanUploadFinalizedError) {
        logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'rejected', status: 409, errorCode: 'UPLOAD_CONFLICT' });
        return requestError(c, 409, 'UPLOAD_CONFLICT', 'Plan upload was already finalized');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: UPLOAD_WEEK_JSON_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  routes.post('/chatgpt/plan-uploads/:uploadId/finalize', async (c) => {
    const startedAt = Date.now();
    const logResult: RouteLog = (event) => log({ ...event, durationMs: Date.now() - startedAt });
    const authorizationError = await requireActionAuthorization(c, FINALIZE_UPLOAD_ROUTE, logResult);
    if (authorizationError) return authorizationError;
    const uploadId = c.req.param('uploadId');
    if (!validUploadId(uploadId)) {
      logResult({ route: FINALIZE_UPLOAD_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_REQUEST' });
      return requestError(c, 400, 'INVALID_REQUEST', 'uploadId must be valid', 'uploadId');
    }
    try {
      const stagingService = createChatGPTPlanStagingService({ storage: createStagingStorage(c.env), now: options.now });
      const staged = await stagingService.finalize(uploadId);
      if (staged.idempotent) {
        if (!staged.manifest.finalSyncId) throw new PlanStagingStorageError();
        logResult({ route: FINALIZE_UPLOAD_ROUTE, result: 'idempotent', status: 200, syncId: staged.manifest.finalSyncId });
        return json(c, {
          success: true,
          syncId: staged.manifest.finalSyncId,
          status: 'pending',
          planName: staged.manifest.plan.name,
          weekCount: staged.manifest.expectedWeeks,
          created: false,
          idempotent: true,
        }, 200);
      }
      if (!staged.payload) throw new PlanStagingStorageError();
      const inboxService = createChatGPTPlanSyncService({
        storage: createStorage(c.env),
        createSyncId: options.createSyncId,
        now: options.now,
      });
      const result = await inboxService.receive(staged.payload, staged.manifest.idempotencyKey);
      await stagingService.markFinalized(staged.manifest, result.record.syncId);
      const status = result.idempotent ? 200 : 201;
      const sourceHash = await sourcePlanIdHash(result.record.sourcePlanId);
      logResult({
        route: FINALIZE_UPLOAD_ROUTE,
        result: result.idempotent ? 'idempotent' : 'finalized',
        status,
        syncId: result.record.syncId,
        sourcePlanIdHash: sourceHash,
      });
      return json(c, {
        success: true,
        syncId: result.record.syncId,
        status: result.record.status,
        planName: structuredPlan(result.record.payload).name,
        weekCount: structuredPlan(result.record.payload).weeks.length,
        created: !result.idempotent,
        idempotent: result.idempotent,
      }, status);
    } catch (error) {
      if (error instanceof IncompletePlanUploadError) {
        logResult({ route: FINALIZE_UPLOAD_ROUTE, result: 'rejected', status: 409, errorCode: 'INCOMPLETE_UPLOAD' });
        return json(c, {
          success: false,
          error: { code: 'INCOMPLETE_UPLOAD', message: 'Plan upload is missing required weeks', missingWeeks: error.missingWeeks },
        }, 409);
      }
      if (error instanceof PlanUploadNotFoundError) {
        logResult({ route: FINALIZE_UPLOAD_ROUTE, result: 'rejected', status: 404, errorCode: 'UPLOAD_NOT_FOUND' });
        return requestError(c, 404, 'UPLOAD_NOT_FOUND', 'Plan upload was not found');
      }
      if (error instanceof InvalidPlanError) {
        logResult({ route: FINALIZE_UPLOAD_ROUTE, result: 'rejected', status: 400, errorCode: error.code });
        return requestError(c, 400, error.code, error.message, error.path);
      }
      if (error instanceof IdempotencyConflictError || error instanceof D1InboxIdempotencyConflictError) {
        logResult({ route: FINALIZE_UPLOAD_ROUTE, result: 'rejected', status: 409, errorCode: 'IDEMPOTENCY_CONFLICT' });
        return requestError(c, 409, 'IDEMPOTENCY_CONFLICT', 'This plan revision key was already used for different content');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: FINALIZE_UPLOAD_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  routes.all('/chatgpt/plans', async (c) => {
    const startedAt = Date.now();
    const logResult = (event: Omit<ActionLogEvent, 'durationMs'>) => log({
      ...event,
      durationMs: Date.now() - startedAt,
    });
    if (c.req.method !== 'POST') {
      return json(c, { success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } }, 405);
    }

    const expectedSecret = c.env.CHATGPT_SYNC_WRITE_SECRET;
    if (c.env.ENVIRONMENT !== 'preview' || !expectedSecret) {
      logResult({ route: LEGACY_ACTION_ROUTE, result: 'unavailable', status: 503, errorCode: 'ACTION_NOT_CONFIGURED' });
      return configuredError(c);
    }
    if (!await secretMatches(bearerToken(c.req.header('Authorization')), expectedSecret)) {
      logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 401, errorCode: 'UNAUTHORIZED' });
      return unauthorizedError(c);
    }
    if (!isJsonContentType(c.req.header('Content-Type'))) {
      logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 415, errorCode: 'UNSUPPORTED_MEDIA_TYPE' });
      return requestError(c, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json');
    }
    const contentLength = Number(c.req.header('Content-Length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_ACTION_BODY_BYTES) {
      logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
      return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB');
    }

    let payload: unknown;
    try {
      const raw = await c.req.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_ACTION_BODY_BYTES) {
        logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
        return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB');
      }
      payload = JSON.parse(raw);
    } catch {
      logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'request body must be valid JSON', 'request');
    }

    const idempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? '';
    if (!idempotencyKey || idempotencyKey.length > 512) {
      logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_REQUEST' });
      return requestError(c, 400, 'INVALID_REQUEST', 'Idempotency-Key is required and must be at most 512 characters', 'Idempotency-Key');
    }

    try {
      const service = createChatGPTPlanSyncService({
        storage: createStorage(c.env),
        createSyncId: options.createSyncId,
        now: options.now,
      });
      const result = await service.receive(payload, idempotencyKey);
      const sourceHash = await sourcePlanIdHash(result.record.sourcePlanId);
      const status = result.idempotent ? 200 : 201;
      logResult({
        route: LEGACY_ACTION_ROUTE,
        result: result.idempotent ? 'idempotent' : 'created',
        status,
        syncId: result.record.syncId,
        sourcePlanIdHash: sourceHash,
      });
      return json(c, {
        success: true,
        syncId: result.record.syncId,
        status: result.record.status,
        planName: structuredPlan(result.record.payload).name,
        weekCount: structuredPlan(result.record.payload).weeks.length,
        created: !result.idempotent,
        idempotent: result.idempotent,
      }, status);
    } catch (error) {
      if (error instanceof InvalidPlanError) {
        logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 400, errorCode: error.code });
        return requestError(c, 400, error.code, error.message, error.path);
      }
      if (error instanceof IdempotencyConflictError || error instanceof D1InboxIdempotencyConflictError) {
        logResult({ route: LEGACY_ACTION_ROUTE, result: 'rejected', status: 409, errorCode: 'IDEMPOTENCY_CONFLICT' });
        return requestError(c, 409, 'IDEMPOTENCY_CONFLICT', 'This plan revision key was already used for different content');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: LEGACY_ACTION_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  return routes;
};

export const chatgptActionRoutes = createChatGPTActionRoutes();
