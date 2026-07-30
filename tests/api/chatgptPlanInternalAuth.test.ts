import { createChatGPTPlanHandlers } from '../../server/chatgptPlanSync/handlers';

const PERSONAL_CODE = 'browser-personal-code';
const INTERNAL_SECRET = 'server-to-worker-internal-secret';
const WORKER_URL = 'https://sync-worker.example.test';
const originalFetch = global.fetch;

const restoreEnvironment = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

const originalEnvironment = {
  personalCode: process.env.IRONBASE_PERSONAL_SYNC_CODE,
  internalSecret: process.env.IRONBASE_CHATGPT_INTERNAL_SECRET,
  workerUrl: process.env.IRONBASE_SYNC_WORKER_URL,
  recoveryKey: process.env.IRONBASE_SYNC_RECOVERY_KEY,
};

const record = {
  syncId: 'sync_internal_1',
  sourcePlanId: 'internal-auth-test',
  idempotencyKey: 'internal-auth-test',
  payloadHash: 'a'.repeat(64),
  payload: {
    kind: 'structured_plan' as const,
    request: {
      schemaVersion: 1 as const,
      source: 'chatgpt_project' as const,
      sourcePlanId: 'internal-auth-test',
      plan: {
        name: 'Internal Auth Test',
        durationWeeks: 1,
        weeks: [{
          weekNumber: 1,
          days: [{ dayNumber: 1, exercises: [{ name: 'Squat', sets: [{ setRole: 'top_set', sets: 1, reps: 1 }] }] }],
        }],
      },
    },
  },
  status: 'pending' as const,
  createdAt: '2026-07-30T00:00:00.000Z',
};

const request = (path: string, method = 'GET', code?: string, body?: unknown) => new Request(`https://ironbase.test${path}`, {
  method,
  headers: {
    ...(code ? { 'x-ironbase-sync-code': code } : {}),
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe('ChatGPT inbox Vercel-to-Worker internal authentication', () => {
  beforeEach(() => {
    process.env.IRONBASE_PERSONAL_SYNC_CODE = PERSONAL_CODE;
    process.env.IRONBASE_SYNC_WORKER_URL = WORKER_URL;
    delete process.env.IRONBASE_SYNC_RECOVERY_KEY;
  });

  afterEach(() => { global.fetch = originalFetch; });

  afterAll(() => {
    restoreEnvironment('IRONBASE_PERSONAL_SYNC_CODE', originalEnvironment.personalCode);
    restoreEnvironment('IRONBASE_CHATGPT_INTERNAL_SECRET', originalEnvironment.internalSecret);
    restoreEnvironment('IRONBASE_SYNC_WORKER_URL', originalEnvironment.workerUrl);
    restoreEnvironment('IRONBASE_SYNC_RECOVERY_KEY', originalEnvironment.recoveryKey);
  });

  it('fails closed before upstream access when the browser code is missing or incorrect', async () => {
    process.env.IRONBASE_CHATGPT_INTERNAL_SECRET = INTERNAL_SECRET;
    global.fetch = jest.fn();
    const handlers = createChatGPTPlanHandlers();

    for (const code of [undefined, 'wrong-browser-code']) {
      const response = await handlers.pending(request('/api/sync/chatgpt/plans/pending', 'GET', code));
      expect(response.status).toBe(401);
    }

    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('fails closed when the browser code is correct but the server-only internal secret is missing', async () => {
    delete process.env.IRONBASE_CHATGPT_INTERNAL_SECRET;
    global.fetch = jest.fn();
    const handlers = createChatGPTPlanHandlers();

    const response = await handlers.pending(request('/api/sync/chatgpt/plans/pending', 'GET', PERSONAL_CODE));

    expect(response.status).toBe(503);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('uses only the internal secret for pending and ack Worker calls and never returns it', async () => {
    process.env.IRONBASE_CHATGPT_INTERNAL_SECRET = INTERNAL_SECRET;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${INTERNAL_SECRET}`);
      expect(new Headers(init?.headers).get('authorization')).not.toBe('Bearer test-recovery-key');
      if (path.endsWith('/pending')) return new Response(JSON.stringify({ success: true, data: [record] }), { status: 200 });
      if (path.endsWith('/sync_internal_1') && init?.method === 'GET') return new Response(JSON.stringify({ success: true, data: record }), { status: 200 });
      if (path.endsWith('/sync_internal_1/ack') && init?.method === 'POST') {
        return new Response(JSON.stringify({ success: true, data: null }), { status: 200 });
      }
      throw new Error(`Unexpected Worker request: ${path}`);
    }) as typeof global.fetch;
    const handlers = createChatGPTPlanHandlers();

    const pending = await handlers.pending(request('/api/sync/chatgpt/plans/pending', 'GET', PERSONAL_CODE));
    expect(pending.status).toBe(200);
    expect(await pending.clone().text()).not.toContain(INTERNAL_SECRET);

    const acknowledged = await handlers.acknowledge(request('/api/sync/chatgpt/plans/sync_internal_1/ack', 'POST', PERSONAL_CODE, {
      status: 'imported', localPlanId: 'local-internal-auth-test', savedWeekCount: 1,
    }));
    expect(acknowledged.status).toBe(200);
    expect(await acknowledged.clone().text()).not.toContain(INTERNAL_SECRET);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });
});
