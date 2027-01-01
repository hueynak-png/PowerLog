/**
 * @jest-environment node
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { app, RestTimerAlarmDO, type Env } from '../../backend/src/index';
import type {
  RestTimerDurableNamespace,
  RestTimerDurableState,
} from '../../backend/src/durable/restTimerAlarm';
import { processDailyReminders, processDueRestTimersWave } from '../../backend/src/services/pushScheduler';
import { createAccessJwtAuthority } from './_helpers/jwtFactory';
import { createMemoryD1 } from './_helpers/memoryD1';
import { generateUaSubscriptionKeys, generateVapidKeyPair } from './_helpers/vapidFactory';

describe('P2-4 Delta Sync API, Push Scheduler retry/concurrency & RestTimerAlarmDO', () => {
  const TEAM_DOMAIN = 'https://delta-test.cloudflareaccess.com';
  const AUD = 'delta-test-aud';
  const USER_A = 'owner@example.com';
  const USER_B = 'member@example.com';

  let jwtAuthority: Awaited<ReturnType<typeof createAccessJwtAuthority>>;
  let jwksPayload: { keys: Array<JsonWebKey & { kid: string; alg?: string; use?: string }> };
  let vapidPublicKey: string;
  let vapidPrivateKey: string;
  let uaP256dh: string;
  let uaAuth: string;

  const originalFetch = globalThis.fetch;
  let pushStatus = 201;
  let pushedCount = 0;

  const mintJwt = (email: string): Promise<string> => jwtAuthority.signJwt({ email });

  beforeAll(async () => {
    jwtAuthority = await createAccessJwtAuthority({
      teamDomain: TEAM_DOMAIN,
      aud: AUD,
      defaultEmail: USER_A,
      kid: 'k1',
    });
    jwksPayload = { keys: [jwtAuthority.publicJwk] };

    const vapid = await generateVapidKeyPair();
    vapidPublicKey = vapid.publicKey;
    vapidPrivateKey = vapid.privateKey;

    const ua = await generateUaSubscriptionKeys();
    uaP256dh = ua.p256dh;
    uaAuth = ua.auth;
  });

  beforeEach(() => {
    pushStatus = 201;
    pushedCount = 0;
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify(jwksPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('https://fcm.googleapis.com/')) {
        pushedCount += 1;
        return new Response(pushStatus === 201 ? '' : 'upstream failure', { status: pushStatus });
      }
      return new Response('not found', { status: 404 });
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  const makeEnv = async (): Promise<Env> => ({
    ENVIRONMENT: 'production',
    SYNC_DB: await createMemoryD1(),
    SYNC_SNAPSHOTS: {
      get: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
    } as unknown as R2Bucket,
    CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    CF_ACCESS_AUD: AUD,
    CF_ACCESS_ALLOWED_EMAIL: `${USER_A},${USER_B}`,
    ADMIN_EMAIL: USER_A,
    VAPID_PUBLIC_KEY: vapidPublicKey,
    VAPID_PRIVATE_KEY: vapidPrivateKey,
  });

  it('pushes and pulls row-level delta ops with idempotency, pagination, and user isolation', async () => {
    const env = await makeEnv();
    const tokenA = await mintJwt(USER_A);
    const tokenB = await mintJwt(USER_B);

    const pushPayload = {
      ops: [
        {
          id: 'op-1',
          tableName: 'bodyweight_entries',
          rowId: 'bw-1',
          opType: 'upsert',
          payload: { id: 'bw-1', date: '2026-12-28', bodyweight: 82.5, notes: null },
          updatedAt: '2026-12-28T08:00:00.000Z',
        },
        {
          id: 'op-2',
          tableName: 'nutrition_entries',
          rowId: 'nut-1',
          opType: 'upsert',
          payload: { id: 'nut-1', date: '2026-12-28', total_calories: 2500 },
          updatedAt: '2026-12-28T08:05:00.000Z',
        },
        {
          id: 'op-3',
          tableName: 'set_form_analyses',
          rowId: 'analysis-1',
          opType: 'upsert',
          payload: { id: 'analysis-1', analyzed_at: '2026-12-28T08:06:00.000Z', analyzed_date: '2026-12-28' },
          updatedAt: '2026-12-28T08:06:00.000Z',
        },
        {
          id: 'op-4',
          tableName: 'rest_days',
          rowId: '2026-12-28',
          opType: 'upsert',
          payload: { date: '2026-12-28', reason: 'recovery', created_at: '2026-12-28T08:07:00.000Z' },
          updatedAt: '2026-12-28T08:07:00.000Z',
        },
      ],
    };

    const pushRes1 = await app.request(
      'https://ironbase.rackhex.com/api/sync/delta/push',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
          'X-PowerLog-Client-Id': 'device-phone',
        },
        body: JSON.stringify(pushPayload),
      },
      env,
    );
    expect(pushRes1.status).toBe(200);
    const pushJson1 = (await pushRes1.json()) as { data: { accepted: number; latestSeq: number } };
    expect(pushJson1.data.accepted).toBe(4);
    expect(pushJson1.data.latestSeq).toBe(4);

    // Re-pushing identical op IDs is idempotent (INSERT OR IGNORE)
    const pushRes2 = await app.request(
      'https://ironbase.rackhex.com/api/sync/delta/push',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
          'X-PowerLog-Client-Id': 'device-phone',
        },
        body: JSON.stringify(pushPayload),
      },
      env,
    );
    expect(pushRes2.status).toBe(200);

    // Paginated pull for User A (limit=1)
    const pullPage1 = await app.request(
      'https://ironbase.rackhex.com/api/sync/delta/pull?sinceSeq=0&limit=1',
      {
        method: 'GET',
        headers: { 'Cf-Access-Jwt-Assertion': tokenA },
      },
      env,
    );
    expect(pullPage1.status).toBe(200);
    const page1 = (await pullPage1.json()) as {
      data: { ops: Array<{ id: string; clientId?: string }>; nextSeq: number; hasMore: boolean };
    };
    expect(page1.data.ops).toHaveLength(1);
    expect(page1.data.ops[0]).toMatchObject({ id: 'op-1', clientId: 'device-phone' });
    expect(page1.data.hasMore).toBe(true);

    const pullPage2 = await app.request(
      `https://ironbase.rackhex.com/api/sync/delta/pull?sinceSeq=${page1.data.nextSeq}&limit=10`,
      {
        method: 'GET',
        headers: { 'Cf-Access-Jwt-Assertion': tokenA },
      },
      env,
    );
    const page2 = (await pullPage2.json()) as {
      data: { ops: Array<{ id: string }>; hasMore: boolean };
    };
    expect(page2.data.ops).toHaveLength(3);
    expect(page2.data.ops).toMatchObject(pushPayload.ops.slice(1));
    expect(page2.data.hasMore).toBe(false);

    // User B sees 0 ops (strict multi-user isolation)
    const pullB = await app.request(
      'https://ironbase.rackhex.com/api/sync/delta/pull?sinceSeq=0',
      {
        method: 'GET',
        headers: { 'Cf-Access-Jwt-Assertion': tokenB },
      },
      env,
    );
    const jsonB = (await pullB.json()) as { data: { ops: unknown[] } };
    expect(jsonB.data.ops).toHaveLength(0);

    // athlete_coach_profile (Schema v22) is accepted in ALLOWED_DELTA_TABLES
    const coachProfileRes = await app.request(
      'https://ironbase.rackhex.com/api/sync/delta/push',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
        },
        body: JSON.stringify({
          ops: [
            {
              id: 'coach-op-1',
              tableName: 'athlete_coach_profile',
              rowId: 'default',
              opType: 'upsert',
              payload: { id: 'default', phase_and_goal: 'Hypertrophy' },
              updatedAt: '2026-12-28T08:11:00.000Z',
            },
          ],
        }),
      },
      env,
    );
    expect(coachProfileRes.status).toBe(200);

    // Disallowed table name rejected with 400
    const badTableRes = await app.request(
      'https://ironbase.rackhex.com/api/sync/delta/push',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
        },
        body: JSON.stringify({
          ops: [
            {
              id: 'bad-op',
              tableName: 'users',
              rowId: 'u-1',
              opType: 'upsert',
              payload: { id: 'u-1' },
              updatedAt: '2026-12-28T08:10:00.000Z',
            },
          ],
        }),
      },
      env,
    );
    expect(badTableRes.status).toBe(400);
  });

  it('paginates delta pull cleanly with hasMore across >10 pages without skipping ops', async () => {
    const env = await makeEnv();
    const tokenA = await mintJwt(USER_A);

    const ops = Array.from({ length: 25 }, (_, i) => ({
      id: `multi-page-op-${i + 1}`,
      tableName: 'rest_days',
      rowId: `2026-12-${String(i + 1).padStart(2, '0')}`,
      opType: 'upsert',
      payload: { date: `2026-12-${String(i + 1).padStart(2, '0')}`, reason: 'rest' },
      updatedAt: `2026-12-28T09:${String(i).padStart(2, '0')}:00.000Z`,
    }));

    const pushRes = await app.request(
      'https://ironbase.rackhex.com/api/sync/delta/push',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
        },
        body: JSON.stringify({ ops }),
      },
      env,
    );
    expect(pushRes.status).toBe(200);

    const collected: string[] = [];
    let sinceSeq = 0;
    let pages = 0;
    let hasMore = true;

    while (hasMore) {
      pages += 1;
      const pullRes = await app.request(
        `https://ironbase.rackhex.com/api/sync/delta/pull?sinceSeq=${sinceSeq}&limit=2`,
        {
          method: 'GET',
          headers: { 'Cf-Access-Jwt-Assertion': tokenA },
        },
        env,
      );
      expect(pullRes.status).toBe(200);
      const json = (await pullRes.json()) as {
        data: { ops: Array<{ id: string; seq: number }>; nextSeq: number; hasMore: boolean };
      };
      collected.push(...json.data.ops.map((op) => op.id));
      expect(json.data.nextSeq).toBeGreaterThan(sinceSeq);
      sinceSeq = json.data.nextSeq;
      hasMore = json.data.hasMore;
    }

    expect(pages).toBe(13);
    expect(collected).toEqual(ops.map((op) => op.id));
  });

  it('rolls back push_delivery_log on failed daily reminder so subsequent tick retries and succeeds', async () => {
    const env = await makeEnv();
    const tokenA = await mintJwt(USER_A);

    // Subscribe + configure 08:00 Asia/Shanghai morning reminder
    await app.request(
      'https://ironbase.rackhex.com/api/push/subscriptions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
        },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/retry-test-sub',
          keys: { p256dh: uaP256dh, auth: uaAuth },
          timezone: 'Asia/Shanghai',
          locale: 'zh-CN',
        }),
      },
      env,
    );

    await app.request(
      'https://ironbase.rackhex.com/api/push/preferences',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
        },
        body: JSON.stringify({
          enabled: true,
          timezone: 'Asia/Shanghai',
          nutritionMorningEnabled: true,
          nutritionMorningTime: '08:00',
          nutritionNoonEnabled: false,
          nutritionEveningEnabled: false,
          nutritionBedtimeEnabled: false,
          workoutReminderEnabled: false,
        }),
      },
      env,
    );

    // Tick 1 at 08:00 Asia/Shanghai (00:00 UTC) -> push endpoint returns 500
    pushStatus = 500;
    const t0 = Date.parse('2026-12-28T00:00:00.000Z');
    const res1 = await processDailyReminders(env, { now: () => t0, fetchImpl: globalThis.fetch });
    expect(res1.evaluatedUsers).toBe(1);
    expect(res1.sentCount).toBe(0);

    // Delivery log must have been rolled back so retry is allowed!
    const logAfterFail = await env.SYNC_DB.prepare(
      'SELECT COUNT(*) AS cnt FROM push_delivery_log',
    ).first<{ cnt: number }>();
    expect(Number(logAfterFail?.cnt ?? 0)).toBe(0);

    // Tick 2 at 08:01 Asia/Shanghai (still in 4-min grace window) -> push succeeds (201)
    pushStatus = 201;
    const t1 = Date.parse('2026-12-28T00:01:00.000Z');
    const res2 = await processDailyReminders(env, { now: () => t1, fetchImpl: globalThis.fetch });
    expect(res2.sentCount).toBe(1);

    // Tick 3 at 08:02 Asia/Shanghai -> deduped cleanly, not sent again!
    const t2 = Date.parse('2026-12-28T00:02:00.000Z');
    const res3 = await processDailyReminders(env, { now: () => t2, fetchImpl: globalThis.fetch });
    expect(res3.sentCount).toBe(0);
    expect(res3.skippedCount).toBe(1);
  });

  it('delivers rest timer via RestTimerAlarmDO once and prevents duplicate delivery from Cron wave', async () => {
    const env = await makeEnv();
    const tokenA = await mintJwt(USER_A);

    await app.request(
      'https://ironbase.rackhex.com/api/push/subscriptions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
        },
        body: JSON.stringify({
          endpoint: 'https://fcm.googleapis.com/fcm/send/do-timer-sub',
          keys: { p256dh: uaP256dh, auth: uaAuth },
        }),
      },
      env,
    );

    // Wire an in-memory DurableObjectState + RestTimerAlarmDO instance
    const kv = new Map<string, unknown>();
    let scheduledAlarmMs: number | null = null;
    const mockState: RestTimerDurableState = {
      storage: {
        get: async <T = unknown>(k: string) => kv.get(k) as T | undefined,
        put: async (k: string, v: unknown) => {
          kv.set(k, v);
        },
        delete: async (k: string) => kv.delete(k),
        setAlarm: async (ts: number | Date) => {
          scheduledAlarmMs = typeof ts === 'number' ? ts : ts.getTime();
        },
        deleteAlarm: async () => {
          scheduledAlarmMs = null;
        },
      },
    };

    const doInstance = new RestTimerAlarmDO(mockState, env);
    const mockNamespace: RestTimerDurableNamespace = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (input: RequestInfo | URL, init?: RequestInit) =>
          doInstance.fetch(new Request(input, init)),
      }),
    };
    env.REST_TIMER_DO = mockNamespace;

    const fireAtMs = Date.now() + 200;
    const createRes = await app.request(
      'https://ironbase.rackhex.com/api/push/rest-timer',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cf-Access-Jwt-Assertion': tokenA,
        },
        body: JSON.stringify({
          fireAtMs,
          title: '休息结束',
          body: '下一组深蹲准备！',
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    expect(scheduledAlarmMs).not.toBeNull();

    // Wait briefly so fireAtMs is reached, trigger DO alarm(), then run Cron safety wave
    await new Promise((r) => setTimeout(r, 250));
    await doInstance.alarm();
    const cronRes = await processDueRestTimersWave(env, {
      windowMs: 22_000,
      sleep: async () => {},
      fetchImpl: globalThis.fetch,
    });

    // Delivered exactly once by DO alarm; Cron wave found 0 pending timers!
    expect(pushedCount).toBe(1);
    expect(cronRes.delivered).toBe(0);
  });
});
