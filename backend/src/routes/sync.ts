import { z } from 'zod';

import type { Env } from '../index';
import { jsonResponse } from '../lib/webAuth';

export const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;
const MAX_HISTORY_SNAPSHOTS = 10;

const uploadHeadersSchema = z.object({
  schemaVersion: z.coerce.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  appVersion: z.string().max(64).optional(),
  platform: z.string().max(32).optional(),
  clientId: z.string().max(128).optional(),
});

export interface SyncKeyRow {
  id: string;
  key_hash: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  latest_sha256?: string | null;
}

interface SnapshotManifestRow {
  id: string;
  sync_key_id: string;
  r2_key: string;
  created_at: string;
  size_bytes: number;
  sha256: string;
  schema_version: number;
  app_version: string | null;
  platform: string | null;
  client_id: string | null;
}

export interface UploadSnapshotHeaders {
  schemaVersion?: string;
  sha256?: string;
  expectedSha256?: string;
  appVersion?: string;
  platform?: string;
  clientId?: string;
  deltaSeq?: string;
}

const textEncoder = new TextEncoder();

const toHex = (buffer: ArrayBuffer): string =>
  Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

const sha256Hex = async (input: string | Uint8Array | ArrayBuffer): Promise<string> => {
  const data = typeof input === 'string' ? textEncoder.encode(input) : input;
  return toHex(await crypto.subtle.digest('SHA-256', data as BufferSource));
};

const parseOptionalNonNegInt = (value?: string): number | undefined => {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

const resolveLatestDeltaSeq = async (env: Env, syncKeyId: string): Promise<number | undefined> => {
  try {
    const row = await env.SYNC_DB.prepare(
      'SELECT COALESCE(MAX(seq), 0) AS latest_seq FROM sync_delta_ops WHERE sync_key_id = ?',
    ).bind(syncKeyId).first<{ latest_seq: number }>();
    if (!row) return undefined;
    const latest = Number(row.latest_seq);
    return Number.isFinite(latest) ? latest : undefined;
  } catch {
    return undefined;
  }
};

const latestSnapshotForKey = async (env: Env, syncKeyId: string): Promise<SnapshotManifestRow | null> =>
  env.SYNC_DB.prepare(
    `SELECT id, sync_key_id, r2_key, created_at, size_bytes, sha256, schema_version, app_version, platform, client_id
     FROM snapshot_manifests
     WHERE sync_key_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
  ).bind(syncKeyId).first<SnapshotManifestRow>();

const toSnapshotMeta = (row: SnapshotManifestRow, deltaSeq?: number) => ({
  id: row.id,
  createdAt: row.created_at,
  sizeBytes: row.size_bytes,
  sha256: row.sha256,
  schemaVersion: row.schema_version,
  appVersion: row.app_version ?? undefined,
  platform: row.platform ?? undefined,
  clientId: row.client_id ?? undefined,
  ...(deltaSeq !== undefined ? { deltaSeq } : {}),
});

const snapshotDownloadResponse = (
  row: SnapshotManifestRow,
  body: ReadableStream | null,
  deltaSeq?: number,
): Response =>
  new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(row.size_bytes),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-PowerLog-Created-At': row.created_at,
      'X-PowerLog-Schema-Version': String(row.schema_version),
      'X-PowerLog-Snapshot-Id': row.id,
      'X-PowerLog-Snapshot-Sha256': row.sha256,
      ...(deltaSeq !== undefined
        ? { 'X-PowerLog-Snapshot-Delta-Seq': String(deltaSeq) }
        : {}),
    },
  });

const pruneOldSnapshots = async (
  env: Env,
  syncKeyId: string,
  keepCount = MAX_HISTORY_SNAPSHOTS,
): Promise<void> => {
  try {
    const syncKeyRow = await env.SYNC_DB.prepare(
      'SELECT latest_sha256 FROM sync_keys WHERE id = ? LIMIT 1',
    ).bind(syncKeyId).first<{ latest_sha256: string | null }>();
    const protectedSha256 = syncKeyRow?.latest_sha256?.toLowerCase() ?? null;

    const result = await env.SYNC_DB.prepare(
      `SELECT id, r2_key, sha256 FROM snapshot_manifests
       WHERE sync_key_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 100`,
    ).bind(syncKeyId).all<{ id: string; r2_key: string; sha256: string }>();

    const staleSnapshots = (result.results ?? [])
      .slice(keepCount)
      .filter((row) => !protectedSha256 || row.sha256.toLowerCase() !== protectedSha256);

    for (const row of staleSnapshots) {
      const deleted = await env.SYNC_DB.prepare(
        'DELETE FROM snapshot_manifests WHERE id = ? AND sync_key_id = ?',
      )
        .bind(row.id, syncKeyId)
        .run()
        .catch(() => null);
      if (deleted && (deleted.meta?.changes ?? 0) > 0) {
        await env.SYNC_SNAPSHOTS.delete(row.r2_key).catch(() => undefined);
      }
    }
  } catch {
    // best-effort cleanup
  }
};

export const getSyncStatusForKey = async (env: Env, syncKeyId: string): Promise<Response> => {
  const syncKey = await env.SYNC_DB.prepare(
    'SELECT id, created_at FROM sync_keys WHERE id = ? AND revoked_at IS NULL LIMIT 1',
  ).bind(syncKeyId).first<{ id: string; created_at: string }>();

  if (!syncKey) {
    return jsonResponse({ error: 'Sync key not found' }, 404);
  }

  const latest = await latestSnapshotForKey(env, syncKeyId);
  return jsonResponse({
    success: true,
    data: {
      syncId: syncKey.id,
      createdAt: syncKey.created_at,
      latestSnapshot: latest ? toSnapshotMeta(latest) : null,
    },
  });
};

export const getLatestSnapshotMetaForKey = async (env: Env, syncKeyId: string): Promise<Response> => {
  const latest = await latestSnapshotForKey(env, syncKeyId);
  return jsonResponse({ success: true, data: latest ? toSnapshotMeta(latest) : null });
};

export const listSnapshotsForKey = async (env: Env, syncKeyId: string): Promise<Response> => {
  const result = await env.SYNC_DB.prepare(
    `SELECT id, sync_key_id, r2_key, created_at, size_bytes, sha256, schema_version, app_version, platform, client_id
     FROM snapshot_manifests
     WHERE sync_key_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
  ).bind(syncKeyId, MAX_HISTORY_SNAPSHOTS).all<SnapshotManifestRow>();

  return jsonResponse({ success: true, data: (result.results ?? []).map((row) => toSnapshotMeta(row)) });
};

