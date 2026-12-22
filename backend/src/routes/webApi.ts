import { Hono, type Context } from 'hono';
import type { Env } from '../index';
import {
  parseAllowedEmails,
  verifyCloudflareAccessRequest,
} from '../lib/cloudflareAccess';
import {
  clearedSessionCookie,
  jsonResponse,
  methodNotAllowed,
  secretsMatch,
} from '../lib/webAuth';
import { aiRoutes } from './ai';
import { syncRoutes } from './sync';
import {
  AckConflictError,
  createChatGPTPlanSyncService,
  DurableStorageUnavailableError,
  IdempotencyConflictError,
  InvalidPlanError,
  SyncPlanNotFoundError,
} from '../chatgptPlanSync/service';
import {
  D1ChatGPTPlanInboxStorage,
  D1InboxIdempotencyConflictError,
  D1InboxStorageError,
} from '../services/chatgptPlanInboxStorage';

type AppEnv = { Bindings: Env };

export const webApiRoutes = new Hono<AppEnv>();

const MAX_AI_BODY_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024;

const AI_ENDPOINTS: readonly string[] = [
  'session-summary',
  'daily-strength-analysis',
  'workout-suggestion',
  'nutrition-tags',
  'weekly-review',
  'generate-plan',
  'parse-plan',
];

const POWERLOG_REQUEST_HEADERS = [
  'app-version',
  'client-id',
  'platform',
  'schema-version',
  'snapshot-sha256',
  'expected-sha256',
] as const;

const POWERLOG_RESPONSE_HEADERS = [
  'snapshot-id',
  'created-at',
  'schema-version',
  'snapshot-sha256',
] as const;

const optionalExecutionCtx = (c: Context<AppEnv>): ExecutionContext | undefined => {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
};

const readRequiredJson = async (c: Context<AppEnv>): Promise<unknown> => {
  try {
    return await c.req.json();
  } catch {
    throw new InvalidPlanError('request', 'request body must be valid JSON');
  }
};

const readBodyWithLimit = async (
  request: Request,
  limit: number,
): Promise<Uint8Array | null> => {
  const contentLength = request.headers.get('content-length');
  if (contentLength) {
    const parsed = Number(contentLength);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > limit) return null;
  }
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limit) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancellation failures
      }
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

const planSyncService = (c: Context<AppEnv>) => {
  const db = c.env.SYNC_DB;
  if (!db) throw new DurableStorageUnavailableError();
  return createChatGPTPlanSyncService({
    storage: new D1ChatGPTPlanInboxStorage(db),
  });
};

const syncFailure = (status: number, code: string, message: string, path?: string): Response =>
  jsonResponse({ success: false, error: { code, message, ...(path ? { path } : {}) } }, status);

