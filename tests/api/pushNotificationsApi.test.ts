/** @jest-environment node */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { SqlJsStatic } from 'sql.js';

import app, { type Env } from '../../backend/src/index';
import { clearCloudflareAccessJwksCache } from '../../backend/src/lib/cloudflareAccess';
import {
  DEFAULT_PUSH_PREFERENCES,
  deliverRestTimerById,
  processDailyReminders,
  processDueRestTimersWave,
  type PushPreferencesRecord,
} from '../../backend/src/services/pushScheduler';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const initSqlJs = require('sql.js/dist/sql-asm.js') as (config?: unknown) => Promise<SqlJsStatic>;

const TEAM_DOMAIN = 'https://ironbase-team.cloudflareaccess.com';
const AUD_TAG = 'test-aud-tag-1234567890abcdef';
const ALLOWED_EMAIL = 'hueynak@gmail.com';
const USER_B_EMAIL = 'alice@example.com';
const KEY_ID = 'cf-access-key-1';

const encoder = new TextEncoder();

const toBase64Url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const fromBase64Url = (value: string): Uint8Array => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
};

const encodeJsonSegment = (value: unknown): string =>
  toBase64Url(encoder.encode(JSON.stringify(value)));

interface CapturedPushRequest {
  url: string;
  headers: Record<string, string>;
  bodyByteLength: number;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

interface PushConfigData {
  configured: boolean;
  vapidPublicKey: string | null;
  subscriptionCount: number;
  preferences: PushPreferencesRecord;
  activeRestTimer: unknown;
}

interface PushTestSummary {
  sent: number;
  failed: number;
  removed: number;
  errors: string[];
}

let sqlJs: SqlJsStatic;
let migration0001Sql: string;
let migration0003Sql: string;
let migration0004Sql: string;
let rsaKeyPair: CryptoKeyPair;
let publicJwk: JsonWebKey & { kid: string };
let vapidPublicKey: string;
let vapidPrivateKey: string;
let uaP256dh: string;
let uaAuth: string;

const exportRawP256PublicKey = async (key: CryptoKey): Promise<Uint8Array> => {
  const jwk = await crypto.subtle.exportKey('jwk', key);
  if (!jwk.x || !jwk.y) throw new Error('Missing P-256 public key coordinates');
  const x = fromBase64Url(jwk.x);
  const y = fromBase64Url(jwk.y);
  if (x.length !== 32 || y.length !== 32) throw new Error('Unexpected P-256 coordinate length');
  const raw = new Uint8Array(65);
  raw[0] = 0x04;
  raw.set(x, 1);
  raw.set(y, 33);
  return raw;
};

const createMemoryD1 = (): D1Database => {
  const db = new sqlJs.Database();
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(migration0001Sql);
  db.exec(migration0003Sql);
  db.exec(migration0004Sql);

  const normalizeArgs = (args: unknown[]) =>
    args.map((value) => (value === undefined ? null : value)) as (string | number | Uint8Array | null)[];

  const makeStatement = (sql: string, boundArgs: unknown[] = []) => ({
    bind(...args: unknown[]) {
      return makeStatement(sql, args);
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = db.prepare(sql);
      try {
        stmt.bind(normalizeArgs(boundArgs));
        if (!stmt.step()) return null;
        const row = stmt.getAsObject() as Record<string, unknown>;
        if (colName !== undefined) {
          return (row[colName] as T) ?? null;
        }
        return row as T;
      } finally {
        stmt.free();
      }
    },
    async all<T = Record<string, unknown>>() {
      const stmt = db.prepare(sql);
      const results: T[] = [];
      try {
        stmt.bind(normalizeArgs(boundArgs));
        while (stmt.step()) {
          results.push(stmt.getAsObject() as T);
        }
        return { results, success: true, meta: {} };
      } finally {
        stmt.free();
      }
    },
    async run() {
      db.run(sql, normalizeArgs(boundArgs));
      return {
        results: [],
        success: true,
        meta: {
          changes: db.getRowsModified(),
        },
      };
    },
    async raw() {
      const stmt = db.prepare(sql);
      const rows: unknown[][] = [];
      try {
        stmt.bind(normalizeArgs(boundArgs));
        while (stmt.step()) {
          rows.push(stmt.get());
        }
        return rows;
      } finally {
        stmt.free();
      }
    },
  });

  return {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch(statements: D1PreparedStatement[]) {
      const out = [];
      for (const stmt of statements) {
        out.push(await stmt.run());
      }
      return out;
    },
    async exec(sql: string) {
      db.exec(sql);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
};

const signAccessJwt = async (payloadOverrides: Record<string, unknown> = {}): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  const headerB64 = encodeJsonSegment({ alg: 'RS256', typ: 'JWT', kid: KEY_ID });
  const payloadB64 = encodeJsonSegment({
    iss: TEAM_DOMAIN,
    aud: [AUD_TAG],
    email: ALLOWED_EMAIL,
    iat: now - 10,
    exp: now + 3600,
    ...payloadOverrides,
  });

  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    rsaKeyPair.privateKey,
    encoder.encode(`${headerB64}.${payloadB64}`),
  );

  return `${headerB64}.${payloadB64}.${toBase64Url(new Uint8Array(signature))}`;
};

const createMockAssets = (): Fetcher => ({
  async fetch(input: RequestInfo | URL): Promise<Response> {
    const url = typeof input === 'string' ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response('<!doctype html><html><body>IronBase SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname === '/_expo/static/app.js') {
      return new Response('console.log("app");', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      });
    }
    return new Response('Not found', { status: 404 });
  },
});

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

