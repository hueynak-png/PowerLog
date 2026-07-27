import { Hono } from 'hono';
import { z } from 'zod';

import type { Env } from '../index';
import { getAuthorizedSyncKey } from './sync';

export const chatgptPlanInboxRoutes = new Hono<{ Bindings: Env }>();

interface InboxRow {
  sync_id: string;
  source_plan_id: string;
  idempotency_key: string;
  payload_hash: string;
  payload_json: string;
  status: 'pending' | 'imported' | 'rejected';
  created_at: string;
  imported_at: string | null;
  local_plan_id: string | null;
  saved_week_count: number | null;
}

interface InboxRecord {
  syncId: string;
  sourcePlanId: string;
  idempotencyKey: string;
  payloadHash: string;
  payload: unknown;
  status: 'pending' | 'imported' | 'rejected';
  createdAt: string;
  importedAt?: string;
  localPlanId?: string;
  savedWeekCount?: number;
}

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

const inboxError = (operation: string, error: unknown, syncId?: string): Response => {
  const errorCode = error instanceof Error ? error.name : 'UnknownError';
  console.error('chatgpt_plan_inbox_storage_error', { operation, ...(syncId ? { syncId } : {}), errorCode });
  return new Response(JSON.stringify({ error: 'ChatGPT plan inbox storage is unavailable' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
};

const authorized = async (env: Env, authorization: string | undefined): Promise<boolean> =>
  Boolean(await getAuthorizedSyncKey(env, authorization));

const rowToRecord = (row: InboxRow): InboxRecord => {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload_json) as unknown;
  } catch (error) {
    console.error('chatgpt_plan_inbox_payload_parse_error', { operation: 'parse_record', syncId: row.sync_id, errorCode: error instanceof Error ? error.name : 'UnknownError' });
    throw new Error('InboxPayloadParseError');
  }
  return {
    syncId: row.sync_id,
    sourcePlanId: row.source_plan_id,
    idempotencyKey: row.idempotency_key,
    payloadHash: row.payload_hash,
    payload,
    status: row.status,
    createdAt: row.created_at,
    ...(row.imported_at ? { importedAt: row.imported_at } : {}),
    ...(row.local_plan_id ? { localPlanId: row.local_plan_id } : {}),
    ...(row.saved_week_count !== null ? { savedWeekCount: row.saved_week_count } : {}),
  };
};

const findByKey = async (env: Env, idempotencyKey: string): Promise<InboxRow | null> =>
  env.SYNC_DB.prepare(
    `SELECT sync_id, source_plan_id, idempotency_key, payload_hash, payload_json, status, created_at, imported_at, local_plan_id, saved_week_count
     FROM chatgpt_plan_inbox WHERE idempotency_key = ?`,
  ).bind(idempotencyKey).first<InboxRow>();

const findBySyncId = async (env: Env, syncId: string): Promise<InboxRow | null> =>
  env.SYNC_DB.prepare(
    `SELECT sync_id, source_plan_id, idempotency_key, payload_hash, payload_json, status, created_at, imported_at, local_plan_id, saved_week_count
     FROM chatgpt_plan_inbox WHERE sync_id = ?`,
  ).bind(syncId).first<InboxRow>();

const isUniqueIdempotencyError = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed: chatgpt_plan_inbox\.idempotency_key/i.test(error.message);

export const hasIdempotencyPayloadConflict = (
  existing: Pick<InboxRow, 'payload_hash' | 'payload_json'>,
  payloadHash: string,
  payloadJson: string,
): boolean => existing.payload_hash !== payloadHash || existing.payload_json !== payloadJson;

chatgptPlanInboxRoutes.post('/lookup', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  const parsed = lookupSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid inbox lookup request' }, 400);
  try {
    const row = await findByKey(c.env, parsed.data.idempotencyKey);
    return c.json({ success: true, data: row ? rowToRecord(row) : null });
  } catch (error) { return inboxError('find_by_idempotency_key', error); }
});