const unauthorized = (): Response =>
  jsonResponse({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, 401);

const planSyncErrorResponse = (error: unknown): Response => {
  if (error instanceof InvalidPlanError) {
    return syncFailure(400, error.code, error.message, error.path);
  }
  if (
    error instanceof IdempotencyConflictError ||
    error instanceof D1InboxIdempotencyConflictError
  ) {
    return syncFailure(409, 'IDEMPOTENCY_CONFLICT', error.message);
  }
  if (error instanceof SyncPlanNotFoundError) {
    return syncFailure(404, 'SYNC_NOT_FOUND', error.message);
  }
  if (error instanceof AckConflictError) {
    return syncFailure(409, 'ACK_CONFLICT', error.message);
  }
  if (error instanceof DurableStorageUnavailableError || error instanceof D1InboxStorageError) {
    return syncFailure(503, 'DURABLE_STORAGE_UNAVAILABLE', 'ChatGPT plan inbox durable storage is not configured');
  }
  return syncFailure(503, 'SYNC_UNAVAILABLE', 'ChatGPT plan inbox is temporarily unavailable');
};

const dispatchSync = async (
  c: Context<AppEnv>,
  allowedMethod: 'GET' | 'POST',
  internalPath: string,
): Promise<Response> => {
  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return jsonResponse(
      { error: auth.reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason: auth.reason },
      auth.reason === 'forbidden_email' ? 403 : 401,
    );
  }
  if (c.req.method !== allowedMethod) return methodNotAllowed(allowedMethod);

  const recoveryKey = c.env.IRONBASE_SYNC_RECOVERY_KEY;
  if (!recoveryKey) {
    return jsonResponse({ error: 'Cloud backup service is temporarily unavailable' }, 503);
  }

  const headers = new Headers();
  headers.set('Authorization', `Bearer ${recoveryKey}`);
  const accept = c.req.header('accept');
  if (accept) headers.set('Accept', accept);
  const contentType = c.req.header('content-type');
  if (contentType) headers.set('Content-Type', contentType);
  for (const name of POWERLOG_REQUEST_HEADERS) {
    const value = c.req.header(`x-powerlog-${name}`);
    if (value) headers.set(`x-powerlog-${name}`, value);
  }

  let body: ArrayBuffer | undefined;
  if (allowedMethod === 'POST') {
    const parsed = await readBodyWithLimit(c.req.raw, MAX_SNAPSHOT_BYTES);
    if (!parsed) return jsonResponse({ error: 'Snapshot is too large' }, 413);
    body = parsed.buffer.slice(parsed.byteOffset, parsed.byteOffset + parsed.byteLength) as ArrayBuffer;
  }

  const upstream = await syncRoutes.fetch(
    new Request(new URL(internalPath, c.req.url), {
      method: allowedMethod,
      headers,
      ...(body ? { body } : {}),
    }),
    c.env,
    optionalExecutionCtx(c),
  );

  const responseHeaders = new Headers();
  responseHeaders.set('Cache-Control', 'no-store');
  responseHeaders.set('X-Content-Type-Options', 'nosniff');
  for (const name of ['content-type', 'content-length'] as const) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  for (const name of POWERLOG_RESPONSE_HEADERS) {
    const value = upstream.headers.get(`x-powerlog-${name}`);
    if (value) responseHeaders.set(`x-powerlog-${name}`, value);
  }

  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
};

webApiRoutes.get('/health', () =>
  jsonResponse({ status: 'ok', service: 'powerlog-backend' }, 200),
);

webApiRoutes.all('/auth/login', () =>
  jsonResponse(
    {
      error: 'Password login has been replaced by Cloudflare Access',
      authMode: 'cloudflare-access',
    },
    410,
  ),
);

webApiRoutes.all('/auth/logout', (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');
  return jsonResponse(
    {
      authenticated: false,
      authMode: 'cloudflare-access',
      logoutUrl: '/cdn-cgi/access/logout',
    },
    200,
    {
      'Set-Cookie': clearedSessionCookie(),
    },
  );
});

webApiRoutes.all('/auth/session', async (c) => {
  if (c.req.method !== 'GET') return methodNotAllowed('GET');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (auth.authenticated) {
    return jsonResponse(
      {
        authenticated: true,
        email: auth.email,
        authMode: 'cloudflare-access',
      },
      200,
    );
  }

  return jsonResponse(
    {
      authenticated: false,
      authMode: 'cloudflare-access',
      reason: auth.reason,
      allowedEmail: parseAllowedEmails(c.env.CF_ACCESS_ALLOWED_EMAIL)[0],
    },
    200,
  );
});

webApiRoutes.all('/ai/:endpoint', async (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return jsonResponse(
      { error: auth.reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason: auth.reason },
      auth.reason === 'forbidden_email' ? 403 : 401,
    );
  }

  const endpoint = c.req.param('endpoint') ?? '';
  if (!AI_ENDPOINTS.includes(endpoint)) return jsonResponse({ error: 'Not found' }, 404);

  const rawBody = await c.req.arrayBuffer();
  if (rawBody.byteLength > MAX_AI_BODY_BYTES) {
    return jsonResponse({ error: 'Request is too large' }, 413);
  }

  const upstream = await aiRoutes.fetch(
    new Request(new URL(`/${endpoint}`, c.req.url), {
      method: 'POST',
      headers: {
        Accept: c.req.header('accept') ?? 'application/json',
        'Content-Type': c.req.header('content-type') ?? 'application/json',
      },
      body: rawBody,
    }),
    c.env,
    optionalExecutionCtx(c),
  );

  const headers = new Headers(upstream.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(upstream.body, { status: upstream.status, headers });
});

