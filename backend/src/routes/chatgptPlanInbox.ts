import { Hono } from 'hono';
import { z } from 'zod';

import {
  DurableStorageAckConflictError,
  expectedWeekCount,
  normalizeChatGPTInboxPayload,
  type PendingChatGPTPlanRecord,
} from '../chatgptPlanSync/contract';
import type { Env } from '../index';
import {
  D1ChatGPTPlanInboxStorage,
  D1InboxIdempotencyConflictError,
} from '../services/chatgptPlanInboxStorage';

export const chatgptPlanInboxRoutes = new Hono<{ Bindings: Env }>();

const MAX_INBOX_BODY_BYTES = 512 * 1024;

const recordSchema = z.object({
  syncId: z.string().min(1).max(256),
  sourcePlanId: z.string().min(1).max(512),
  idempotencyKey: z.string().min(1).max(512),
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
  payload: z.unknown(),
  status: z.literal('pending'),
  createdAt: z.string().datetime(),
});

const lookupSchema = z.object({ idempotencyKey: z.string().min(1).max(512) });
const ackSchema = z.object({
  importedAt: z.string().datetime(),
  localPlanId: z.string().min(1).max(512),
  savedWeekCount: z.number().int().positive(),
});

const digest = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));

const internalSecretMatches = async (authorization: string | undefined, expected: string | undefined): Promise<boolean> => {
  if (!authorization?.startsWith('Bearer ') || !expected) return false;
  const received = authorization.slice('Bearer '.length);
  const [receivedHash, expectedHash] = await Promise.all([digest(received), digest(expected)]);
  let mismatch = received.length ^ expected.length;
  for (let index = 0; index < receivedHash.length; index += 1) mismatch |= receivedHash[index] ^ expectedHash[index];
  return mismatch === 0;
};

const authorized = (env: Env, authorization: string | undefined): Promise<boolean> =>
  internalSecretMatches(authorization, env.CHATGPT_SYNC_INTERNAL_SECRET);

const inboxError = (operation: string, error: unknown, syncId?: string): Response => {
  const errorCode = error instanceof Error ? error.name : 'UnknownError';
  console.error('chatgpt_plan_inbox_storage_error', { operation, ...(syncId ? { syncId } : {}), errorCode });
  return new Response(JSON.stringify({ error: 'ChatGPT plan inbox storage is unavailable' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
};

export const hasIdempotencyPayloadConflict = (
  existing: { payload_hash: string; payload_json: string },
  payloadHash: string,
  payloadJson: string,
): boolean => existing.payload_hash !== payloadHash || existing.payload_json !== payloadJson;

chatgptPlanInboxRoutes.post('/lookup', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  const parsed = lookupSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid inbox lookup request' }, 400);
  try {
    const record = await new D1ChatGPTPlanInboxStorage(c.env.SYNC_DB).findByIdempotencyKey(parsed.data.idempotencyKey);
    return c.json({ success: true, data: record });
  } catch (error) { return inboxError('find_by_idempotency_key', error); }
});

chatgptPlanInboxRoutes.post('/', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  const contentLength = Number(c.req.header('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_INBOX_BODY_BYTES) {
    return c.json({ error: 'Inbox payload too large' }, 413);
  }
  const parsed = recordSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid inbox create request' }, 400);
  const normalizedPayload = (() => {
    try {
      const payload = normalizeChatGPTInboxPayload(parsed.data.payload);
      const weeks = expectedWeekCount(payload);
      if (!Number.isInteger(weeks) || weeks <= 0) throw new Error('Invalid');
      return payload;
    } catch {
      return null;
    }
  })();
  if (!normalizedPayload) return c.json({ error: 'Invalid inbox payload' }, 400);
  try {
    const created = await new D1ChatGPTPlanInboxStorage(c.env.SYNC_DB).createIfAbsent(
      { ...parsed.data, payload: normalizedPayload } as PendingChatGPTPlanRecord,
    );
    return c.json({ success: true, data: created }, created.created ? 201 : 200);
  } catch (error) {
    if (error instanceof D1InboxIdempotencyConflictError) {
      return c.json({ error: 'Idempotency key is already associated with a different payload' }, 409);
    }
    return inboxError('create_pending', error, parsed.data.syncId);
  }
});

chatgptPlanInboxRoutes.get('/pending', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  try {
    const records = await new D1ChatGPTPlanInboxStorage(c.env.SYNC_DB).findPending();
    return c.json({ success: true, data: records });
  } catch (error) { return inboxError('list_pending', error); }
});

chatgptPlanInboxRoutes.get('/:syncId', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  const syncId = c.req.param('syncId');
  try {
    const record = await new D1ChatGPTPlanInboxStorage(c.env.SYNC_DB).findBySyncId(syncId);
    return c.json({ success: true, data: record });
  } catch (error) { return inboxError('find_by_sync_id', error, syncId); }
});

chatgptPlanInboxRoutes.post('/:syncId/ack', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  const syncId = c.req.param('syncId');
  const parsed = ackSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid inbox ack request' }, 400);
  const storage = new D1ChatGPTPlanInboxStorage(c.env.SYNC_DB);
  try {
    const record = await storage.findBySyncId(syncId);
    if (!record) return c.json({ error: 'Plan sync record was not found' }, 404);
    if (parsed.data.savedWeekCount !== expectedWeekCount(record.payload)) {
      return c.json({ error: 'savedWeekCount must equal the stored plan week count' }, 400);
    }
    if (record.status === 'imported') {
      if (record.localPlanId === parsed.data.localPlanId && record.savedWeekCount === parsed.data.savedWeekCount) {
        return c.json({ success: true, data: { record, idempotent: true } });
      }
      return c.json({ error: 'Plan sync record was already acknowledged with different import details' }, 409);
    }
    if (record.status !== 'pending') return c.json({ error: 'Plan sync record is not pending' }, 409);

    await storage.update({
      ...record,
      status: 'imported',
      importedAt: parsed.data.importedAt,
      localPlanId: parsed.data.localPlanId,
      savedWeekCount: parsed.data.savedWeekCount,
    });
    const imported = await storage.findBySyncId(syncId);
    if (!imported) return inboxError('read_imported_record', new Error('InboxRecordMissing'), syncId);
    return c.json({ success: true, data: { record: imported, idempotent: false } });
  } catch (error) {
    if (error instanceof D1InboxIdempotencyConflictError || error instanceof DurableStorageAckConflictError) {
      return c.json({ error: 'Plan sync record was already acknowledged with different import details' }, 409);
    }
    return inboxError('acknowledge', error, syncId);
  }
});
