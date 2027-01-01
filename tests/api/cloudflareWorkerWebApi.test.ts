/** @jest-environment node */

import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { SqlJsStatic } from 'sql.js';

import app, { type Env } from '../../backend/src/index';
import {
  clearCloudflareAccessJwksCache,
  verifyCloudflareAccessRequest,
} from '../../backend/src/lib/cloudflareAccess';
import { SESSION_COOKIE_NAME } from '../../backend/src/lib/webAuth';
import {
  createAccessJwtAuthority,
  sha256Hex,
} from './_helpers/jwtFactory';
import {
  createMemoryD1FromSqlJs,
  createMemoryR2,
  createMockAssets,
  getTestSqlJs,
} from './_helpers/memoryD1';

const TEAM_DOMAIN = 'https://ironbase-team.cloudflareaccess.com';
const AUD_TAG = 'test-aud-tag-1234567890abcdef';
const ALLOWED_EMAIL = 'hueynak@gmail.com';
const KEY_ID = 'cf-access-key-1';

const encoder = new TextEncoder();

let sqlJs: SqlJsStatic;
let jwtAuthority: Awaited<ReturnType<typeof createAccessJwtAuthority>>;
let publicJwk: JsonWebKey & { kid: string };

const createMemoryD1 = (): D1Database =>
  createMemoryD1FromSqlJs(sqlJs, ['0001_cloud_sync_v1.sql', '0003_multi_user_isolation.sql']);

const signAccessJwt = (payloadOverrides: Record<string, unknown> = {}): Promise<string> =>
  jwtAuthority.signJwt(payloadOverrides);

const baseEnv = (extra: Partial<Env> = {}): Env =>
  ({
    ENVIRONMENT: 'production',
    GEMINI_API_KEY: 'gem-key',
    GEMINI_PRO_MODEL: 'gemini-2.5-pro',
    GEMINI_FLASH_MODEL: 'gemini-2.5-flash',
    CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    CF_ACCESS_AUD: AUD_TAG,
    CF_ACCESS_ALLOWED_EMAIL: ALLOWED_EMAIL,
    ASSETS: createMockAssets(),
    ...extra,
  }) as unknown as Env;

const uploadSnapshotRequest = async (
  env: Env,
  jwt: string,
  bytes: Uint8Array,
  extraHeaders: Record<string, string> = {},
): Promise<Response> => {
  const hash = await sha256Hex(bytes);
  return app.request(
    '/api/sync/snapshot/latest',
    {
      method: 'POST',
      headers: {
        'Cf-Access-Jwt-Assertion': jwt,
        'Content-Type': 'application/octet-stream',
        'X-PowerLog-Schema-Version': '3',
        'X-PowerLog-Snapshot-Sha256': hash,
        'X-PowerLog-Platform': 'web',
        'X-PowerLog-App-Version': '2.0.0',
        ...extraHeaders,
      },
      body: bytes as BodyInit,
    },
    env,
  );
};

