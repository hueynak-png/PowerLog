import {
  DurableStorageAckConflictError,
  DurableStorageRecordNotFoundError,
  DurableStorageUnavailableError,
  type ChatGPTPlanStorage,
  type PendingChatGPTPlanRecord,
} from '../chatgptPlanSync/contract';
import type { Env } from '../index';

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

export class D1InboxStorageError extends Error {
  constructor() { super('ChatGPT plan inbox storage is unavailable'); }
}

export class D1InboxIdempotencyConflictError extends Error {
  constructor() { super('Idempotency-Key is already associated with a different payload'); }
}

const selectColumns = `sync_id, source_plan_id, idempotency_key, payload_hash, payload_json, status, created_at, imported_at, local_plan_id, saved_week_count`;

const rowToRecord = (row: InboxRow): PendingChatGPTPlanRecord => {
  let payload: PendingChatGPTPlanRecord['payload'];
  try {
    payload = JSON.parse(row.payload_json) as PendingChatGPTPlanRecord['payload'];
  } catch {
    throw new D1InboxStorageError();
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

const isUniqueIdempotencyError = (error: unknown): boolean =>
  error instanceof Error && /UNIQUE constraint failed: chatgpt_plan_inbox\.idempotency_key/i.test(error.message);

export class D1ChatGPTPlanInboxStorage implements ChatGPTPlanStorage {
  constructor(private readonly db: Env['SYNC_DB']) {}

  async findByIdempotencyKey(idempotencyKey: string): Promise<PendingChatGPTPlanRecord | null> {
    try {
      const row = await this.db.prepare(
        `SELECT ${selectColumns} FROM chatgpt_plan_inbox WHERE idempotency_key = ?`,
      ).bind(idempotencyKey).first<InboxRow>();
      return row ? rowToRecord(row) : null;
    } catch (error) {
      if (error instanceof D1InboxStorageError) throw error;
      throw new D1InboxStorageError();
    }
  }

  async findBySyncId(syncId: string): Promise<PendingChatGPTPlanRecord | null> {
    try {
      const row = await this.db.prepare(
        `SELECT ${selectColumns} FROM chatgpt_plan_inbox WHERE sync_id = ?`,
      ).bind(syncId).first<InboxRow>();
      return row ? rowToRecord(row) : null;
    } catch (error) {
      if (error instanceof D1InboxStorageError) throw error;
      throw new D1InboxStorageError();
    }
  }

  async createIfAbsent(record: PendingChatGPTPlanRecord): Promise<{ record: PendingChatGPTPlanRecord; created: boolean }> {
    let payloadJson: string;
    try {
      payloadJson = JSON.stringify(record.payload);
      if (!payloadJson) throw new Error('PayloadSerializationError');
    } catch {
      throw new D1InboxStorageError();
    }

    try {
      await this.db.prepare(
        `INSERT INTO chatgpt_plan_inbox
          (sync_id, source_plan_id, idempotency_key, payload_hash, payload_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      ).bind(
        record.syncId,
        record.sourcePlanId,
        record.idempotencyKey,
        record.payloadHash,
        payloadJson,
        record.createdAt,
      ).run();
      return { record, created: true };
    } catch (error) {
      if (!isUniqueIdempotencyError(error)) throw new D1InboxStorageError();
      const existing = await this.findByIdempotencyKey(record.idempotencyKey);
      if (!existing) throw new D1InboxStorageError();
      if (existing.payloadHash !== record.payloadHash || JSON.stringify(existing.payload) !== payloadJson) {
        throw new D1InboxIdempotencyConflictError();
      }
      return { record: existing, created: false };
    }
  }

  async findPending(): Promise<PendingChatGPTPlanRecord[]> {
    try {
      const result = await this.db.prepare(
        `SELECT ${selectColumns} FROM chatgpt_plan_inbox WHERE status = 'pending' ORDER BY created_at ASC`,
      ).all<InboxRow>();
      return result.results.map(rowToRecord);
    } catch (error) {
      if (error instanceof D1InboxStorageError) throw error;
      throw new D1InboxStorageError();
    }
  }

  async update(record: PendingChatGPTPlanRecord): Promise<void> {
    if (record.status !== 'imported' || !record.importedAt || !record.localPlanId || !record.savedWeekCount) {
      throw new D1InboxStorageError();
    }
    try {
      const result = await this.db.prepare(
        `UPDATE chatgpt_plan_inbox
         SET status = 'imported', imported_at = ?, local_plan_id = ?, saved_week_count = ?
         WHERE sync_id = ? AND status = 'pending'`,
      ).bind(record.importedAt, record.localPlanId, record.savedWeekCount, record.syncId).run();
      if ((result.meta.changes ?? 0) === 1) return;
    } catch {
      throw new D1InboxStorageError();
    }

    const current = await this.findBySyncId(record.syncId);
    if (!current) throw new DurableStorageRecordNotFoundError();
    if (current.status === 'imported' && current.localPlanId === record.localPlanId && current.savedWeekCount === record.savedWeekCount) {
      return;
    }
    throw new DurableStorageAckConflictError();
  }
}

export const isD1InboxStorageError = (error: unknown): boolean =>
  error instanceof D1InboxStorageError;