export const downloadLatestSnapshotForKey = async (env: Env, syncKeyId: string): Promise<Response> => {
  const latest = await latestSnapshotForKey(env, syncKeyId);
  if (!latest) return jsonResponse({ error: 'No snapshot found' }, 404);

  const object = await env.SYNC_SNAPSHOTS.get(latest.r2_key);
  if (!object) return jsonResponse({ error: 'Snapshot object missing' }, 404);

  const deltaSeq = parseOptionalNonNegInt(
    (object as { customMetadata?: Record<string, string> }).customMetadata?.deltaSeq,
  );
  return snapshotDownloadResponse(latest, object.body, deltaSeq);
};

export const downloadSnapshotByIdForKey = async (
  env: Env,
  syncKeyId: string,
  snapshotId: string,
): Promise<Response> => {
  if (!snapshotId || snapshotId.length === 0 || snapshotId.length > 128) {
    return jsonResponse({ error: 'Invalid snapshot id' }, 400);
  }

  const row = await env.SYNC_DB.prepare(
    `SELECT id, sync_key_id, r2_key, created_at, size_bytes, sha256, schema_version, app_version, platform, client_id
     FROM snapshot_manifests
     WHERE id = ? AND sync_key_id = ?
     LIMIT 1`,
  ).bind(snapshotId, syncKeyId).first<SnapshotManifestRow>();

  if (!row) return jsonResponse({ error: 'No snapshot found' }, 404);

  const object = await env.SYNC_SNAPSHOTS.get(row.r2_key);
  if (!object) return jsonResponse({ error: 'Snapshot object missing' }, 404);

  const deltaSeq = parseOptionalNonNegInt(
    (object as { customMetadata?: Record<string, string> }).customMetadata?.deltaSeq,
  );
  return snapshotDownloadResponse(row, object.body, deltaSeq);
};

