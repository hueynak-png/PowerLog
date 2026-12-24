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

const latestSnapshotForKey = async (env: Env, syncKeyId: string): Promise<SnapshotManifestRow | null> =>
  env.SYNC_DB.prepare(
    `SELECT id, sync_key_id, r2_key, created_at, size_bytes, sha256, schema_version, app_version, platform, client_id
     FROM snapshot_manifests
     WHERE sync_key_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
  ).bind(syncKeyId).first<SnapshotManifestRow>();

const toSnapshotMeta = (row: SnapshotManifestRow) => ({
  id: row.id,
  createdAt: row.created_at,
  sizeBytes: row.size_bytes,
  sha256: row.sha256,
  schemaVersion: row.schema_version,
  appVersion: row.app_version ?? undefined,
  platform: row.platform ?? undefined,
  clientId: row.client_id ?? undefined,
});

const snapshotDownloadResponse = (row: SnapshotManifestRow, body: ReadableStream | null): Response =>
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
    },
  });

const pruneOldSnapshots = async (
  env: Env,
  syncKeyId: string,
  keepCount = MAX_HISTORY_SNAPSHOTS,
): Promise<void> => {
  try {
    const result = await env.SYNC_DB.prepare(
      `SELECT id, r2_key FROM snapshot_manifests
       WHERE sync_key_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 100`,
    ).bind(syncKeyId).all<{ id: string; r2_key: string }>();

    const staleSnapshots = (result.results ?? []).slice(keepCount);
    for (const row of staleSnapshots) {
      await env.SYNC_SNAPSHOTS.delete(row.r2_key).catch(() => undefined);
      await env.SYNC_DB.prepare('DELETE FROM snapshot_manifests WHERE id = ? AND sync_key_id = ?')
        .bind(row.id, syncKeyId)
        .run()
        .catch(() => undefined);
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

  return jsonResponse({ success: true, data: (result.results ?? []).map(toSnapshotMeta) });
};

export const downloadLatestSnapshotForKey = async (env: Env, syncKeyId: string): Promise<Response> => {
  const latest = await latestSnapshotForKey(env, syncKeyId);
  if (!latest) return jsonResponse({ error: 'No snapshot found' }, 404);

  const object = await env.SYNC_SNAPSHOTS.get(latest.r2_key);
  if (!object) return jsonResponse({ error: 'Snapshot object missing' }, 404);

  return snapshotDownloadResponse(latest, object.body);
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

  return snapshotDownloadResponse(row, object.body);
};

export const uploadSnapshotForKey = async (
  env: Env,
  syncKeyId: string,
  snapshot: Uint8Array,
  rawHeaders: UploadSnapshotHeaders,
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

  if (expectedSha === 'none') {
    const existing = await latestSnapshotForKey(env, syncKeyId);
    if (existing) {
      return jsonResponse({
        error: 'Remote snapshot already exists',
        latestSnapshot: toSnapshotMeta(existing),
      }, 409);
    }
  } else if (expectedSha) {
    const existing = await latestSnapshotForKey(env, syncKeyId);
    if (!existing || existing.sha256.toLowerCase() !== expectedSha) {
      return jsonResponse({
        error: 'Remote snapshot has changed',
        latestSnapshot: existing ? toSnapshotMeta(existing) : null,
      }, 409);
    }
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
    },
  });

  let casResult: D1Result;
  try {
    if (expectedSha === 'none') {
      casResult = await env.SYNC_DB.prepare(
        'UPDATE sync_keys SET latest_sha256 = ?, last_used_at = ? WHERE id = ? AND latest_sha256 IS NULL',
      ).bind(actualHash, createdAt, syncKeyId).run();
    } else if (expectedSha) {
      casResult = await env.SYNC_DB.prepare(
        'UPDATE sync_keys SET latest_sha256 = ?, last_used_at = ? WHERE id = ? AND (latest_sha256 = ? OR latest_sha256 IS NULL)',
      ).bind(actualHash, createdAt, syncKeyId, expectedSha).run();
    } else {
      casResult = await env.SYNC_DB.prepare(
        'UPDATE sync_keys SET latest_sha256 = ?, last_used_at = ? WHERE id = ?',
      ).bind(actualHash, createdAt, syncKeyId).run();
    }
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
    await env.SYNC_DB.prepare('UPDATE sync_keys SET latest_sha256 = ? WHERE id = ?')
      .bind(previousLatestSha256, syncKeyId)
      .run()
      .catch(() => undefined);
    throw error;
  }

  await pruneOldSnapshots(env, syncKeyId);

  return jsonResponse({ success: true, data: toSnapshotMeta(inserted) }, 201);
};