describe('unified Cloudflare Worker with Cloudflare Access, Google AI Studio & Sheets Backup', () => {
  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    sqlJs = await getTestSqlJs();
    jwtAuthority = await createAccessJwtAuthority({
      teamDomain: TEAM_DOMAIN,
      aud: AUD_TAG,
      defaultEmail: ALLOWED_EMAIL,
      kid: KEY_ID,
    });
    publicJwk = jwtAuthority.publicJwk;
  });

  beforeEach(() => {
    clearCloudflareAccessJwksCache();
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch in test: ${url}`);
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('verifies Cloudflare Access RS256 JWT (header & cookie) for hueynak@gmail.com and disables password login', async () => {
    const env = baseEnv();

    const login = await app.request('/api/auth/login', { method: 'POST', body: '{}' }, env);
    expect(login.status).toBe(410);

    const anon = await app.request('/api/auth/session', {}, env);
    expect(anon.status).toBe(200);
    const anonJson = await anon.json();
    expect(anonJson).toEqual({
      authenticated: false,
      authMode: 'cloudflare-access',
      reason: 'missing_token',
    });
    expect(anonJson).not.toHaveProperty('allowedEmail');

    const validJwt = await signAccessJwt();

    const viaHeader = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(viaHeader.status).toBe(200);
    await expect(viaHeader.json()).resolves.toMatchObject({
      authenticated: true,
      userId: expect.any(String),
      email: ALLOWED_EMAIL,
      role: 'owner',
      authMode: 'cloudflare-access',
    });

    const viaCookie = await app.request(
      '/api/auth/session',
      { headers: { Cookie: `CF_Authorization=${validJwt}` } },
      env,
    );
    expect(viaCookie.status).toBe(200);
    await expect(viaCookie.json()).resolves.toMatchObject({
      authenticated: true,
      userId: expect.any(String),
      email: ALLOWED_EMAIL,
      role: 'owner',
      authMode: 'cloudflare-access',
    });

    const logout = await app.request('/api/auth/logout', { method: 'POST' }, env);
    expect(logout.status).toBe(200);
    await expect(logout.json()).resolves.toEqual({
      authenticated: false,
      authMode: 'cloudflare-access',
      logoutUrl: '/cdn-cgi/access/logout',
    });
    expect(logout.headers.get('set-cookie')).toContain(`${SESSION_COOKIE_NAME}=; Max-Age=0`);
  });

  it('rejects unauthorized emails, tampered JWTs, expired JWTs, and unconfigured Access fail-closed', async () => {
    const env = baseEnv();

    const wrongEmailJwt = await signAccessJwt({ email: 'stranger@gmail.com' });
    const forbiddenSession = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': wrongEmailJwt } },
      env,
    );
    await expect(forbiddenSession.json()).resolves.toMatchObject({
      authenticated: false,
      reason: 'forbidden_email',
    });

    const forbiddenApi = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': wrongEmailJwt } },
      env,
    );
    expect(forbiddenApi.status).toBe(403);

    const validJwt = await signAccessJwt();
    const tamperedJwt = `${validJwt.slice(0, -4)}AAAA`;
    const tampered = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': tamperedJwt } },
      env,
    );
    expect(tampered.status).toBe(401);

    const expiredJwt = await signAccessJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
    const expired = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': expiredJwt } },
      env,
    );
    expect(expired.status).toBe(401);

    const unconfiguredEnv = baseEnv({ CF_ACCESS_AUD: undefined });
    const unconfigured = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      unconfiguredEnv,
    );
    expect(unconfigured.status).toBe(401);
  });

  it('exposes /api/ai/status and /api/backup/sheets/status behind Cloudflare Access and removes ChatGPT routes', async () => {
    const env = baseEnv();

    const unauthStatus = await app.request('/api/ai/status', {}, env);
    expect(unauthStatus.status).toBe(401);

    const validJwt = await signAccessJwt();

    const aiStatus = await app.request(
      '/api/ai/status',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(aiStatus.status).toBe(200);
    await expect(aiStatus.json()).resolves.toEqual({
      configured: true,
      provider: 'google-ai-studio',
      proModel: 'gemini-2.5-pro',
      flashModel: 'gemini-2.5-flash',
      quota: {
        perMinuteLimit: 5,
        proLimit: 20,
        flashLimit: 60,
        proUsed: 0,
        flashUsed: 0,
      },
    });

    const sheetsStatus = await app.request(
      '/api/backup/sheets/status',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(sheetsStatus.status).toBe(200);
    await expect(sheetsStatus.json()).resolves.toEqual({ configured: false });

    const removedChatgpt = await app.request(
      '/api/sync/chatgpt/plans/pending',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(removedChatgpt.status).toBe(404);
  });

  it('routes weekly-review and generate-plan through GEMINI_API_KEY (Pro -> Flash fallback) and proxies Google Sheets webhook', async () => {
    const jwt = await signAccessJwt();
    const envNoKey = baseEnv({ GEMINI_API_KEY: '' });

    const weekly = await app.request(
      '/api/ai/weekly-review',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessions: [],
          bodyweightEntries: [],
        }),
      },
      envNoKey,
    );
    expect(weekly.status).toBe(503);
    await expect(weekly.json()).resolves.toEqual({
      error: 'Google AI Studio (GEMINI_API_KEY) is not configured',
    });

    const geminiCalls: string[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls.push(url);
        expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('gem-key');
        if (url.includes('gemini-2.5-pro')) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 'ok', highlights: [], suggestions: [] }) }] } }],
            modelVersion: 'gemini-2.5-flash',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://script.google.com/macros/s/test-deploy/exec') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        expect(body.token).toBe('sheet-secret');
        return new Response(JSON.stringify({ ok: true, rowsWritten: 12 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch in test: ${url}`);
    }) as unknown as typeof fetch;

    const fallbackWeekly = await app.request(
      '/api/ai/weekly-review',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessions: [], bodyweightEntries: [] }),
      },
      baseEnv(),
    );
    expect(fallbackWeekly.status).toBe(200);
    await expect(fallbackWeekly.json()).resolves.toMatchObject({
      success: true,
      model: 'gemini-2.5-flash',
    });
    expect(geminiCalls).toHaveLength(2);
    expect(geminiCalls[0]).toContain('gemini-2.5-pro:generateContent');
    expect(geminiCalls[1]).toContain('gemini-2.5-flash:generateContent');

    const sheetsSync = await app.request(
      '/api/backup/sheets',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ exportedAt: '2026-12-22T00:00:00Z', config: {}, workoutRows: [] }),
      },
      baseEnv({
        GOOGLE_SHEETS_WEBHOOK_URL: 'https://script.google.com/macros/s/test-deploy/exec',
        GOOGLE_SHEETS_WEBHOOK_TOKEN: 'sheet-secret',
      }),
    );
    expect(sheetsSync.status).toBe(200);
    await expect(sheetsSync.json()).resolves.toMatchObject({
      success: true,
      rowsWritten: 12,
    });

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('<!DOCTYPE html><html><title>Google Accounts</title></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }) as unknown as typeof fetch;

    const htmlRejected = await app.request(
      '/api/backup/sheets',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ exportedAt: '2026-12-22T00:00:00Z', config: {}, workoutRows: [] }),
      },
      baseEnv({
        GOOGLE_SHEETS_WEBHOOK_URL: 'https://script.google.com/macros/s/test-deploy/exec',
        GOOGLE_SHEETS_WEBHOOK_TOKEN: 'sheet-secret',
      }),
    );
    expect(htmlRejected.status).toBe(502);
    await expect(htmlRejected.json()).resolves.toMatchObject({
      error: expect.stringContaining('所有人'),
    });
  });

  it('serves static assets, SPA fallback for dynamic routes, and 404 JSON for unknown /api/*', async () => {
    const env = baseEnv();

    const root = await app.request('/', {}, env);
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('IronBase SPA');

    const health = await app.request('/api/health', {}, env);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: 'ok', service: 'powerlog-backend' });

    const unknownApi = await app.request('/api/does-not-exist', {}, env);
    expect(unknownApi.status).toBe(404);
    await expect(unknownApi.json()).resolves.toEqual({ error: 'Not found' });

    const dynamicRoute = await app.request('/workout/session-123/summary', {}, env);
    expect(dynamicRoute.status).toBe(200);
    expect(await dynamicRoute.text()).toContain('IronBase SPA');

    const missingAsset = await app.request('/_expo/static/missing-chunk.js', {}, env);
    expect(missingAsset.status).toBe(404);
  });

  it('isolates cloud sync storage (D1 + R2) across owner and colleagues and removes public /sync/create', async () => {
    const db = createMemoryD1();
    const { bucket, objects } = createMemoryR2();
    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: `${ALLOWED_EMAIL},alice@example.com,bob@example.com`,
    });

    const publicCreate = await app.request('/sync/create', { method: 'POST', body: '{}' }, env);
    expect(publicCreate.status).toBe(404);

    const ownerJwt = await signAccessJwt({ email: ALLOWED_EMAIL });
    const aliceJwt = await signAccessJwt({ email: 'Alice@Example.com' });
    const bobJwt = await signAccessJwt({ email: 'bob@example.com' });

    const [ownerSession, aliceSession, bobSession] = await Promise.all([
      app.request('/api/auth/session', { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } }, env),
      app.request('/api/auth/session', { headers: { 'Cf-Access-Jwt-Assertion': aliceJwt } }, env),
      app.request('/api/auth/session', { headers: { 'Cf-Access-Jwt-Assertion': bobJwt } }, env),
    ]);

    const ownerBody = (await ownerSession.json()) as { userId: string; role: string; email: string };
    const aliceBody = (await aliceSession.json()) as { userId: string; role: string; email: string };
    const bobBody = (await bobSession.json()) as { userId: string; role: string; email: string };

    expect(ownerBody.role).toBe('owner');
    expect(aliceBody.role).toBe('member');
    expect(aliceBody.email).toBe('alice@example.com');
    expect(bobBody.role).toBe('member');
    expect(new Set([ownerBody.userId, aliceBody.userId, bobBody.userId]).size).toBe(3);

    const [ownerStatus, aliceStatus, bobStatus] = await Promise.all([
      app.request('/api/sync/status', { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } }, env),
      app.request('/api/sync/status', { headers: { 'Cf-Access-Jwt-Assertion': aliceJwt } }, env),
      app.request('/api/sync/status', { headers: { 'Cf-Access-Jwt-Assertion': bobJwt } }, env),
    ]);

    const ownerSyncId = ((await ownerStatus.json()) as { data: { syncId: string } }).data.syncId;
    const aliceSyncId = ((await aliceStatus.json()) as { data: { syncId: string } }).data.syncId;
    const bobSyncId = ((await bobStatus.json()) as { data: { syncId: string } }).data.syncId;
    expect(new Set([ownerSyncId, aliceSyncId, bobSyncId]).size).toBe(3);

    const ownerBytes = encoder.encode('owner-sqlite-v1');
    const aliceBytes = encoder.encode('alice-sqlite-v1');
    const bobBytes = encoder.encode('bob-sqlite-v1');

    const ownerUp = await uploadSnapshotRequest(env, ownerJwt, ownerBytes);
    const aliceUp = await uploadSnapshotRequest(env, aliceJwt, aliceBytes);
    const bobUp = await uploadSnapshotRequest(env, bobJwt, bobBytes);
    expect(ownerUp.status).toBe(201);
    expect(aliceUp.status).toBe(201);
    expect(bobUp.status).toBe(201);

    const ownerSnapId = ((await ownerUp.json()) as { data: { id: string } }).data.id;
    const aliceSnapId = ((await aliceUp.json()) as { data: { id: string } }).data.id;
    const bobSnapId = ((await bobUp.json()) as { data: { id: string } }).data.id;

    expect(objects.has(`snapshots/${ownerSyncId}/${ownerSnapId}.sqlite`)).toBe(true);
    expect(objects.has(`snapshots/${aliceSyncId}/${aliceSnapId}.sqlite`)).toBe(true);
    expect(objects.has(`snapshots/${bobSyncId}/${bobSnapId}.sqlite`)).toBe(true);

    const aliceList = await app.request(
      '/api/sync/snapshots',
      { headers: { 'Cf-Access-Jwt-Assertion': aliceJwt } },
      env,
    );
    expect(aliceList.status).toBe(200);
    const aliceListJson = (await aliceList.json()) as { data: Array<{ id: string }> };
    expect(aliceListJson.data.map((item) => item.id)).toEqual([aliceSnapId]);

    const aliceLatest = await app.request(
      '/api/sync/snapshot/latest/download',
      { headers: { 'Cf-Access-Jwt-Assertion': aliceJwt } },
      env,
    );
    expect(aliceLatest.status).toBe(200);
    expect(await aliceLatest.text()).toBe('alice-sqlite-v1');

    const aliceTriesOwner = await app.request(
      `/api/sync/snapshots/${ownerSnapId}/download`,
      { headers: { 'Cf-Access-Jwt-Assertion': aliceJwt } },
      env,
    );
    expect(aliceTriesOwner.status).toBe(404);

    const aliceTriesBob = await app.request(
      `/api/sync/snapshots/${bobSnapId}/download`,
      { headers: { 'Cf-Access-Jwt-Assertion': aliceJwt } },
      env,
    );
    expect(aliceTriesBob.status).toBe(404);

    // Uploading again as Alice leaves Owner and Bob snapshots untouched
    const aliceBytes2 = encoder.encode('alice-sqlite-v2');
    const aliceUp2 = await uploadSnapshotRequest(env, aliceJwt, aliceBytes2);
    expect(aliceUp2.status).toBe(201);

    const ownerLatest = await app.request(
      '/api/sync/snapshot/latest/download',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } },
      env,
    );
    expect(await ownerLatest.text()).toBe('owner-sqlite-v1');
    const bobLatest = await app.request(
      '/api/sync/snapshot/latest/download',
      { headers: { 'Cf-Access-Jwt-Assertion': bobJwt } },
      env,
    );
    expect(await bobLatest.text()).toBe('bob-sqlite-v1');
  });

  it('seamlessly migrates legacy owner sync_keys and retains existing snapshots', async () => {
    const db = createMemoryD1();
    const { bucket } = createMemoryR2();
    const legacyRecoveryKey = 'PL-LEGACY-OWNER-KEY-0001';
    const legacyKeyHash = await sha256Hex(legacyRecoveryKey);
    const legacySyncKeyId = 'legacy-owner-sync-key-1';
    const legacyBytes = encoder.encode('legacy-owner-sqlite-data');
    const legacySha = await sha256Hex(legacyBytes);
    const legacySnapId = 'legacy-snap-1';
    const legacyR2Key = `snapshots/${legacySyncKeyId}/${legacySnapId}.sqlite`;

    await db.prepare('INSERT INTO sync_keys (id, key_hash, created_at) VALUES (?, ?, ?)')
      .bind(legacySyncKeyId, legacyKeyHash, '2026-01-01T00:00:00.000Z')
      .run();
    await db.prepare(
      `INSERT INTO snapshot_manifests
        (id, sync_key_id, r2_key, created_at, size_bytes, sha256, schema_version)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(legacySnapId, legacySyncKeyId, legacyR2Key, '2026-01-02T00:00:00.000Z', legacyBytes.byteLength, legacySha, 3)
      .run();
    await bucket.put(legacyR2Key, legacyBytes);

    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: `${ALLOWED_EMAIL},colleague@example.com`,
      IRONBASE_SYNC_RECOVERY_KEY: legacyRecoveryKey,
    });

    const ownerJwt = await signAccessJwt({ email: ALLOWED_EMAIL });
    const statusRes = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } },
      env,
    );
    expect(statusRes.status).toBe(200);
    await expect(statusRes.json()).resolves.toMatchObject({
      success: true,
      data: {
        syncId: legacySyncKeyId,
        latestSnapshot: {
          id: legacySnapId,
          sha256: legacySha,
        },
      },
    });

    const downloadRes = await app.request(
      '/api/sync/snapshot/latest/download',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } },
      env,
    );
    expect(downloadRes.status).toBe(200);
    expect(await downloadRes.text()).toBe('legacy-owner-sqlite-data');

    // Subsequent CAS upload referencing legacySha succeeds even though latest_sha256 started NULL
    const nextBytes = encoder.encode('owner-sqlite-after-migration');
    const casUpload = await uploadSnapshotRequest(env, ownerJwt, nextBytes, {
      'X-PowerLog-Expected-Sha256': legacySha,
    });
    expect(casUpload.status).toBe(201);
  });

  it('enforces optimistic lock CAS headers, rejects invalid headers, and allows force-overwrite when omitted', async () => {
    const db = createMemoryD1();
    const { bucket } = createMemoryR2();
    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
    });
    const jwt = await signAccessJwt();

    const v1 = encoder.encode('snapshot-v1');
    const v1Sha = await sha256Hex(v1);

    // First upload with expected = 'none' succeeds
    const first = await uploadSnapshotRequest(env, jwt, v1, {
      'X-PowerLog-Expected-Sha256': 'none',
    });
    expect(first.status).toBe(201);

    // Second upload with expected = 'none' fails with 409 and returns latestSnapshot
    const v2 = encoder.encode('snapshot-v2');
    const v2Sha = await sha256Hex(v2);
    const conflictNone = await uploadSnapshotRequest(env, jwt, v2, {
      'X-PowerLog-Expected-Sha256': 'none',
    });
    expect(conflictNone.status).toBe(409);
    await expect(conflictNone.json()).resolves.toMatchObject({
      latestSnapshot: { sha256: v1Sha },
    });

    // Stale 64-hex expectedSha fails with 409
    const staleSha = 'a'.repeat(64);
    const conflictStale = await uploadSnapshotRequest(env, jwt, v2, {
      'X-PowerLog-Expected-Sha256': staleSha,
    });
    expect(conflictStale.status).toBe(409);
    await expect(conflictStale.json()).resolves.toMatchObject({
      latestSnapshot: { sha256: v1Sha },
    });

    // Invalid expectedSha header returns 400
    const invalidExpected = await uploadSnapshotRequest(env, jwt, v2, {
      'X-PowerLog-Expected-Sha256': 'not-a-sha',
    });
    expect(invalidExpected.status).toBe(400);

    // Matching 64-hex expectedSha succeeds
    const casSuccess = await uploadSnapshotRequest(env, jwt, v2, {
      'X-PowerLog-Expected-Sha256': v1Sha,
    });
    expect(casSuccess.status).toBe(201);

    // Omitting X-PowerLog-Expected-Sha256 force-overwrites
    const v3 = encoder.encode('snapshot-v3');
    const forceOverwrite = await uploadSnapshotRequest(env, jwt, v3);
    expect(forceOverwrite.status).toBe(201);
    await expect(forceOverwrite.json()).resolves.toMatchObject({
      success: true,
      data: { sha256: await sha256Hex(v3) },
    });
    expect(v2Sha).not.toBe(v1Sha);
  });

  it('restricts Google Sheets backup to owner and hides configuration from members', async () => {
    const db = createMemoryD1();
    const { bucket } = createMemoryR2();
    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: `${ALLOWED_EMAIL},colleague@example.com`,
      GOOGLE_SHEETS_WEBHOOK_URL: 'https://script.google.com/macros/s/test-deploy/exec',
      GOOGLE_SHEETS_WEBHOOK_TOKEN: 'sheet-secret',
    });

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://script.google.com/macros/s/test-deploy/exec') {
        return new Response(JSON.stringify({ ok: true, rowsWritten: 5 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const ownerJwt = await signAccessJwt({ email: ALLOWED_EMAIL });
    const memberJwt = await signAccessJwt({ email: 'colleague@example.com' });

    const ownerStatus = await app.request(
      '/api/backup/sheets/status',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } },
      env,
    );
    expect(ownerStatus.status).toBe(200);
    await expect(ownerStatus.json()).resolves.toEqual({ configured: true });

    const ownerPost = await app.request(
      '/api/backup/sheets',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({ workoutRows: [] }),
      },
      env,
    );
    expect(ownerPost.status).toBe(200);

    const memberStatus = await app.request(
      '/api/backup/sheets/status',
      { headers: { 'Cf-Access-Jwt-Assertion': memberJwt } },
      env,
    );
    expect(memberStatus.status).toBe(200);
    await expect(memberStatus.json()).resolves.toEqual({ configured: false, ownerOnly: true });

    const memberPost = await app.request(
      '/api/backup/sheets',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': memberJwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({ workoutRows: [] }),
      },
      env,
    );
    expect(memberPost.status).toBe(403);
    await expect(memberPost.json()).resolves.toEqual({
      error: 'Google Sheets backup is restricted to the workspace owner',
    });
  });

  it('enforces per-user AI rate limits & daily quotas and stops fallback immediately on Gemini 400', async () => {
    const db = createMemoryD1();
    const { bucket } = createMemoryR2();

    const geminiCalls: string[] = [];
    let geminiStatusToReturn = 200;

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls.push(url);
        if (geminiStatusToReturn !== 200) {
          return new Response('bad request', { status: geminiStatusToReturn });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ tags: ['高蛋白'] }) }] } }],
            modelVersion: 'gemini-2.5-flash',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const rateEnv = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: `${ALLOWED_EMAIL},alice@example.com`,
      AI_RATE_LIMIT_PER_MIN: '2',
      AI_DAILY_FLASH_LIMIT: '10',
      AI_DAILY_PRO_LIMIT: '5',
    });

    const ownerJwt = await signAccessJwt({ email: ALLOWED_EMAIL });
    const aliceJwt = await signAccessJwt({ email: 'alice@example.com' });

    const callNutritionTags = (jwt: string, env: Env) =>
      app.request(
        '/api/ai/nutrition-tags',
        {
          method: 'POST',
          headers: { 'Cf-Access-Jwt-Assertion': jwt, 'Content-Type': 'application/json' },
          body: JSON.stringify({ notes: 'chicken and rice', statusTags: [] }),
        },
        env,
      );

    expect((await callNutritionTags(ownerJwt, rateEnv)).status).toBe(200);
    expect((await callNutritionTags(ownerJwt, rateEnv)).status).toBe(200);

    const rateLimited = await callNutritionTags(ownerJwt, rateEnv);
    expect(rateLimited.status).toBe(429);
    expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    await expect(rateLimited.json()).resolves.toMatchObject({
      reason: 'rate_limit',
      retryAfterSeconds: expect.any(Number),
    });

    // Alice still has her own independent rate limit
    expect((await callNutritionTags(aliceJwt, rateEnv)).status).toBe(200);

    // Daily quota check with higher per-minute limit
    const dailyDb = createMemoryD1();
    const dailyEnv = baseEnv({
      SYNC_DB: dailyDb,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: `${ALLOWED_EMAIL},alice@example.com`,
      AI_RATE_LIMIT_PER_MIN: '20',
      AI_DAILY_FLASH_LIMIT: '2',
      AI_DAILY_PRO_LIMIT: '1',
    });

    expect((await callNutritionTags(ownerJwt, dailyEnv)).status).toBe(200);
    expect((await callNutritionTags(ownerJwt, dailyEnv)).status).toBe(200);

    const dailyLimited = await callNutritionTags(ownerJwt, dailyEnv);
    expect(dailyLimited.status).toBe(429);
    expect(Number(dailyLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    await expect(dailyLimited.json()).resolves.toMatchObject({
      reason: 'daily_quota',
      retryAfterSeconds: expect.any(Number),
    });

    const ownerAiStatus = await app.request(
      '/api/ai/status',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } },
      dailyEnv,
    );
    await expect(ownerAiStatus.json()).resolves.toMatchObject({
      quota: {
        perMinuteLimit: 20,
        proLimit: 1,
        flashLimit: 2,
        proUsed: 0,
        flashUsed: 2,
      },
    });

    // Alice is unaffected by owner's daily quota
    expect((await callNutritionTags(aliceJwt, dailyEnv)).status).toBe(200);

    // Gemini 400 does not cascade fallbacks
    geminiCalls.length = 0;
    geminiStatusToReturn = 400;
    const badRequestResp = await callNutritionTags(aliceJwt, dailyEnv);
    expect(badRequestResp.status).toBe(502);
    expect(geminiCalls).toHaveLength(1);
  });

  it('supports multimodal photo input on /api/ai/nutrition-parse and rejects empty payloads', async () => {
    const db = createMemoryD1();
    const { bucket } = createMemoryR2();
    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: ALLOWED_EMAIL,
    });

    const ownerJwt = await signAccessJwt({ email: ALLOWED_EMAIL });

    let capturedBody: Record<string, unknown> | undefined;

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        items: [
                          {
                            nameZh: '即食鸡胸肉',
                            nameEn: 'Chicken breast',
                            serving: '150g',
                            quantity: 1,
                            unitCalories: 200,
                            unitProtein: 38,
                            unitCarbs: 2,
                            unitFat: 3,
                          },
                        ],
                        suggestedTags: ['high_protein'],
                      }),
                    },
                  ],
                },
              },
            ],
            modelVersion: 'gemini-2.5-flash',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch in test: ${url}`);
    }) as unknown as typeof fetch;

    // Empty payload is rejected before touching Gemini
    const emptyRes = await app.request(
      '/api/ai/nutrition-parse',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      env,
    );
    expect(emptyRes.status).toBe(400);
    expect(capturedBody).toBeUndefined();

    // Multimodal photo + text payload
    const multimodalRes = await app.request(
      '/api/ai/nutrition-parse',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          imageMimeType: 'image/jpeg',
          text: '吃了整袋',
        }),
      },
      env,
    );
    expect(multimodalRes.status).toBe(200);

    const multimodalJson = (await multimodalRes.json()) as {
      data: {
        items: Array<{ nameZh: string; nameEn: string }>;
        suggestedTags: string[];
      };
    };
    expect(multimodalJson.data.items[0].nameZh).toBe('即食鸡胸肉');
    expect(multimodalJson.data.suggestedTags).toContain('high_protein');

    expect(capturedBody).toBeDefined();
    const body = capturedBody as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    const parts = body.contents[0].parts;

    expect(parts).toContainEqual({
      inlineData: { mimeType: 'image/jpeg', data: '/9j/4AAQSkZJRg==' },
    });
    expect(
      parts.some((part) => typeof part.text === 'string' && part.text.includes('吃了整袋')),
    ).toBe(true);
    expect(
      parts.some(
        (part) =>
          typeof part.text === 'string' && part.text.includes('data:image/jpeg;base64,'),
      ),
    ).toBe(false);
  });

  it('allows any verified Cloudflare Access email with wildcard CF_ACCESS_ALLOWED_EMAIL while preserving owner, tamper, and fail-closed checks', async () => {
    const env = baseEnv({
      CF_ACCESS_ALLOWED_EMAIL: '*',
      ADMIN_EMAIL: ALLOWED_EMAIL,
    });

    const memberEmail = 'macy.huang@carloha.com.cn';
    const memberJwt = await signAccessJwt({ email: memberEmail });
    const memberSession = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': memberJwt } },
      env,
    );
    await expect(memberSession.json()).resolves.toMatchObject({
      authenticated: true,
      email: memberEmail,
      role: 'member',
    });

    const ownerJwt = await signAccessJwt();
    const ownerSession = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } },
      env,
    );
    await expect(ownerSession.json()).resolves.toMatchObject({
      authenticated: true,
      email: ALLOWED_EMAIL,
      role: 'owner',
    });

    const [header, payload, signature] = memberJwt.split('.');
    const tamperedJwt = `${header}.${payload}.${signature.charAt(0) === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    const tamperedSession = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': tamperedJwt } },
      env,
    );
    await expect(tamperedSession.json()).resolves.toMatchObject({
      authenticated: false,
      reason: 'invalid_token',
    });

    const unconfiguredEnv = baseEnv({ CF_ACCESS_ALLOWED_EMAIL: '' });
    const unconfiguredSession = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': memberJwt } },
      unconfiguredEnv,
    );
    await expect(unconfiguredSession.json()).resolves.toMatchObject({
      authenticated: false,
      reason: 'not_configured',
    });

    const localDevEnv = baseEnv({
      ENVIRONMENT: 'development',
      LOCAL_DEV_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: '*',
      ADMIN_EMAIL: ALLOWED_EMAIL,
    });
    const localDevSession = await app.request(
      'http://localhost:8787/api/auth/session',
      undefined,
      localDevEnv,
    );
    await expect(localDevSession.json()).resolves.toMatchObject({
      authenticated: true,
      email: ALLOWED_EMAIL,
      role: 'owner',
    });
  });

  it('serves /api/ai/nutrition-coach and /api/ai/fatigue-adjustment and rejects invalid JSON before consuming AI quota', async () => {
    const db = createMemoryD1();
    const { bucket } = createMemoryR2();
    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: ALLOWED_EMAIL,
      AI_RATE_LIMIT_PER_MIN: '10',
      AI_DAILY_FLASH_LIMIT: '10',
    });

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        if (url.includes('nutrition-coach')) {
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: JSON.stringify({ status: 'on_track', diagnosis: 'ok', adjustments: [] }) }] } }],
              modelVersion: 'gemini-2.5-flash',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    status: 'on_track',
                    diagnosis: 'ok',
                    headline: 'ok',
                    adjustments: [],
                    summary: { overallReadiness: 'normal', setsAdjusted: 0, averageAdjustment: 0 },
                  }),
                }],
              },
            }],
            modelVersion: 'gemini-2.5-flash',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const ownerJwt = await signAccessJwt({ email: ALLOWED_EMAIL });

    // Malformed JSON and non-object JSON must return 400 without consuming quota
    const badJsonRes = await app.request(
      '/api/ai/nutrition-tags',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'Content-Type': 'application/json' },
        body: '{not-valid-json',
      },
      env,
    );
    expect(badJsonRes.status).toBe(400);

    const arrayJsonRes = await app.request(
      '/api/ai/nutrition-tags',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'Content-Type': 'application/json' },
        body: '[]',
      },
      env,
    );
    expect(arrayJsonRes.status).toBe(400);

    const statusBefore = await app.request(
      '/api/ai/status',
      { headers: { 'Cf-Access-Jwt-Assertion': ownerJwt } },
      env,
    );
    await expect(statusBefore.json()).resolves.toMatchObject({
      quota: { flashUsed: 0, proUsed: 0 },
    });

    const coachRes = await app.request(
      '/api/ai/nutrition-coach',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: '2026-12-31',
          goal: 'maintain',
          dayType: 'training',
          cyclingMode: 'training_rest',
          rolloverMode: 'gentle_weekly',
          todayTotals: { calories: 1800, protein: 140, carbs: 200, fat: 50 },
          todayTargets: { calories: 2500, protein: 160, carbs: 300, fat: 70, fatFloor: 50, fatSoftCap: 90 },
          breakdown: {
            baseAvgCalories: 2400,
            dayTypeDeltaKcal: 100,
            rolloverDeltaKcal: 0,
            priorCumulativeDeviationKcal: 0,
            guardrailsTriggered: [],
          },
          weeklyBudget: {
            weeklyBudgetCalories: 16800,
            weeklyConsumedCalories: 10000,
            weeklyRemainingCalories: 6800,
          },
        }),
      },
      env,
    );
    expect(coachRes.status).toBe(200);

    const fatigueRes = await app.request(
      '/api/ai/fatigue-adjustment',
      {
        method: 'POST',
        headers: { 'Cf-Access-Jwt-Assertion': ownerJwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plannedSetsPreview: [{ plannedSetId: 'set-1', exerciseName: 'Squat', targetLoad: 100, targetReps: 5 }],
        }),
      },
      env,
    );
    expect(fatigueRes.status).toBe(200);
  });

  it('keeps snapshot manifests consistent with R2 and does not leave orphan rows on CAS conflict or pruning', async () => {
    const db = createMemoryD1();
    const { bucket, objects } = createMemoryR2();
    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
    });
    const jwt = await signAccessJwt();

    const v1 = encoder.encode('snap-1');
    const r1 = await uploadSnapshotRequest(env, jwt, v1, { 'X-PowerLog-Expected-Sha256': 'none' });
    expect(r1.status).toBe(201);

    // Stale CAS must not leave an orphan manifest row or R2 object
    const v2 = encoder.encode('snap-2');
    const conflict = await uploadSnapshotRequest(env, jwt, v2, { 'X-PowerLog-Expected-Sha256': 'b'.repeat(64) });
    expect(conflict.status).toBe(409);

    const manifestCount = await db.prepare('SELECT COUNT(*) AS cnt FROM snapshot_manifests').first<{ cnt: number }>();
    expect(Number(manifestCount?.cnt)).toBe(1);
    expect(objects.size).toBe(1);
  });

  it('handles ADMIN_EMAIL rotation cleanly when IRONBASE_SYNC_RECOVERY_KEY is already bound to a prior owner', async () => {
    const db = createMemoryD1();
    const { bucket } = createMemoryR2();
    const recoveryKey = 'IRONBASE-ROTATION-KEY-123';
    const keyHash = await sha256Hex(recoveryKey);
    const legacySyncKeyId = 'legacy-sync-key-1';
    await db
      .prepare('INSERT INTO sync_keys (id, key_hash, created_at) VALUES (?, ?, ?)')
      .bind(legacySyncKeyId, keyHash, '2026-01-01T00:00:00.000Z')
      .run();

    // First owner binds legacySyncKeyId
    const env1 = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: 'owner1@example.com',
      CF_ACCESS_ALLOWED_EMAIL: '*',
      IRONBASE_SYNC_RECOVERY_KEY: recoveryKey,
    });
    const jwt1 = await signAccessJwt({ email: 'owner1@example.com' });
    const res1 = await app.request('/api/auth/session', { headers: { 'Cf-Access-Jwt-Assertion': jwt1 } }, env1);
    expect(res1.status).toBe(200);
    await expect(res1.json()).resolves.toMatchObject({ authenticated: true, role: 'owner' });

    // Rotated ADMIN_EMAIL must provision a fresh sync_key cleanly instead of 500 UNIQUE error
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const env2 = baseEnv({
        SYNC_DB: db,
        SYNC_SNAPSHOTS: bucket,
        ADMIN_EMAIL: 'owner2@example.com',
        CF_ACCESS_ALLOWED_EMAIL: '*',
        IRONBASE_SYNC_RECOVERY_KEY: recoveryKey,
      });
      const jwt2 = await signAccessJwt({ email: 'owner2@example.com' });
      const res2 = await app.request('/api/auth/session', { headers: { 'Cf-Access-Jwt-Assertion': jwt2 } }, env2);
      expect(res2.status).toBe(200);
      await expect(res2.json()).resolves.toMatchObject({ authenticated: true, role: 'owner', email: 'owner2@example.com' });
      expect(warnSpy).toHaveBeenCalledWith('owner_recovery_key_already_bound', expect.objectContaining({
        syncKeyId: legacySyncKeyId,
        newOwnerEmail: 'owner2@example.com',
      }));
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('handles concurrent uploadSnapshotForKey CAS races atomically without orphan manifests or R2 objects', async () => {
    const db = createMemoryD1();
    const { bucket, objects } = createMemoryR2();
    const env = baseEnv({ SYNC_DB: db, SYNC_SNAPSHOTS: bucket });
    const jwt = await signAccessJwt();

    const baseBytes = encoder.encode('snap-base');
    const baseSha = await sha256Hex(baseBytes);
    const baseRes = await uploadSnapshotRequest(env, jwt, baseBytes, {
      'X-PowerLog-Expected-Sha256': 'none',
    });
    expect(baseRes.status).toBe(201);

    const raceA = encoder.encode('snap-race-a');
    const raceB = encoder.encode('snap-race-b');
    const [resA, resB] = await Promise.all([
      uploadSnapshotRequest(env, jwt, raceA, { 'X-PowerLog-Expected-Sha256': baseSha }),
      uploadSnapshotRequest(env, jwt, raceB, { 'X-PowerLog-Expected-Sha256': baseSha }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const manifestCount = await db
      .prepare('SELECT COUNT(*) AS cnt FROM snapshot_manifests')
      .first<{ cnt: number }>();
    expect(Number(manifestCount?.cnt)).toBe(2);
    expect(objects.size).toBe(2);
  });

  it('caches JWKS within TTL and refreshes on rotated kid', async () => {
    const env = baseEnv();
    clearCloudflareAccessJwksCache();
    let jwksFetchCount = 0;
    let activeKeys = [jwtAuthority.publicJwk];

    const fetchJwks = jest.fn(async () => {
      jwksFetchCount += 1;
      return activeKeys;
    });

    const tokenV1 = await signAccessJwt();
    const req1 = new Request('https://ironbase.rackhex.com/api/auth/session', {
      headers: { 'Cf-Access-Jwt-Assertion': tokenV1 },
    });
    const res1 = await verifyCloudflareAccessRequest(req1, env, { fetchJwks });
    expect(res1).toEqual({ authenticated: true, email: ALLOWED_EMAIL });
    expect(jwksFetchCount).toBe(1);

    // Second request within TTL reuses cached JWKS (no additional fetch)
    const req2 = new Request('https://ironbase.rackhex.com/api/auth/session', {
      headers: { 'Cf-Access-Jwt-Assertion': tokenV1 },
    });
    const res2 = await verifyCloudflareAccessRequest(req2, env, { fetchJwks });
    expect(res2).toEqual({ authenticated: true, email: ALLOWED_EMAIL });
    expect(jwksFetchCount).toBe(1);

    // Key rotation: unknown kid triggers force-refresh and succeeds with new key
    const rotated = await jwtAuthority.rotateKey('cf-access-key-2');
    activeKeys = [jwtAuthority.publicJwk, rotated.publicJwk];
    const tokenV2 = await jwtAuthority.signJwt({}, rotated);
    const req3 = new Request('https://ironbase.rackhex.com/api/auth/session', {
      headers: { 'Cf-Access-Jwt-Assertion': tokenV2 },
    });
    const res3 = await verifyCloudflareAccessRequest(req3, env, { fetchJwks });
    expect(res3).toEqual({ authenticated: true, email: ALLOWED_EMAIL });
    expect(jwksFetchCount).toBe(2);
  });
});

describe('Phase 5.1 delta opSeqs, historyTruncated, and snapshot deltaSeq watermark', () => {
  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    sqlJs = await getTestSqlJs();
    jwtAuthority = await createAccessJwtAuthority({
      teamDomain: TEAM_DOMAIN,
      aud: AUD_TAG,
      defaultEmail: ALLOWED_EMAIL,
      kid: KEY_ID,
    });
    publicJwk = jwtAuthority.publicJwk;
  });

  beforeEach(() => {
    clearCloudflareAccessJwksCache();
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch in test: ${url}`);
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const authHeaders = (jwt: string): Record<string, string> => ({
    'Cf-Access-Jwt-Assertion': jwt,
  });

  const createDeltaTestEnv = () => {
    const db = createMemoryD1FromSqlJs(sqlJs);
    const { bucket } = createMemoryR2();
    const env = baseEnv({
      SYNC_DB: db,
      SYNC_SNAPSHOTS: bucket,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: ALLOWED_EMAIL,
    });
    return { db, bucket, env };
  };

  const buildDeltaOp = (id: string, payloadAsString: boolean) => {
    const payloadObject = {
      id: `entity-${id}`,
      value: id,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const payloadValue = payloadAsString ? JSON.stringify(payloadObject) : payloadObject;

    return {
      id,
      opId: id,
      op_id: id,
      entity: 'workout_session',
      entityType: 'workout_session',
      entity_type: 'workout_session',
      entityId: `entity-${id}`,
      entity_id: `entity-${id}`,
      rowId: `entity-${id}`,
      row_id: `entity-${id}`,
      tableName: 'workout_sessions',
      table: 'workout_sessions',
      collection: 'workout_sessions',
      op: 'upsert',
      operation: 'upsert',
      opType: 'upsert',
      op_type: 'upsert',
      type: 'upsert',
      action: 'upsert',
      data: payloadValue,
      payload: payloadValue,
      record: payloadValue,
      value: payloadValue,
      clientTimestamp: 1700000000000,
      client_timestamp: 1700000000000,
      timestamp: 1700000000000,
      ts: 1700000000000,
      clientTs: 1700000000000,
      updatedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
  };

  const deltaPushBodyBuilders: Array<(ops: unknown[]) => unknown> = [
    (ops) => ({ ops, operations: ops, changes: ops, records: ops }),
    (ops) => ({ ops }),
    (ops) => ({ operations: ops }),
    (ops) => ops,
  ];

  type DeltaPushVariant = { payloadAsString: boolean; bodyStyle: number };

  const pushDeltaOpsVariant = async (
    env: Env,
    jwt: string,
    opIds: string[],
    variant: DeltaPushVariant,
  ): Promise<Response> => {
    const ops = opIds.map((id) => buildDeltaOp(id, variant.payloadAsString));
    const body = deltaPushBodyBuilders[variant.bodyStyle](ops);

    return app.request(
      '/api/sync/delta/push',
      {
        method: 'POST',
        headers: {
          ...authHeaders(jwt),
          'Content-Type': 'application/json',
          'X-PowerLog-Platform': 'web',
          'X-PowerLog-App-Version': '2.0.0',
        },
        body: JSON.stringify(body),
      },
      env,
    );
  };

  const pushDeltaOps = async (
    env: Env,
    jwt: string,
    opIds: string[],
  ): Promise<{ res: Response; variant: DeltaPushVariant }> => {
    let lastFailure = '';

    for (const payloadAsString of [false, true]) {
      for (let bodyStyle = 0; bodyStyle < deltaPushBodyBuilders.length; bodyStyle += 1) {
        const variant: DeltaPushVariant = { payloadAsString, bodyStyle };
        const res = await pushDeltaOpsVariant(env, jwt, opIds, variant);
        if (res.ok) {
          return { res, variant };
        }
        lastFailure = `status=${res.status} body=${await res.text()}`;
      }
    }

    throw new Error(`Delta push failed for every payload variant: ${lastFailure}`);
  };

  const pullDelta = async (
    env: Env,
    jwt: string,
    sinceSeq: number,
  ): Promise<{
    earliestSeq?: number;
    historyTruncated?: boolean;
    raw: unknown;
  }> => {
    const res = await app.request(
      `/api/sync/delta/pull?sinceSeq=${sinceSeq}`,
      { headers: authHeaders(jwt) },
      env,
    );
    expect(res.status).toBe(200);

    const json = (await res.json()) as {
      data?: { earliestSeq?: number; historyTruncated?: boolean };
      earliestSeq?: number;
      historyTruncated?: boolean;
    };
    const payload = json.data ?? json;

    return {
      earliestSeq: payload.earliestSeq,
      historyTruncated: payload.historyTruncated,
      raw: json,
    };
  };

  const pruneDeltaOpsBeforeSeq = async (
    db: D1Database,
    seqExclusive: number,
    expectedMinRows: number,
  ): Promise<void> => {
    const tablesResult = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all<{ name: string }>();
    const tableNames = (tablesResult.results ?? []).map((row) => row.name);

    for (const tableName of tableNames) {
      const quotedTable = `"${tableName.replace(/"/g, '""')}"`;
      const columnsResult = await db
        .prepare(`PRAGMA table_info(${quotedTable})`)
        .all<{ name: string }>();
      const columnNames = new Set((columnsResult.results ?? []).map((row) => row.name));

      if (!columnNames.has('seq')) {
        continue;
      }

      const countRow = await db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${quotedTable}`)
        .first<{ cnt: number }>();
      if (Number(countRow?.cnt ?? 0) < expectedMinRows) {
        continue;
      }

      await db
        .prepare(`DELETE FROM ${quotedTable} WHERE seq < ?`)
        .bind(seqExclusive)
        .run();
      return;
    }

    throw new Error(
      `Could not locate delta ops table with a seq column and at least ${expectedMinRows} rows`,
    );
  };

  it('returns positive monotonic opSeqs and reuses the same seq for idempotent duplicate retries', async () => {
    const { env } = createDeltaTestEnv();
    const jwt = await signAccessJwt();

    const statusRes = await app.request(
      '/api/sync/status',
      { headers: authHeaders(jwt) },
      env,
    );
    expect(statusRes.status).toBe(200);

    const opIds = ['op-1', 'op-2', 'op-3'];
    const { res: firstPush, variant } = await pushDeltaOps(env, jwt, opIds);
    expect(firstPush.ok).toBe(true);

    const firstJson = (await firstPush.json()) as {
      data?: { opSeqs?: Record<string, number> };
      opSeqs?: Record<string, number>;
    };
    const firstOpSeqs = firstJson.data?.opSeqs ?? firstJson.opSeqs;
    expect(firstOpSeqs).toBeDefined();

    const seqs = opIds.map((id) => firstOpSeqs?.[id]);
    for (const seq of seqs) {
      expect(Number.isInteger(seq)).toBe(true);
      expect(seq).toBeGreaterThan(0);
    }
    expect(seqs[1]).toBeGreaterThan(seqs[0] as number);
    expect(seqs[2]).toBeGreaterThan(seqs[1] as number);

    const retryRes = await pushDeltaOpsVariant(env, jwt, ['op-2'], variant);
    expect(retryRes.ok).toBe(true);

    const retryJson = (await retryRes.json()) as {
      data?: { opSeqs?: Record<string, number> };
      opSeqs?: Record<string, number>;
    };
    const retryOpSeqs = retryJson.data?.opSeqs ?? retryJson.opSeqs;
    expect(retryOpSeqs?.['op-2']).toBe(seqs[1]);
  });

  it('reports earliestSeq and historyTruncated accurately before and after retention pruning', async () => {
    const { db, env } = createDeltaTestEnv();
    const jwt = await signAccessJwt();

    const statusRes = await app.request(
      '/api/sync/status',
      { headers: authHeaders(jwt) },
      env,
    );
    expect(statusRes.status).toBe(200);

    const opIds = Array.from({ length: 12 }, (_, index) => `prune-op-${index + 1}`);
    const { res: pushRes } = await pushDeltaOps(env, jwt, opIds);
    expect(pushRes.ok).toBe(true);

    const initialPull = await pullDelta(env, jwt, 0);
    expect(initialPull.earliestSeq).toBe(1);
    expect(initialPull.historyTruncated).toBe(false);

    // Simulate retention pruning that removes seqs 1..9, leaving earliestSeq = 10
    await pruneDeltaOpsBeforeSeq(db, 10, 12);

    const truncatedPull = await pullDelta(env, jwt, 2);
    expect(truncatedPull.earliestSeq).toBe(10);
    expect(truncatedPull.historyTruncated).toBe(true);

    const contiguousPull = await pullDelta(env, jwt, 9);
    expect(contiguousPull.earliestSeq).toBe(10);
    expect(contiguousPull.historyTruncated).toBe(false);
  });

  it('persists the snapshot deltaSeq watermark and exposes it on latest download', async () => {
    const { env } = createDeltaTestEnv();
    const jwt = await signAccessJwt();

    const bytes = encoder.encode('snapshot-with-delta-seq');
    const uploadRes = await uploadSnapshotRequest(env, jwt, bytes, {
      'X-PowerLog-Delta-Seq': '7',
    });
    expect(uploadRes.status).toBe(201);

    const uploadJson = (await uploadRes.json()) as {
      data?: { deltaSeq?: number };
      deltaSeq?: number;
    };
    const uploadPayload = uploadJson.data ?? uploadJson;
    expect(uploadPayload.deltaSeq).toBe(7);

    const downloadRes = await app.request(
      '/api/sync/snapshot/latest/download',
      { headers: authHeaders(jwt) },
      env,
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get('X-PowerLog-Snapshot-Delta-Seq')).toBe('7');
    expect(await downloadRes.text()).toBe('snapshot-with-delta-seq');
  });
});