export const uploadSnapshotForKey = async (
  env: Env,
  syncKeyId: string,
  snapshot: Uint8Array,
  rawHeaders: UploadSnapshotHeaders,
  executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void },
): Promise<Response> => {
  const parsedHeaders = uploadHeadersSchema.safeParse({
    schemaVersion: rawHeaders.schemaVersion,
    sha256: rawHeaders.sha256?.trim().toLowerCase(),
    appVersion: rawHeaders.appVersion,
    platform: rawHeaders.platform,
    clientId: rawHeaders.clientId,
  });

  if (!parsedHeaders.success) {
    return jsonResponse({ error: 'Invalid snapshot metadata', details: parsedHeaders.error.issues }, 400);
  }

  let expectedSha: string | undefined;
  if (rawHeaders.expectedSha256 !== undefined) {
    const normalizedExpected = rawHeaders.expectedSha256.trim().toLowerCase();
    if (normalizedExpected.length > 0) {
      if (normalizedExpected !== 'none' && !/^[a-f0-9]{64}$/.test(normalizedExpected)) {
        return jsonResponse({ error: 'Invalid X-PowerLog-Expected-Sha256 header' }, 400);
      }
      expectedSha = normalizedExpected;
    }
  }

  let headerDeltaSeq: number | undefined;
  if (rawHeaders.deltaSeq !== undefined) {
    headerDeltaSeq = parseOptionalNonNegInt(rawHeaders.deltaSeq);
    if (headerDeltaSeq === undefined) {
      return jsonResponse({ error: 'Invalid X-PowerLog-Delta-Seq header' }, 400);
    }
  }

  if (snapshot.byteLength === 0) {
    return jsonResponse({ error: 'Snapshot body is empty' }, 400);
  }
  if (snapshot.byteLength > MAX_SNAPSHOT_BYTES) {
    return jsonResponse({ error: 'Snapshot exceeds 10 MB limit' }, 413);
  }

  const actualHash = await sha256Hex(snapshot);
  if (actualHash !== parsedHeaders.data.sha256.toLowerCase()) {
    return jsonResponse({ error: 'Snapshot checksum mismatch' }, 400);
  }

  const existingSnapshot = await latestSnapshotForKey(env, syncKeyId);

  const snapshotDeltaSeq =
    headerDeltaSeq !== undefined
      ? headerDeltaSeq
      : await resolveLatestDeltaSeq(env, syncKeyId);

  if (expectedSha === 'none') {
    if (existingSnapshot) {
      return jsonResponse({
        error: 'Remote snapshot already exists',
        latestSnapshot: toSnapshotMeta(existingSnapshot),
      }, 409);
    }
  } else if (expectedSha) {
    if (!existingSnapshot || existingSnapshot.sha256.toLowerCase() !== expectedSha) {
      return jsonResponse({
        error: 'Remote snapshot has changed',
        latestSnapshot: existingSnapshot ? toSnapshotMeta(existingSnapshot) : null,
      }, 409);
    }
  }

  // Idempotent no-op when uploading byte-for-byte identical snapshot as latest
  if (
    expectedSha !== 'none' &&
    existingSnapshot &&
    existingSnapshot.sha256.toLowerCase() === actualHash
  ) {
    return jsonResponse(
      { success: true, data: toSnapshotMeta(existingSnapshot, snapshotDeltaSeq), deduplicated: true },
      201,
    );
  }

  const syncKeyRow = await env.SYNC_DB.prepare(
    'SELECT latest_sha256 FROM sync_keys WHERE id = ? AND revoked_at IS NULL LIMIT 1',
  ).bind(syncKeyId).first<{ latest_sha256: string | null }>();

  if (!syncKeyRow) {
    return jsonResponse({ error: 'Sync key not found' }, 404);
  }

  const previousLatestSha256 = syncKeyRow.latest_sha256 ?? null;
  const snapshotId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const r2Key = `snapshots/${syncKeyId}/${snapshotId}.sqlite`;

  await env.SYNC_SNAPSHOTS.put(r2Key, snapshot, {
    httpMetadata: { contentType: 'application/octet-stream' },
    customMetadata: {
      sha256: actualHash,
      schemaVersion: String(parsedHeaders.data.schemaVersion),
      createdAt,
      ...(snapshotDeltaSeq !== undefined ? { deltaSeq: String(snapshotDeltaSeq) } : {}),
    },
  });

  const inserted: SnapshotManifestRow = {
    id: snapshotId,
    sync_key_id: syncKeyId,
    r2_key: r2Key,
    created_at: createdAt,
    size_bytes: snapshot.byteLength,
    sha256: actualHash,
    schema_version: parsedHeaders.data.schemaVersion,
    app_version: parsedHeaders.data.appVersion ?? null,
    platform: parsedHeaders.data.platform ?? null,
    client_id: parsedHeaders.data.clientId ?? null,
  };

  const casUpdateStmt =
    expectedSha === 'none'
      ? env.SYNC_DB.prepare(
          'UPDATE sync_keys SET latest_sha256 = ?, last_used_at = ? WHERE id = ? AND latest_sha256 IS NULL',
        ).bind(actualHash, createdAt, syncKeyId)
      : expectedSha
        ? env.SYNC_DB.prepare(
            'UPDATE sync_keys SET latest_sha256 = ?, last_used_at = ? WHERE id = ? AND (latest_sha256 = ? OR latest_sha256 IS NULL)',
          ).bind(actualHash, createdAt, syncKeyId, expectedSha)
        : env.SYNC_DB.prepare(
            'UPDATE sync_keys SET latest_sha256 = ?, last_used_at = ? WHERE id = ?',
          ).bind(actualHash, createdAt, syncKeyId);

  const conditionalInsertStmt = env.SYNC_DB.prepare(
    `INSERT INTO snapshot_manifests
      (id, sync_key_id, r2_key, created_at, size_bytes, sha256, schema_version, app_version, platform, client_id)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT changes()) = 1`,
  ).bind(
    inserted.id,
    inserted.sync_key_id,
    inserted.r2_key,
    inserted.created_at,
    inserted.size_bytes,
    inserted.sha256,
    inserted.schema_version,
    inserted.app_version,
    inserted.platform,
    inserted.client_id,
  );

  const batchableDb = env.SYNC_DB as D1Database & {
    batch?: (stmts: D1PreparedStatement[]) => Promise<D1Result[]>;
  };

  if (typeof batchableDb.batch === 'function') {
    let batchResults: D1Result[];
    try {
      batchResults = await batchableDb.batch([casUpdateStmt, conditionalInsertStmt]);
    } catch (error) {
      await env.SYNC_SNAPSHOTS.delete(r2Key).catch(() => undefined);
      throw error;
    }

    const updateChanges = batchResults[0]?.meta?.changes ?? 0;
    const insertChanges = batchResults[1]?.meta?.changes ?? 0;
    if (updateChanges === 0 || insertChanges === 0) {
      await env.SYNC_SNAPSHOTS.delete(r2Key).catch(() => undefined);
      const latest = await latestSnapshotForKey(env, syncKeyId);
      return jsonResponse({
        error: 'Remote snapshot has changed',
        latestSnapshot: latest ? toSnapshotMeta(latest) : null,
      }, 409);
    }
  } else {
    let casResult: D1Result;
    try {
      casResult = await casUpdateStmt.run();
    } catch (error) {
      await env.SYNC_SNAPSHOTS.delete(r2Key).catch(() => undefined);
      throw error;
    }

    if ((casResult.meta?.changes ?? 0) === 0) {
      await env.SYNC_SNAPSHOTS.delete(r2Key).catch(() => undefined);
      const latest = await latestSnapshotForKey(env, syncKeyId);
      return jsonResponse({
        error: 'Remote snapshot has changed',
        latestSnapshot: latest ? toSnapshotMeta(latest) : null,
      }, 409);
    }

    try {
      await env.SYNC_DB.prepare(
        `INSERT INTO snapshot_manifests
          (id, sync_key_id, r2_key, created_at, size_bytes, sha256, schema_version, app_version, platform, client_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        inserted.id,
        inserted.sync_key_id,
        inserted.r2_key,
        inserted.created_at,
        inserted.size_bytes,
        inserted.sha256,
        inserted.schema_version,
        inserted.app_version,
        inserted.platform,
        inserted.client_id,
      ).run();
    } catch (error) {
      await env.SYNC_SNAPSHOTS.delete(r2Key).catch(() => undefined);
      await env.SYNC_DB.prepare(
        'UPDATE sync_keys SET latest_sha256 = ? WHERE id = ? AND latest_sha256 = ?',
      )
        .bind(previousLatestSha256, syncKeyId, actualHash)
        .run()
        .catch(() => undefined);
      throw error;
    }
  }

  if (executionCtx && typeof executionCtx.waitUntil === 'function') {
    try {
      executionCtx.waitUntil(pruneOldSnapshots(env, syncKeyId));
    } catch {
      await pruneOldSnapshots(env, syncKeyId);
    }
  } else {
    await pruneOldSnapshots(env, syncKeyId);
  }

  return jsonResponse({ success: true, data: toSnapshotMeta(inserted, snapshotDeltaSeq) }, 201);
};

// ---------------------------------------------------------------------------
// Row-Level Incremental Delta Sync (P2-4)
// ---------------------------------------------------------------------------

export const MAX_DELTA_BODY_BYTES = 1 * 1024 * 1024;
const MAX_DELTA_OPS_PER_PUSH = 500;
const MAX_DELTA_OPS_PER_PULL = 500;
const DEFAULT_DELTA_PULL_LIMIT = 200;
const MAX_DELTA_HISTORY_PER_KEY = 5000;
const MAX_DELTA_PAYLOAD_JSON_BYTES = 32 * 1024;

export const ALLOWED_DELTA_TABLES = [
  'profile',
  'athlete_coach_profile',
  'exercises',
  'workout_sessions',
  'workout_exercises',
  'workout_sets',
  'set_form_analyses',
  'bodyweight_entries',
  'nutrition_entries',
  'nutrition_presets',
  'nutrition_target_history',
  'maxes',
  'rest_days',
  'weekly_reviews',
  'program_day_reschedules',
] as const;

export type DeltaTableName = (typeof ALLOWED_DELTA_TABLES)[number];

const deltaOpSchema = z.object({
  id: z.string().min(1).max(128),
  tableName: z.enum(ALLOWED_DELTA_TABLES),
  rowId: z.string().min(1).max(128),
  opType: z.enum(['upsert', 'delete']),
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  updatedAt: z.string().min(1).max(64),
});

const deltaPushBodySchema = z.object({
  ops: z.array(deltaOpSchema).max(MAX_DELTA_OPS_PER_PUSH),
});

interface DeltaOpRow {
  seq: number;
  id: string;
  table_name: DeltaTableName;
  row_id: string;
  op_type: 'upsert' | 'delete';
  payload_json: string | null;
  updated_at: string;
  client_id: string | null;
  created_at: string;
}

const isMissingDeltaTableError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /no such table:\s*sync_delta_ops/i.test(message);
};

const pruneOldDeltaOps = async (env: Env, syncKeyId: string): Promise<void> => {
  try {
    const cutoff = await env.SYNC_DB.prepare(
      `SELECT seq FROM sync_delta_ops
       WHERE sync_key_id = ?
       ORDER BY seq DESC
       LIMIT 1 OFFSET ?`,
    ).bind(syncKeyId, MAX_DELTA_HISTORY_PER_KEY).first<{ seq: number }>();

    if (cutoff && Number.isFinite(cutoff.seq)) {
      await env.SYNC_DB.prepare(
        'DELETE FROM sync_delta_ops WHERE sync_key_id = ? AND seq <= ?',
      ).bind(syncKeyId, cutoff.seq).run();
    }
  } catch {
    // Best-effort pruning only.
  }
};

export const pushDeltaOpsForKey = async (
  env: Env,
  syncKeyId: string,
  rawBody: unknown,
  clientIdHeader?: string,
  executionCtx?: { waitUntil?: (promise: Promise<unknown>) => void },
): Promise<Response> => {
  const parsed = deltaPushBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: 'Invalid delta sync payload', details: parsed.error.issues },
      400,
    );
  }

  const syncKey = await env.SYNC_DB.prepare(
    'SELECT id FROM sync_keys WHERE id = ? AND revoked_at IS NULL LIMIT 1',
  ).bind(syncKeyId).first<{ id: string }>();

  if (!syncKey) {
    return jsonResponse({ error: 'Sync key not found' }, 404);
  }

  const clientId = clientIdHeader?.trim().slice(0, 128) || null;
  const nowIso = new Date().toISOString();
  const ops = parsed.data.ops;

  // Validate payload sizes before hitting D1.
  const serializedPayloads: Array<string | null> = [];
  for (const op of ops) {
    if (op.opType === 'delete') {
      serializedPayloads.push(null);
      continue;
    }
    if (!op.payload || typeof op.payload !== 'object') {
      return jsonResponse({ error: `Upsert op ${op.id} requires a payload object` }, 400);
    }
    const serialized = JSON.stringify(op.payload);
    if (textEncoder.encode(serialized).byteLength > MAX_DELTA_PAYLOAD_JSON_BYTES) {
      return jsonResponse({ error: `Delta op ${op.id} payload exceeds 32 KB limit` }, 413);
    }
    serializedPayloads.push(serialized);
  }

  try {
    if (ops.length > 0) {
      const statements = ops.map((op, index) =>
        env.SYNC_DB.prepare(
          `INSERT OR IGNORE INTO sync_delta_ops
             (id, sync_key_id, table_name, row_id, op_type, payload_json, updated_at, client_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          op.id,
          syncKeyId,
          op.tableName,
          op.rowId,
          op.opType,
          serializedPayloads[index],
          op.updatedAt,
          clientId,
          nowIso,
        ),
      );

      const batchableDb = env.SYNC_DB as D1Database & {
        batch?: (stmts: D1PreparedStatement[]) => Promise<unknown>;
      };
      if (typeof batchableDb.batch === 'function') {
        await batchableDb.batch(statements);
      } else {
        for (const stmt of statements) {
          await stmt.run();
        }
      }

      await env.SYNC_DB.prepare(
        'UPDATE sync_keys SET last_used_at = ? WHERE id = ?',
      ).bind(nowIso, syncKeyId).run().catch(() => undefined);
    }

    const latestRow = await env.SYNC_DB.prepare(
      'SELECT COALESCE(MAX(seq), 0) AS latest_seq FROM sync_delta_ops WHERE sync_key_id = ?',
    ).bind(syncKeyId).first<{ latest_seq: number }>();

    const latestSeq = Number(latestRow?.latest_seq ?? 0);

    const opSeqs: Record<string, number> = {};
    const OP_SEQ_QUERY_CHUNK_SIZE = 80;
    for (let offset = 0; offset < ops.length; offset += OP_SEQ_QUERY_CHUNK_SIZE) {
      const chunk = ops.slice(offset, offset + OP_SEQ_QUERY_CHUNK_SIZE);
      if (chunk.length === 0) continue;
      const placeholders = chunk.map(() => '?').join(', ');
      const seqRows = await env.SYNC_DB.prepare(
        `SELECT id, seq FROM sync_delta_ops WHERE sync_key_id = ? AND id IN (${placeholders})`,
      )
        .bind(syncKeyId, ...chunk.map((op) => op.id))
        .all<{ id: string; seq: number }>();
      for (const row of seqRows.results ?? []) {
        const seq = Number(row.seq);
        if (Number.isFinite(seq)) {
          opSeqs[row.id] = seq;
        }
      }
    }

    if (ops.length > 0) {
      if (executionCtx && typeof executionCtx.waitUntil === 'function') {
        try {
          executionCtx.waitUntil(pruneOldDeltaOps(env, syncKeyId));
        } catch {
          await pruneOldDeltaOps(env, syncKeyId);
        }
      } else {
        await pruneOldDeltaOps(env, syncKeyId);
      }
    }

    return jsonResponse(
      {
        success: true,
        data: {
          accepted: ops.length,
          latestSeq,
          opSeqs,
        },
      },
      200,
    );
  } catch (error) {
    if (isMissingDeltaTableError(error)) {
      return jsonResponse(
        { error: 'Delta sync migration is not initialized yet' },
        503,
      );
    }
    throw error;
  }
};