chatgptPlanInboxRoutes.post('/', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  const parsed = recordSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid inbox create request' }, 400);

  let payloadJson: string;
  try {
    payloadJson = JSON.stringify(parsed.data.payload);
    if (!payloadJson) throw new Error('PayloadSerializationError');
  } catch (error) { return inboxError('serialize_payload', error, parsed.data.syncId); }

  try {
    await c.env.SYNC_DB.prepare(
      `INSERT INTO chatgpt_plan_inbox
        (sync_id, source_plan_id, idempotency_key, payload_hash, payload_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
    ).bind(
      parsed.data.syncId,
      parsed.data.sourcePlanId,
      parsed.data.idempotencyKey,
      parsed.data.payloadHash,
      payloadJson,
      parsed.data.createdAt,
    ).run();
    return c.json({ success: true, data: { record: parsed.data, created: true } }, 201);
  } catch (error) {
    if (!isUniqueIdempotencyError(error)) return inboxError('create_pending', error, parsed.data.syncId);
    try {
      const existing = await findByKey(c.env, parsed.data.idempotencyKey);
      if (!existing) return inboxError('recover_unique_conflict', error, parsed.data.syncId);
      if (hasIdempotencyPayloadConflict(existing, parsed.data.payloadHash, payloadJson)) {
        return c.json({ error: 'Idempotency key is already associated with a different payload' }, 409);
      }
      return c.json({ success: true, data: { record: rowToRecord(existing), created: false } });
    } catch (lookupError) { return inboxError('recover_unique_conflict', lookupError, parsed.data.syncId); }
  }
});

chatgptPlanInboxRoutes.get('/pending', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  try {
    const result = await c.env.SYNC_DB.prepare(
      `SELECT sync_id, source_plan_id, idempotency_key, payload_hash, payload_json, status, created_at, imported_at, local_plan_id, saved_week_count
       FROM chatgpt_plan_inbox WHERE status = 'pending' ORDER BY created_at ASC`,
    ).all<InboxRow>();
    return c.json({ success: true, data: result.results.map(rowToRecord) });
  } catch (error) { return inboxError('list_pending', error); }
});

chatgptPlanInboxRoutes.get('/:syncId', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  try {
    const row = await findBySyncId(c.env, c.req.param('syncId'));
    return c.json({ success: true, data: row ? rowToRecord(row) : null });
  } catch (error) { return inboxError('find_by_sync_id', error, c.req.param('syncId')); }
});

chatgptPlanInboxRoutes.post('/:syncId/ack', async (c) => {
  if (!await authorized(c.env, c.req.header('Authorization'))) return c.json({ error: 'Invalid recovery key' }, 401);
  const syncId = c.req.param('syncId');
  const parsed = ackSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Invalid inbox ack request' }, 400);
  try {
    const row = await findBySyncId(c.env, syncId);
    if (!row) return c.json({ error: 'Plan sync record was not found' }, 404);
    const record = rowToRecord(row);
    const weeks = (record.payload as { plan?: { weeks?: unknown[] } }).plan?.weeks;
    if (!Array.isArray(weeks) || parsed.data.savedWeekCount !== weeks.length) {
      return c.json({ error: 'savedWeekCount must equal the stored plan week count' }, 400);
    }
    if (record.status === 'imported') {
      if (record.localPlanId === parsed.data.localPlanId && record.savedWeekCount === parsed.data.savedWeekCount) {
        return c.json({ success: true, data: { record, idempotent: true } });
      }
      return c.json({ error: 'Plan sync record was already acknowledged with different import details' }, 409);
    }
    if (record.status !== 'pending') return c.json({ error: 'Plan sync record is not pending' }, 409);

    const result = await c.env.SYNC_DB.prepare(
      `UPDATE chatgpt_plan_inbox
       SET status = 'imported', imported_at = ?, local_plan_id = ?, saved_week_count = ?
       WHERE sync_id = ? AND status = 'pending'`,
    ).bind(parsed.data.importedAt, parsed.data.localPlanId, parsed.data.savedWeekCount, syncId).run();
    if ((result.meta.changes ?? 0) === 1) {
      const imported = await findBySyncId(c.env, syncId);
      if (!imported) return inboxError('read_imported_record', new Error('InboxRecordMissing'), syncId);
      return c.json({ success: true, data: { record: rowToRecord(imported), idempotent: false } });
    }

    const current = await findBySyncId(c.env, syncId);
    if (current?.status === 'imported') {
      const imported = rowToRecord(current);
      if (imported.localPlanId === parsed.data.localPlanId && imported.savedWeekCount === parsed.data.savedWeekCount) {
        return c.json({ success: true, data: { record: imported, idempotent: true } });
      }
    }
    return c.json({ error: 'Plan sync record was already acknowledged with different import details' }, 409);
  } catch (error) { return inboxError('acknowledge', error, syncId); }
});
