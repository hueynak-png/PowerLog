import { Hono, type Context } from 'hono';

import type { ChatGPTPlanStorage } from '../chatgptPlanSync/contract';
import {
  createChatGPTPlanSyncService,
  IdempotencyConflictError,
  InvalidPlanError,
} from '../chatgptPlanSync/service';
import type { Env } from '../index';
import {
  D1ChatGPTPlanInboxStorage,
  D1InboxIdempotencyConflictError,
} from '../services/chatgptPlanInboxStorage';

const MAX_ACTION_BODY_BYTES = 256 * 1024;
const ACTION_ROUTE = 'POST /api/actions/chatgpt/plans';

interface ActionLogEvent {
  route: string;
  result: 'created' | 'idempotent' | 'rejected' | 'unavailable';
  status: number;
  durationMs: number;
  syncId?: string;
  sourcePlanIdHash?: string;
  errorCode?: string;
}

export interface ChatGPTActionRouteOptions {
  createStorage?: (env: Env) => ChatGPTPlanStorage;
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

export const createChatGPTActionRoutes = (options: ChatGPTActionRouteOptions = {}) => {
  const routes = new Hono<{ Bindings: Env }>();
  const createStorage = options.createStorage ?? ((env: Env) => new D1ChatGPTPlanInboxStorage(env.SYNC_DB));
  const log = options.log ?? ((event: ActionLogEvent) => console.log('chatgpt_action_ingress', event));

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
      logResult({ route: ACTION_ROUTE, result: 'unavailable', status: 503, errorCode: 'ACTION_NOT_CONFIGURED' });
      return configuredError(c);
    }
    if (!await secretMatches(bearerToken(c.req.header('Authorization')), expectedSecret)) {
      logResult({ route: ACTION_ROUTE, result: 'rejected', status: 401, errorCode: 'UNAUTHORIZED' });
      return unauthorizedError(c);
    }
    if (!isJsonContentType(c.req.header('Content-Type'))) {
      logResult({ route: ACTION_ROUTE, result: 'rejected', status: 415, errorCode: 'UNSUPPORTED_MEDIA_TYPE' });
      return requestError(c, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json');
    }
    const contentLength = Number(c.req.header('Content-Length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_ACTION_BODY_BYTES) {
      logResult({ route: ACTION_ROUTE, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
      return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB');
    }

    let payload: unknown;
    try {
      const raw = await c.req.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_ACTION_BODY_BYTES) {
        logResult({ route: ACTION_ROUTE, result: 'rejected', status: 413, errorCode: 'PAYLOAD_TOO_LARGE' });
        return requestError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 256 KB');
      }
      payload = JSON.parse(raw);
    } catch {
      logResult({ route: ACTION_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_PLAN' });
      return requestError(c, 400, 'INVALID_PLAN', 'request body must be valid JSON', 'request');
    }

    const idempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? '';
    if (!idempotencyKey || idempotencyKey.length > 512) {
      logResult({ route: ACTION_ROUTE, result: 'rejected', status: 400, errorCode: 'INVALID_REQUEST' });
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
        route: ACTION_ROUTE,
        result: result.idempotent ? 'idempotent' : 'created',
        status,
        syncId: result.record.syncId,
        sourcePlanIdHash: sourceHash,
      });
      return json(c, {
        success: true,
        syncId: result.record.syncId,
        status: result.record.status,
        planName: result.record.payload.plan.name,
        weekCount: result.record.payload.plan.weeks.length,
        created: !result.idempotent,
        idempotent: result.idempotent,
      }, status);
    } catch (error) {
      if (error instanceof InvalidPlanError) {
        logResult({ route: ACTION_ROUTE, result: 'rejected', status: 400, errorCode: error.code });
        return requestError(c, 400, error.code, error.message, error.path);
      }
      if (error instanceof IdempotencyConflictError || error instanceof D1InboxIdempotencyConflictError) {
        logResult({ route: ACTION_ROUTE, result: 'rejected', status: 409, errorCode: 'IDEMPOTENCY_CONFLICT' });
        return requestError(c, 409, 'IDEMPOTENCY_CONFLICT', 'This plan revision key was already used for different content');
      }
      const errorCode = error instanceof Error ? error.name : 'UnknownError';
      logResult({ route: ACTION_ROUTE, result: 'unavailable', status: 503, errorCode });
      return requestError(c, 503, 'ACTION_UNAVAILABLE', 'GPT action ingress is unavailable');
    }
  });

  return routes;
};

export const chatgptActionRoutes = createChatGPTActionRoutes();