const headerRecord = (headers: HeadersInit | undefined): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value: string, key: string) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      out[key.toLowerCase()] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    out[key.toLowerCase()] = String(value);
  }
  return out;
};

const measureBodyByteLength = (body: BodyInit | null | undefined): number => {
  if (body === null || body === undefined) return 0;
  if (typeof body === 'string') return body.length;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (body instanceof Blob) return body.size;
  if (body instanceof URLSearchParams) return body.toString().length;
  if (body instanceof FormData) return 0;
  return 0;
};

describe('push notifications API, D1 migration 0004, daily reminders & rest timers', () => {
  const originalFetch = globalThis.fetch;

  let db: D1Database;
  let env: Env;
  let jwtA: string;
  let jwtB: string;
  let capturedPushRequests: CapturedPushRequest[];
  let pushResponseStatus: number;

  const makeEnv = (extra: Partial<Env> = {}): Env =>
    baseEnv({
      SYNC_DB: db,
      ADMIN_EMAIL: ALLOWED_EMAIL,
      CF_ACCESS_ALLOWED_EMAIL: `${ALLOWED_EMAIL},${USER_B_EMAIL}`,
      ...extra,
    });

  const vapidEnv = (): Env =>
    makeEnv({
      VAPID_PUBLIC_KEY: vapidPublicKey,
      VAPID_PRIVATE_KEY: vapidPrivateKey,
      VAPID_SUBJECT: 'mailto:admin@ironbase.test',
    });

  const pushRequest = async (
    targetEnv: Env,
    jwt: string | null,
    pathName: string,
    init: RequestInit = {},
  ): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (jwt) headers.set('Cf-Access-Jwt-Assertion', jwt);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return app.request(pathName, { ...init, headers }, targetEnv);
  };

  const getUserId = async (jwt: string): Promise<string> => {
    const res = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': jwt } },
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { userId?: string };
    if (!body.userId) throw new Error('Expected userId from session response');
    return body.userId;
  };

  const subscribe = async (
    targetEnv: Env,
    jwt: string,
    endpoint: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> => {
    const res = await pushRequest(targetEnv, jwt, '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        endpoint,
        keys: { p256dh: uaP256dh, auth: uaAuth },
        platform: 'web',
        userAgent: 'jest-integration',
        timezone: 'Asia/Shanghai',
        locale: 'zh-CN',
        ...extra,
      }),
    });
    expect(res.status).toBe(201);
  };

  const putContext = async (
    targetEnv: Env,
    jwt: string,
    body: Record<string, unknown>,
  ): Promise<void> => {
    const res = await pushRequest(targetEnv, jwt, '/api/push/context', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
  };

  beforeAll(async () => {
    sqlJs = await initSqlJs();
    const migrationsDir = path.resolve(__dirname, '../../backend/migrations');
    migration0001Sql = fs.readFileSync(path.join(migrationsDir, '0001_cloud_sync_v1.sql'), 'utf8');
    migration0003Sql = fs.readFileSync(path.join(migrationsDir, '0003_multi_user_isolation.sql'), 'utf8');
    migration0004Sql = fs.readFileSync(path.join(migrationsDir, '0004_web_push_reminders.sql'), 'utf8');

    rsaKeyPair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const exported = await crypto.subtle.exportKey('jwk', rsaKeyPair.publicKey);
    publicJwk = { ...exported, kid: KEY_ID };

    const vapidKeyPair = (await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    )) as CryptoKeyPair;
    const vapidPublicRaw = await exportRawP256PublicKey(vapidKeyPair.publicKey);
    const vapidPrivateJwk = await crypto.subtle.exportKey('jwk', vapidKeyPair.privateKey);
    if (!vapidPrivateJwk.d) throw new Error('Missing VAPID private scalar');
    vapidPublicKey = toBase64Url(vapidPublicRaw);
    vapidPrivateKey = toBase64Url(fromBase64Url(vapidPrivateJwk.d));

    const uaKeyPair = (await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    )) as CryptoKeyPair;
    const uaPublicRaw = await exportRawP256PublicKey(uaKeyPair.publicKey);
    uaP256dh = toBase64Url(uaPublicRaw);
    const authBytes = new Uint8Array(16);
    crypto.getRandomValues(authBytes);
    uaAuth = toBase64Url(authBytes);
  });

  beforeEach(async () => {
    clearCloudflareAccessJwksCache();
    db = createMemoryD1();
    capturedPushRequests = [];
    pushResponseStatus = 201;
    env = makeEnv();

    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.startsWith('https://fcm.googleapis.com/') || url.startsWith('https://web.push.apple.com/')) {
        const headers = headerRecord(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        const body = init?.body ?? (input instanceof Request ? null : undefined);
        capturedPushRequests.push({
          url,
          headers,
          bodyByteLength: measureBodyByteLength(body),
        });
        return new Response(pushResponseStatus >= 400 ? 'push rejected' : null, {
          status: pushResponseStatus,
        });
      }

      throw new Error(`Unexpected fetch in test: ${url}`);
    }) as unknown as typeof fetch;

    jwtA = await signAccessJwt({ email: ALLOWED_EMAIL });
    jwtB = await signAccessJwt({ email: USER_B_EMAIL });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('requires Cloudflare Access auth and reports VAPID configuration', async () => {
    const unauth = await app.request('/api/push/config', {}, env);
    expect(unauth.status).toBe(401);
    await expect(unauth.json()).resolves.toMatchObject({
      error: 'Unauthorized',
      reason: 'missing_token',
    });

    const withoutVapid = await pushRequest(env, jwtA, '/api/push/config');
    expect(withoutVapid.status).toBe(200);
    const withoutVapidJson = (await withoutVapid.json()) as ApiEnvelope<PushConfigData>;
    expect(withoutVapidJson).toMatchObject({
      success: true,
      data: {
        configured: false,
        vapidPublicKey: null,
        subscriptionCount: 0,
      },
    });
    expect(withoutVapidJson.data.preferences).toEqual({
      ...DEFAULT_PUSH_PREFERENCES,
      updatedAt: '',
    });

    const withVapidResponse = await pushRequest(vapidEnv(), jwtA, '/api/push/config');
    expect(withVapidResponse.status).toBe(200);
    const withVapidJson = (await withVapidResponse.json()) as ApiEnvelope<PushConfigData>;
    expect(withVapidJson.data).toEqual({
      configured: true,
      vapidPublicKey,
      subscriptionCount: 0,
      preferences: { ...DEFAULT_PUSH_PREFERENCES, updatedAt: '' },
      activeRestTimer: null,
    });
  });

  it('validates subscription payloads, isolates users, and deletes individual endpoints', async () => {
    const userIdA = await getUserId(jwtA);
    const iosEndpoint = 'https://web.push.apple.com/abc123';
    const androidEndpoint = 'https://fcm.googleapis.com/fcm/send/xyz789';

    const badEndpoint = await pushRequest(env, jwtA, '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        endpoint: 'http://fcm.googleapis.com/fcm/send/not-https',
        keys: { p256dh: uaP256dh, auth: uaAuth },
      }),
    });
    expect(badEndpoint.status).toBe(400);

    const badP256dh = await pushRequest(env, jwtA, '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        endpoint: iosEndpoint,
        keys: { p256dh: 'AAAA', auth: uaAuth },
      }),
    });
    expect(badP256dh.status).toBe(400);

    const badAuth = await pushRequest(env, jwtA, '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        endpoint: iosEndpoint,
        keys: { p256dh: uaP256dh, auth: 'AAAA' },
      }),
    });
    expect(badAuth.status).toBe(400);

    const subscribeIos = await pushRequest(env, jwtA, '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        endpoint: iosEndpoint,
        keys: { p256dh: uaP256dh, auth: uaAuth },
        platform: 'ios',
        timezone: 'Asia/Shanghai',
        locale: 'zh-CN',
      }),
    });
    expect(subscribeIos.status).toBe(201);
    await expect(subscribeIos.json()).resolves.toMatchObject({
      success: true,
      data: { subscribed: true, subscriptionCount: 1 },
    });

    const subscribeAndroid = await pushRequest(env, jwtA, '/api/push/subscriptions', {
      method: 'POST',
      body: JSON.stringify({
        endpoint: androidEndpoint,
        keys: { p256dh: uaP256dh, auth: uaAuth },
        platform: 'android',
        timezone: 'Asia/Shanghai',
        locale: 'zh-CN',
      }),
    });
    expect(subscribeAndroid.status).toBe(201);
    await expect(subscribeAndroid.json()).resolves.toMatchObject({
      success: true,
      data: { subscribed: true, subscriptionCount: 2 },
    });

    const userBConfig = await pushRequest(env, jwtB, '/api/push/config');
    const userBConfigJson = (await userBConfig.json()) as ApiEnvelope<PushConfigData>;
    expect(userBConfigJson.data.subscriptionCount).toBe(0);

    const userBDeleteAll = await pushRequest(env, jwtB, '/api/push/subscriptions', {
      method: 'DELETE',
      body: JSON.stringify({}),
    });
    expect(userBDeleteAll.status).toBe(200);
    await expect(userBDeleteAll.json()).resolves.toEqual({
      success: true,
      data: { removed: 0, subscriptionCount: 0 },
    });

    const userAConfigAfterB = await pushRequest(env, jwtA, '/api/push/config');
    const userAConfigAfterBJson = (await userAConfigAfterB.json()) as ApiEnvelope<PushConfigData>;
    expect(userAConfigAfterBJson.data.subscriptionCount).toBe(2);

    const userADeleteOne = await pushRequest(env, jwtA, '/api/push/subscriptions', {
      method: 'DELETE',
      body: JSON.stringify({ endpoint: iosEndpoint }),
    });
    expect(userADeleteOne.status).toBe(200);
    await expect(userADeleteOne.json()).resolves.toEqual({
      success: true,
      data: { removed: 1, subscriptionCount: 1 },
    });

    const remainingRows = await db
      .prepare('SELECT endpoint FROM push_subscriptions WHERE user_id = ?')
      .bind(userIdA)
      .all<{ endpoint: string }>();
    expect(remainingRows.results.map((row) => row.endpoint)).toEqual([androidEndpoint]);
  });

  it('validates preferences and persists custom reminder times plus user context', async () => {
    const userIdA = await getUserId(jwtA);

    const invalidTime = await pushRequest(env, jwtA, '/api/push/preferences', {
      method: 'PUT',
      body: JSON.stringify({ nutritionMorningTime: '25:00' }),
    });
    expect(invalidTime.status).toBe(400);

    const invalidTimezone = await pushRequest(env, jwtA, '/api/push/preferences', {
      method: 'PUT',
      body: JSON.stringify({ timezone: 'Mars/Olympus' }),
    });
    expect(invalidTimezone.status).toBe(400);

    const customPreferences = {
      nutritionMorningTime: '07:15',
      nutritionNoonTime: '12:00',
      nutritionEveningTime: '18:00',
      nutritionBedtimeTime: '22:30',
      workoutReminderTime: '17:00',
      workoutReminderOnlyPlanned: false,
    };

    const updateRes = await pushRequest(env, jwtA, '/api/push/preferences', {
      method: 'PUT',
      body: JSON.stringify(customPreferences),
    });
    expect(updateRes.status).toBe(200);
    const updateJson = (await updateRes.json()) as ApiEnvelope<PushPreferencesRecord>;
    expect(updateJson.data).toMatchObject(customPreferences);

    const fetchRes = await pushRequest(env, jwtA, '/api/push/preferences');
    expect(fetchRes.status).toBe(200);
    const fetchJson = (await fetchRes.json()) as ApiEnvelope<PushPreferencesRecord>;
    expect(fetchJson.data).toMatchObject(customPreferences);
    expect(fetchJson.data.workoutReminderOnlyPlanned).toBe(false);

    const contextBody = {
      timezone: 'Asia/Shanghai',
      locale: 'zh-CN',
      upcomingTrainingDays: [
        {
          date: '2026-12-24',
          title: 'Push Day',
          programName: 'PPL',
          weekNumber: 3,
          exerciseCount: 6,
          completed: false,
        },
        { date: '2026-12-26', title: 'Pull Day', exerciseCount: 5, completed: false },
      ],
      completedWorkoutDates: ['2026-12-22', '2026-12-23'],
      nutritionLoggedDates: {
        '2026-12-24': {
          itemCount: 4,
          totalCalories: 2100,
          updatedAt: '2026-12-24T12:00:00Z',
        },
      },
    };

    const contextRes = await pushRequest(env, jwtA, '/api/push/context', {
      method: 'PUT',
      body: JSON.stringify(contextBody),
    });
    expect(contextRes.status).toBe(200);
    await expect(contextRes.json()).resolves.toMatchObject({
      success: true,
      data: { updatedAt: expect.any(String) },
    });

    const contextRow = await db
      .prepare(
        'SELECT upcoming_training_days_json, completed_workout_dates_json, nutrition_logged_dates_json FROM push_user_context WHERE user_id = ?',
      )
      .bind(userIdA)
      .first<{
        upcoming_training_days_json: string;
        completed_workout_dates_json: string;
        nutrition_logged_dates_json: string;
      }>();

    expect(JSON.parse(contextRow?.upcoming_training_days_json ?? '[]')).toEqual(
      contextBody.upcomingTrainingDays,
    );
    expect(JSON.parse(contextRow?.completed_workout_dates_json ?? '[]')).toEqual(
      contextBody.completedWorkoutDates,
    );
    expect(JSON.parse(contextRow?.nutrition_logged_dates_json ?? '{}')).toEqual(
      contextBody.nutritionLoggedDates,
    );
  });

  it('processes daily reminders with timezone windows, dedupe, and workout context gating', async () => {
    const pushEnv = vapidEnv();
    const fetchImpl = globalThis.fetch as typeof fetch;
    const userIdA = await getUserId(jwtA);
    const iosEndpoint = 'https://web.push.apple.com/daily-reminder-device';
    await subscribe(pushEnv, jwtA, iosEndpoint);

    const morning = await processDailyReminders(pushEnv, {
      now: () => Date.parse('2026-12-24T00:30:00Z'),
      fetchImpl,
    });
    expect(morning.sentCount).toBe(1);
    expect(capturedPushRequests).toHaveLength(1);
    expect(capturedPushRequests[0].url).toBe(iosEndpoint);

    const duplicate = await processDailyReminders(pushEnv, {
      now: () => Date.parse('2026-12-24T00:31:00Z'),
      fetchImpl,
    });
    expect(duplicate.sentCount).toBe(0);
    expect(capturedPushRequests).toHaveLength(1);

    const morningLog = await db
      .prepare(
        'SELECT COUNT(*) AS count FROM push_delivery_log WHERE user_id = ? AND reminder_key = ? AND local_date = ?',
      )
      .bind(userIdA, 'nutrition_morning', '2026-12-24')
      .first<{ count: number }>();
    expect(Number(morningLog?.count)).toBe(1);

    await putContext(pushEnv, jwtA, {
      upcomingTrainingDays: [
        { date: '2026-12-24', title: 'Upper Body', exerciseCount: 5, completed: false },
      ],
      completedWorkoutDates: [],
      nutritionLoggedDates: {},
    });

    const plannedWorkout = await processDailyReminders(pushEnv, {
      now: () => Date.parse('2026-12-24T09:30:00Z'),
      fetchImpl,
    });
    expect(plannedWorkout.sentCount).toBe(1);
    expect(capturedPushRequests).toHaveLength(2);

    const plannedLog = await db
      .prepare(
        'SELECT COUNT(*) AS count FROM push_delivery_log WHERE user_id = ? AND reminder_key = ? AND local_date = ?',
      )
      .bind(userIdA, 'workout_pre_offwork', '2026-12-24')
      .first<{ count: number }>();
    expect(Number(plannedLog?.count)).toBe(1);

    // No scheduled training day on 2026-12-25 -> skipped because onlyPlanned defaults to true
    const unplannedWorkout = await processDailyReminders(pushEnv, {
      now: () => Date.parse('2026-12-25T09:30:00Z'),
      fetchImpl,
    });
    expect(unplannedWorkout.sentCount).toBe(0);
    expect(capturedPushRequests).toHaveLength(2);

    const unplannedLog = await db
      .prepare(
        'SELECT COUNT(*) AS count FROM push_delivery_log WHERE user_id = ? AND reminder_key = ? AND local_date = ?',
      )
      .bind(userIdA, 'workout_pre_offwork', '2026-12-25')
      .first<{ count: number }>();
    expect(Number(unplannedLog?.count)).toBe(0);

    // Completed workout on 2026-12-26 -> skipped even though a session is planned
    await putContext(pushEnv, jwtA, {
      upcomingTrainingDays: [
        { date: '2026-12-26', title: 'Leg Day', exerciseCount: 4, completed: false },
      ],
      completedWorkoutDates: ['2026-12-26'],
      nutritionLoggedDates: {},
    });

    const completedWorkout = await processDailyReminders(pushEnv, {
      now: () => Date.parse('2026-12-26T09:30:00Z'),
      fetchImpl,
    });
    expect(completedWorkout.sentCount).toBe(0);
    expect(capturedPushRequests).toHaveLength(2);

    const completedLog = await db
      .prepare(
        'SELECT COUNT(*) AS count FROM push_delivery_log WHERE user_id = ? AND reminder_key = ? AND local_date = ?',
      )
      .bind(userIdA, 'workout_pre_offwork', '2026-12-26')
      .first<{ count: number }>();
    expect(Number(completedLog?.count)).toBe(0);

    // Bedtime reminder at 22:00 Asia/Shanghai
    await putContext(pushEnv, jwtA, {
      upcomingTrainingDays: [],
      completedWorkoutDates: [],
      nutritionLoggedDates: {
        '2026-12-24': { itemCount: 3, totalCalories: 1950, updatedAt: '2026-12-24T13:00:00Z' },
      },
    });

    const bedtime = await processDailyReminders(pushEnv, {
      now: () => Date.parse('2026-12-24T14:00:00Z'),
      fetchImpl,
    });
    expect(bedtime.sentCount).toBe(1);
    expect(capturedPushRequests).toHaveLength(3);

    const bedtimeLog = await db
      .prepare(
        'SELECT COUNT(*) AS count FROM push_delivery_log WHERE user_id = ? AND reminder_key = ? AND local_date = ?',
      )
      .bind(userIdA, 'nutrition_bedtime', '2026-12-24')
      .first<{ count: number }>();
    expect(Number(bedtimeLog?.count)).toBe(1);
  });

  it('delivers rest timers exactly once, supports rescheduling, and cancels pending timers', async () => {
    const pushEnv = vapidEnv();
    const fetchImpl = globalThis.fetch as typeof fetch;
    const endpoint = 'https://fcm.googleapis.com/fcm/send/rest-timer-device';
    await subscribe(pushEnv, jwtA, endpoint);

    const baseNow = Date.now();
    const firstFireAt = baseNow + 10_000;

    const scheduleRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: firstFireAt,
        title: '休息结束',
        body: '下一组：卧推 8 次 × 60kg',
        url: '/workout',
        sessionId: 'session-1',
        tag: 'rest-timer',
      }),
    });
    expect(scheduleRes.status).toBe(201);
    const scheduleJson = (await scheduleRes.json()) as ApiEnvelope<{
      scheduled: boolean;
      id?: string;
      fireAtMs?: number;
    }>;
    expect(scheduleJson.data.scheduled).toBe(true);
    expect(scheduleJson.data.fireAtMs).toBe(firstFireAt);
    const firstTimerId = scheduleJson.data.id;
    if (!firstTimerId) throw new Error('Expected first rest timer id');

    const wave1 = await processDueRestTimersWave(pushEnv, {
      windowMs: 22_000,
      now: () => baseNow,
      sleep: async () => {},
      fetchImpl,
    });
    expect(wave1).toEqual({ processed: 1, delivered: 1 });
    expect(capturedPushRequests).toHaveLength(1);
    expect(capturedPushRequests[0].url).toBe(endpoint);

    const sentRow = await db
      .prepare('SELECT status, sent_at FROM push_rest_timers WHERE id = ?')
      .bind(firstTimerId)
      .first<{ status: string; sent_at: string | null }>();
    expect(sentRow?.status).toBe('sent');
    expect(sentRow?.sent_at).toBeTruthy();

    const replay = await deliverRestTimerById(pushEnv, firstTimerId, {
      now: () => baseNow,
      sleep: async () => {},
      fetchImpl,
    });
    expect(replay).toEqual({ delivered: false, reason: 'not_pending' });
    expect(capturedPushRequests).toHaveLength(1);

    const wave2 = await processDueRestTimersWave(pushEnv, {
      windowMs: 22_000,
      now: () => baseNow,
      sleep: async () => {},
      fetchImpl,
    });
    expect(wave2).toEqual({ processed: 0, delivered: 0 });
    expect(capturedPushRequests).toHaveLength(1);

    // Rescheduling cancels the prior pending timer so only the latest fires.
    const earlierRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: baseNow + 10_000,
        title: '休息结束',
        body: '组间休息 60 秒',
        url: '/workout',
        sessionId: 'session-1',
      }),
    });
    expect(earlierRes.status).toBe(201);
    const earlierJson = (await earlierRes.json()) as ApiEnvelope<{
      scheduled: boolean;
      id?: string;
    }>;
    const earlierTimerId = earlierJson.data.id;
    if (!earlierTimerId) throw new Error('Expected earlier rest timer id');

    const latestRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: baseNow + 20_000,
        title: '休息结束',
        body: '下一组：深蹲 6 次 × 100kg',
        url: '/workout',
        sessionId: 'session-1',
      }),
    });
    expect(latestRes.status).toBe(201);
    const latestJson = (await latestRes.json()) as ApiEnvelope<{
      scheduled: boolean;
      id?: string;
      fireAtMs?: number;
    }>;
    const latestTimerId = latestJson.data.id;
    if (!latestTimerId) throw new Error('Expected latest rest timer id');
    expect(latestJson.data.fireAtMs).toBe(baseNow + 20_000);

    const earlierRow = await db
      .prepare('SELECT status FROM push_rest_timers WHERE id = ?')
      .bind(earlierTimerId)
      .first<{ status: string }>();
    expect(earlierRow?.status).toBe('cancelled');

    const adjustWave = await processDueRestTimersWave(pushEnv, {
      windowMs: 22_000,
      now: () => baseNow,
      sleep: async () => {},
      fetchImpl,
    });
    expect(adjustWave).toEqual({ processed: 1, delivered: 1 });
    expect(capturedPushRequests).toHaveLength(2);

    // DELETE cancels pending timers and prevents the wave from delivering.
    const pendingRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: baseNow + 8_000,
        title: '休息结束',
        body: '下一组：硬拉 5 次 × 120kg',
        url: '/workout',
        sessionId: 'session-1',
      }),
    });
    expect(pendingRes.status).toBe(201);
    const pendingJson = (await pendingRes.json()) as ApiEnvelope<{
      scheduled: boolean;
      id?: string;
    }>;
    const pendingTimerId = pendingJson.data.id;
    if (!pendingTimerId) throw new Error('Expected pending rest timer id');

    const cancelRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'DELETE',
    });
    expect(cancelRes.status).toBe(200);
    await expect(cancelRes.json()).resolves.toMatchObject({
      success: true,
      data: { cancelled: 1 },
    });

    const cancelWave = await processDueRestTimersWave(pushEnv, {
      windowMs: 22_000,
      now: () => baseNow,
      sleep: async () => {},
      fetchImpl,
    });
    expect(cancelWave).toEqual({ processed: 0, delivered: 0 });
    expect(capturedPushRequests).toHaveLength(2);

    const pendingRow = await db
      .prepare('SELECT status FROM push_rest_timers WHERE id = ?')
      .bind(pendingTimerId)
      .first<{ status: string }>();
    expect(pendingRow?.status).toBe('cancelled');
  });

  it('sends a test push and removes subscriptions that return HTTP 410 Gone', async () => {
    const pushEnv = vapidEnv();
    const userIdA = await getUserId(jwtA);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/gone-device';
    await subscribe(pushEnv, jwtA, endpoint);

    pushResponseStatus = 410;

    const testRes = await pushRequest(pushEnv, jwtA, '/api/push/test', {
      method: 'POST',
    });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as ApiEnvelope<PushTestSummary>;
    expect(testJson.data).toMatchObject({ sent: 0, failed: 1, removed: 1 });
    expect(testJson.data.errors).toHaveLength(1);

    const configRes = await pushRequest(pushEnv, jwtA, '/api/push/config');
    const configJson = (await configRes.json()) as ApiEnvelope<PushConfigData>;
    expect(configJson.data.subscriptionCount).toBe(0);

    const subscriptionCount = await db
      .prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = ?')
      .bind(userIdA)
      .first<{ count: number }>();
    expect(Number(subscriptionCount?.count)).toBe(0);
  });

  it('PUT /api/push/context upserts push_preferences when the user has no preferences row', async () => {
    const userIdB = await getUserId(jwtB);

    const beforeRows = await db
      .prepare('SELECT COUNT(*) AS count FROM push_preferences WHERE user_id = ?')
      .bind(userIdB)
      .first<{ count: number }>();
    expect(Number(beforeRows?.count)).toBe(0);

    await putContext(env, jwtB, {
      timezone: 'America/New_York',
      locale: 'en',
      upcomingTrainingDays: [],
      completedWorkoutDates: [],
      nutritionLoggedDates: {},
    });

    const prefsRes = await pushRequest(env, jwtB, '/api/push/preferences');
    expect(prefsRes.status).toBe(200);
    const prefsJson = (await prefsRes.json()) as ApiEnvelope<PushPreferencesRecord>;
    expect(prefsJson.data.timezone).toBe('America/New_York');
    expect(prefsJson.data.locale).toBe('en');
    expect(prefsJson.data.updatedAt).toBeTruthy();

    const persistedRow = await db
      .prepare('SELECT timezone, locale FROM push_preferences WHERE user_id = ?')
      .bind(userIdB)
      .first<{ timezone: string; locale: string }>();
    expect(persistedRow).toEqual({ timezone: 'America/New_York', locale: 'en' });
  });

  it('DELETE /api/push/subscriptions clears user context and cancels pending rest timers when the last subscription is removed', async () => {
    const pushEnv = vapidEnv();
    const userIdA = await getUserId(jwtA);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/last-subscription-device';
    await subscribe(pushEnv, jwtA, endpoint);

    await putContext(pushEnv, jwtA, {
      timezone: 'Asia/Shanghai',
      locale: 'zh-CN',
      upcomingTrainingDays: [
        { date: '2026-12-24', title: 'Upper Body', exerciseCount: 5, completed: false },
      ],
      completedWorkoutDates: [],
      nutritionLoggedDates: {},
    });

    const contextBefore = await db
      .prepare('SELECT COUNT(*) AS count FROM push_user_context WHERE user_id = ?')
      .bind(userIdA)
      .first<{ count: number }>();
    expect(Number(contextBefore?.count)).toBe(1);

    const scheduleRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: Date.now() + 45_000,
        title: '休息结束',
        body: '下一组：卧推 8 次 × 60kg',
        url: '/workout',
        sessionId: 'session-last-subscription',
      }),
    });
    expect(scheduleRes.status).toBe(201);
    const scheduleJson = (await scheduleRes.json()) as ApiEnvelope<{
      scheduled: boolean;
      id?: string;
    }>;
    expect(scheduleJson.data.scheduled).toBe(true);
    const timerId = scheduleJson.data.id;
    if (!timerId) throw new Error('Expected pending rest timer id');

    const deleteRes = await pushRequest(pushEnv, jwtA, '/api/push/subscriptions', {
      method: 'DELETE',
      body: JSON.stringify({}),
    });
    expect(deleteRes.status).toBe(200);
    await expect(deleteRes.json()).resolves.toEqual({
      success: true,
      data: { removed: 1, subscriptionCount: 0 },
    });

    const contextAfter = await db
      .prepare('SELECT COUNT(*) AS count FROM push_user_context WHERE user_id = ?')
      .bind(userIdA)
      .first<{ count: number }>();
    expect(Number(contextAfter?.count)).toBe(0);

    const timerRow = await db
      .prepare('SELECT status FROM push_rest_timers WHERE id = ?')
      .bind(timerId)
      .first<{ status: string }>();
    expect(timerRow?.status).toBe('cancelled');

    const pendingTimers = await db
      .prepare("SELECT COUNT(*) AS count FROM push_rest_timers WHERE user_id = ? AND status = 'pending'")
      .bind(userIdA)
      .first<{ count: number }>();
    expect(Number(pendingTimers?.count)).toBe(0);
  });

  it('POST /api/push/rest-timer cancels the previous pending timer via an atomic batch and keeps only the latest pending row', async () => {
    const pushEnv = vapidEnv();
    const userIdA = await getUserId(jwtA);
    const endpoint = 'https://fcm.googleapis.com/fcm/send/rest-timer-atomic-device';
    await subscribe(pushEnv, jwtA, endpoint);
    const batchSpy = jest.spyOn(
      db as unknown as { batch: (statements: unknown[]) => Promise<unknown> },
      'batch',
    );

    const baseNow = Date.now();

    const firstRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: baseNow + 20_000,
        title: '休息结束',
        body: '第一组休息 60 秒',
        url: '/workout',
        sessionId: 'session-atomic',
      }),
    });
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as ApiEnvelope<{
      scheduled: boolean;
      id?: string;
    }>;
    const firstTimerId = firstJson.data.id;
    if (!firstTimerId) throw new Error('Expected first rest timer id');

    const secondRes = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: baseNow + 40_000,
        title: '休息结束',
        body: '第二组休息 90 秒',
        url: '/workout',
        sessionId: 'session-atomic',
      }),
    });
    expect(secondRes.status).toBe(201);
    const secondJson = (await secondRes.json()) as ApiEnvelope<{
      scheduled: boolean;
      id?: string;
      fireAtMs?: number;
    }>;
    const secondTimerId = secondJson.data.id;
    if (!secondTimerId) throw new Error('Expected second rest timer id');
    expect(secondJson.data.fireAtMs).toBe(baseNow + 40_000);

    expect(batchSpy).toHaveBeenCalledTimes(2);
    const firstBatchStatements = batchSpy.mock.calls[0]?.[0];
    const secondBatchStatements = batchSpy.mock.calls[1]?.[0];
    expect(firstBatchStatements).toHaveLength(2);
    expect(secondBatchStatements).toHaveLength(2);

    const rows = await db
      .prepare(
        'SELECT id, status, fire_at_ms FROM push_rest_timers WHERE user_id = ? ORDER BY fire_at_ms ASC',
      )
      .bind(userIdA)
      .all<{ id: string; status: string; fire_at_ms: number }>();
    expect(rows.results).toHaveLength(2);
    expect(rows.results[0]).toMatchObject({ id: firstTimerId, status: 'cancelled' });
    expect(rows.results[1]).toMatchObject({ id: secondTimerId, status: 'pending' });

    const pendingRows = await db
      .prepare(
        "SELECT id FROM push_rest_timers WHERE user_id = ? AND status = 'pending'",
      )
      .bind(userIdA)
      .all<{ id: string }>();
    expect(pendingRows.results).toHaveLength(1);
    expect(pendingRows.results[0]?.id).toBe(secondTimerId);
  });

  it('enforces D1-backed rate limits on POST /api/push/test and POST /api/push/rest-timer', async () => {
    const pushEnv = vapidEnv();
    await subscribe(pushEnv, jwtA, 'https://fcm.googleapis.com/fcm/send/ratelimit-device');

    for (let i = 0; i < 5; i += 1) {
      const res = await pushRequest(pushEnv, jwtA, '/api/push/test', { method: 'POST' });
      expect(res.status).toBe(200);
    }

    const limitedTest = await pushRequest(pushEnv, jwtA, '/api/push/test', { method: 'POST' });
    expect(limitedTest.status).toBe(429);
    expect(Number(limitedTest.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // Other user remains unaffected
    const otherUserTest = await pushRequest(pushEnv, jwtB, '/api/push/test', { method: 'POST' });
    expect(otherUserTest.status).toBe(200);

    // Rest timer rate limit (20/min)
    const now = Date.now();
    for (let i = 0; i < 20; i += 1) {
      const res = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
        method: 'POST',
        body: JSON.stringify({
          fireAtMs: now + 30_000 + i * 100,
          title: '休息结束',
          body: '下一组',
        }),
      });
      expect(res.status).toBe(201);
    }

    const limitedTimer = await pushRequest(pushEnv, jwtA, '/api/push/rest-timer', {
      method: 'POST',
      body: JSON.stringify({
        fireAtMs: now + 60_000,
        title: '休息结束',
        body: '下一组',
      }),
    });
    expect(limitedTimer.status).toBe(429);
    expect(Number(limitedTimer.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });
});
