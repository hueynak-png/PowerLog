import { passwordsMatch, jsonResponse, methodNotAllowed } from '../webAuth';
import {
  AckConflictError,
  createChatGPTPlanSyncService,
  DurableStorageUnavailableError,
  IdempotencyConflictError,
  InvalidPlanError,
  SyncPlanNotFoundError,
  type ChatGPTPlanSyncService,
} from './service';

const MAX_IDEMPOTENCY_KEY_LENGTH = 512;

const errorResponse = (code: string, message: string, status: number, path?: string): Response =>
  jsonResponse({ success: false, error: { code, message, ...(path ? { path } : {}) } }, status);

const isAuthorized = (received: string | null, expected: string | undefined): boolean => {
  if (!received || !expected) return false;
  try { return passwordsMatch(received, expected); } catch { return false; }
};

const hasWriteSecret = (request: Request): boolean => {
  const header = request.headers.get('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : null;
  return isAuthorized(token, process.env.CHATGPT_SYNC_WRITE_SECRET);
};

const hasReadCode = (request: Request): boolean =>
  isAuthorized(request.headers.get('x-ironbase-sync-code'), process.env.IRONBASE_PERSONAL_SYNC_CODE);

const readJson = async (request: Request): Promise<unknown> => {
  try { return await request.json(); } catch { throw new InvalidPlanError('request', 'request body must be valid JSON'); }
};

const idempotencyKey = (request: Request): string => {
  const key = request.headers.get('idempotency-key')?.trim();
  if (!key || key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new InvalidPlanError('Idempotency-Key', 'Idempotency-Key is required and must be at most 512 characters');
  }
  return key;
};

const getAckSyncId = (request: Request): string | null => {
  try {
    const match = new URL(request.url).pathname.match(/^\/api\/sync\/chatgpt\/plans\/([^/]+)\/ack$/);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  } catch { return null; }
};

const toServiceErrorResponse = (error: unknown): Response => {
  if (error instanceof InvalidPlanError) return errorResponse(error.code, error.message, 400, error.path);
  if (error instanceof IdempotencyConflictError) return errorResponse('IDEMPOTENCY_CONFLICT', error.message, 409);
  if (error instanceof SyncPlanNotFoundError) return errorResponse('SYNC_NOT_FOUND', error.message, 404);
  if (error instanceof AckConflictError) return errorResponse('ACK_CONFLICT', error.message, 409);
  if (error instanceof DurableStorageUnavailableError) {
    return errorResponse('DURABLE_STORAGE_UNAVAILABLE', 'ChatGPT plan inbox durable storage is not configured', 503);
  }
  return errorResponse('SYNC_UNAVAILABLE', 'ChatGPT plan inbox is temporarily unavailable', 503);
};

export const createChatGPTPlanHandlers = (
  service: ChatGPTPlanSyncService = createChatGPTPlanSyncService(),
) => ({
  async receive(request: Request): Promise<Response> {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    if (!hasWriteSecret(request)) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);
    try {
      const result = await service.receive(await readJson(request), idempotencyKey(request));
      const { record } = result;
      return jsonResponse({
        success: true,
        syncId: record.syncId,
        status: record.status,
        planName: record.payload.kind === 'raw_plan_text' ? record.payload.planName : record.payload.request.plan.name,
        weekCount: record.payload.kind === 'raw_plan_text' ? record.payload.durationWeeks : record.payload.request.plan.weeks.length,
        idempotent: result.idempotent,
      }, result.idempotent ? 200 : 201);
    } catch (error) { return toServiceErrorResponse(error); }
  },

  async pending(request: Request): Promise<Response> {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    if (!hasReadCode(request)) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);
    try {
      const records = await service.listPending();
      return jsonResponse({
        success: true,
        items: records.map((record) => record.payload.kind === 'raw_plan_text'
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
          }),
      });
    } catch (error) { return toServiceErrorResponse(error); }
  },

  async acknowledge(request: Request): Promise<Response> {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    if (!hasReadCode(request)) return errorResponse('UNAUTHORIZED', 'Unauthorized', 401);
    const syncId = getAckSyncId(request);
    if (!syncId) return errorResponse('SYNC_NOT_FOUND', 'Plan sync record was not found', 404);
    try {
      const result = await service.acknowledge(syncId, await readJson(request));
      return jsonResponse({
        success: true,
        syncId: result.record.syncId,
        status: result.record.status,
        localPlanId: result.record.localPlanId,
        savedWeekCount: result.record.savedWeekCount,
        idempotent: result.idempotent,
      });
    } catch (error) { return toServiceErrorResponse(error); }
  },
});