webApiRoutes.all('/sync/status', (c) => dispatchSync(c, 'GET', '/status'));
webApiRoutes.all('/sync/snapshot/latest', (c) => dispatchSync(c, 'POST', '/snapshot/latest'));
webApiRoutes.all('/sync/snapshot/latest/meta', (c) =>
  dispatchSync(c, 'GET', '/snapshot/latest/meta'),
);
webApiRoutes.all('/sync/snapshot/latest/download', (c) =>
  dispatchSync(c, 'GET', '/snapshot/latest/download'),
);

webApiRoutes.all('/sync/chatgpt/plans', async (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');

  const writeSecret = c.env.CHATGPT_SYNC_WRITE_SECRET;
  const authorization = c.req.header('authorization') ?? '';
  if (!writeSecret || !(await secretsMatch(authorization, `Bearer ${writeSecret}`))) {
    return unauthorized();
  }

  const idempotencyKey = c.req.header('idempotency-key')?.trim();
  if (!idempotencyKey || idempotencyKey.length < 1 || idempotencyKey.length > 512) {
    return syncFailure(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key is required');
  }

  try {
    const service = planSyncService(c);
    const result = await service.receive(await readRequiredJson(c), idempotencyKey);
    const { record } = result;

    return jsonResponse(
      {
        success: true,
        syncId: record.syncId,
        status: record.status,
        planName:
          record.payload.kind === 'raw_plan_text'
            ? record.payload.planName
            : record.payload.request.plan.name,
        weekCount:
          record.payload.kind === 'raw_plan_text'
            ? record.payload.durationWeeks
            : record.payload.request.plan.weeks.length,
        idempotent: result.idempotent,
      },
      result.idempotent ? 200 : 201,
    );
  } catch (error) {
    return planSyncErrorResponse(error);
  }
});

const authorizeChatGPTPlanRead = async (
  c: Context<AppEnv>,
): Promise<{ ok: true } | { ok: false; response: Response }> => {
  const access = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (access.authenticated) return { ok: true };

  const syncCode = c.req.header('x-ironbase-sync-code') ?? '';
  if (
    c.env.IRONBASE_PERSONAL_SYNC_CODE &&
    (await secretsMatch(syncCode, c.env.IRONBASE_PERSONAL_SYNC_CODE))
  ) {
    return { ok: true };
  }

  if (access.reason === 'forbidden_email') {
    return { ok: false, response: syncFailure(403, 'FORBIDDEN', 'Forbidden') };
  }

  return { ok: false, response: unauthorized() };
};

webApiRoutes.all('/sync/chatgpt/plans/pending', async (c) => {
  if (c.req.method !== 'GET') return methodNotAllowed('GET');

  const auth = await authorizeChatGPTPlanRead(c);
  if (!auth.ok) return auth.response;

  try {
    const service = planSyncService(c);
    const records = await service.listPending();
    const items = records.map((record) =>
      record.payload.kind === 'raw_plan_text'
        ? {
            kind: 'raw_plan_text' as const,
            syncId: record.syncId,
            sourcePlanId: record.sourcePlanId,
            createdAt: record.createdAt,
            status: record.status,
            planName: record.payload.planName,
            durationWeeks: record.payload.durationWeeks,
            planText: record.payload.planText,
          }
        : {
            kind: 'structured_plan' as const,
            syncId: record.syncId,
            sourcePlanId: record.sourcePlanId,
            createdAt: record.createdAt,
            status: record.status,
            plan: record.payload.request.plan,
          },
    );

    return jsonResponse({ success: true, items }, 200);
  } catch (error) {
    return planSyncErrorResponse(error);
  }
});

webApiRoutes.all('/sync/chatgpt/plans/:syncId/ack', async (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');

  const auth = await authorizeChatGPTPlanRead(c);
  if (!auth.ok) return auth.response;

  const rawSyncId = c.req.param('syncId') ?? '';
  let syncId = rawSyncId;
  try {
    syncId = decodeURIComponent(rawSyncId);
  } catch {
    return syncFailure(404, 'SYNC_NOT_FOUND', 'Plan sync record was not found');
  }

  try {
    const service = planSyncService(c);
    const result = await service.acknowledge(syncId, await readRequiredJson(c));

    return jsonResponse(
      {
        success: true,
        syncId: result.record.syncId,
        status: result.record.status,
        localPlanId: result.record.localPlanId,
        savedWeekCount: result.record.savedWeekCount,
        idempotent: result.idempotent,
      },
      200,
    );
  } catch (error) {
    return planSyncErrorResponse(error);
  }
});