export const pullDeltaOpsForKey = async (
  env: Env,
  syncKeyId: string,
  rawSinceSeq?: string,
  rawLimit?: string,
): Promise<Response> => {
  const syncKey = await env.SYNC_DB.prepare(
    'SELECT id FROM sync_keys WHERE id = ? AND revoked_at IS NULL LIMIT 1',
  ).bind(syncKeyId).first<{ id: string }>();

  if (!syncKey) {
    return jsonResponse({ error: 'Sync key not found' }, 404);
  }

  const parsedSince = Number.parseInt(rawSinceSeq ?? '0', 10);
  const sinceSeq = Number.isFinite(parsedSince) && parsedSince > 0 ? parsedSince : 0;

  const parsedLimit = Number.parseInt(rawLimit ?? String(DEFAULT_DELTA_PULL_LIMIT), 10);
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(MAX_DELTA_OPS_PER_PULL, Math.max(1, parsedLimit))
    : DEFAULT_DELTA_PULL_LIMIT;

  try {
    const result = await env.SYNC_DB.prepare(
      `SELECT seq, id, table_name, row_id, op_type, payload_json, updated_at, client_id, created_at
       FROM sync_delta_ops
       WHERE sync_key_id = ? AND seq > ?
       ORDER BY seq ASC
       LIMIT ?`,
    ).bind(syncKeyId, sinceSeq, limit + 1).all<DeltaOpRow>();

    const allRows = result.results ?? [];
    const hasMore = allRows.length > limit;
    const pageRows = hasMore ? allRows.slice(0, limit) : allRows;

    const latestRow = await env.SYNC_DB.prepare(
      'SELECT COALESCE(MAX(seq), 0) AS latest_seq, MIN(seq) AS earliest_seq FROM sync_delta_ops WHERE sync_key_id = ?',
    ).bind(syncKeyId).first<{ latest_seq: number; earliest_seq: number | null }>();

    const latestSeq = Number(latestRow?.latest_seq ?? 0);
    const earliestSeq = latestRow?.earliest_seq != null ? Number(latestRow.earliest_seq) : null;
    const historyTruncated =
      sinceSeq > 0 && earliestSeq !== null && sinceSeq < earliestSeq - 1;
    const nextSeq = pageRows.length > 0 ? Number(pageRows[pageRows.length - 1].seq) : sinceSeq;

    const ops = pageRows.map((row) => {
      let payload: Record<string, unknown> | null = null;
      if (row.payload_json) {
        try {
          payload = JSON.parse(row.payload_json) as Record<string, unknown>;
        } catch {
          payload = null;
        }
      }
      return {
        seq: Number(row.seq),
        id: row.id,
        tableName: row.table_name,
        rowId: row.row_id,
        opType: row.op_type,
        payload,
        updatedAt: row.updated_at,
        clientId: row.client_id ?? undefined,
        createdAt: row.created_at,
      };
    });

    return jsonResponse(
      {
        success: true,
        data: {
          ops,
          nextSeq,
          latestSeq,
          hasMore,
          earliestSeq,
          historyTruncated,
        },
      },
      200,
    );
  } catch (error) {
    if (isMissingDeltaTableError(error)) {
      return jsonResponse(
        { error: 'Delta sync migration is not initialized yet' },
        503,
      );
    }
    throw error;
  }
};
