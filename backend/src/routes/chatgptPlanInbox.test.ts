import type { Env } from '../index';
import { chatgptPlanInboxRoutes, hasIdempotencyPayloadConflict } from './chatgptPlanInbox';

describe('hasIdempotencyPayloadConflict', () => {
  const existing = { payload_hash: 'a'.repeat(64), payload_json: '{"weeks":5}' };

  it('accepts an exact idempotent retry', () => {
    expect(hasIdempotencyPayloadConflict(existing, existing.payload_hash, existing.payload_json)).toBe(false);
  });

  it('rejects the same idempotency key when the payload changes', () => {
    expect(hasIdempotencyPayloadConflict(existing, existing.payload_hash, '{"weeks":4}')).toBe(true);
  });
});

const INTERNAL_SECRET = 'chatgpt-internal-test-secret';
const ORDINARY_RECOVERY_KEY = 'PL-ORDINARY-RECOVERY-KEY';

const pendingRequest = (authorization?: string): Request => new Request('https://worker.test/pending', {
  headers: authorization ? { Authorization: authorization } : undefined,
});

const ackRequest = (authorization?: string): Request => new Request('https://worker.test/sync_internal_1/ack', {
  method: 'POST',
  headers: {
    ...(authorization ? { Authorization: authorization } : {}),
    'content-type': 'application/json',
  },
  body: JSON.stringify({
    importedAt: '2026-07-30T00:00:02.000Z',
    localPlanId: 'local-internal-auth-test',
    savedWeekCount: 1,
  }),
});

const inboxRow = (): {
  sync_id: string;
  source_plan_id: string;
  idempotency_key: string;
  payload_hash: string;
  payload_json: string;
  status: string;
  created_at: string;
  imported_at: string | null;
  local_plan_id: string | null;
  saved_week_count: number | null;
} => ({
  sync_id: 'sync_internal_1',
  source_plan_id: 'internal-auth-test',
  idempotency_key: 'internal-auth-test',
  payload_hash: 'a'.repeat(64),
  payload_json: JSON.stringify({
    kind: 'structured_plan',
    request: {
      schemaVersion: 1,
      source: 'chatgpt_project',
      sourcePlanId: 'internal-auth-test',
      plan: {
        name: 'Internal Auth Test',
        durationWeeks: 1,
        weeks: [{ weekNumber: 1, days: [{ dayNumber: 1, exercises: [{ name: 'Squat', sets: [{ setRole: 'top_set', sets: 1, reps: 1 }] }] }] }],
      },
    },
  }),
  status: 'pending',
  created_at: '2026-07-30T00:00:00.000Z',
  imported_at: null,
  local_plan_id: null,
  saved_week_count: null,
});

const internalEnvWithInboxRow = () => {
  const row = inboxRow();
  const prepare = jest.fn((sql: string) => ({
    bind: (...values: unknown[]) => ({
      all: async () => ({ results: sql.includes("status = 'pending'") && row.status === 'pending' ? [row] : [] }),
      first: async () => sql.includes('WHERE sync_id = ?') && values[0] === row.sync_id ? row : null,
      run: async () => {
        if (sql.includes("SET status = 'imported'") && values[3] === row.sync_id && row.status === 'pending') {
          row.status = 'imported';
          row.imported_at = values[0] as string;
          row.local_plan_id = values[1] as string;
          row.saved_week_count = values[2] as number;
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
    }),
  }));
  return {
    prepare,
    env: {
      CHATGPT_SYNC_INTERNAL_SECRET: INTERNAL_SECRET,
      SYNC_DB: { prepare },
    } as unknown as Env,
  };
};

describe('ChatGPT inbox internal authentication', () => {
  it('fails closed for missing, incorrect, and ordinary Recovery Key credentials before accessing D1', async () => {
    const prepare = jest.fn();
    const env = {
      CHATGPT_SYNC_INTERNAL_SECRET: INTERNAL_SECRET,
      SYNC_DB: { prepare },
    } as unknown as Env;

    for (const authorization of [undefined, 'Bearer wrong-internal-secret', `Bearer ${ORDINARY_RECOVERY_KEY}`]) {
      expect((await chatgptPlanInboxRoutes.fetch(pendingRequest(authorization), env)).status).toBe(401);
      expect((await chatgptPlanInboxRoutes.fetch(ackRequest(authorization), env)).status).toBe(401);
    }

    expect(prepare).not.toHaveBeenCalled();
  });

  it('accepts only the internal secret and never queries or updates sync_keys', async () => {
    const all = jest.fn().mockResolvedValue({ results: [] });
    const bind = jest.fn(() => ({ all }));
    const prepare = jest.fn(() => ({ all, bind }));
    const env = {
      CHATGPT_SYNC_INTERNAL_SECRET: INTERNAL_SECRET,
      SYNC_DB: { prepare },
    } as unknown as Env;

    const response = await chatgptPlanInboxRoutes.fetch(pendingRequest(`Bearer ${INTERNAL_SECRET}`), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ success: true, data: [] });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(String(prepare.mock.calls[0][0])).toContain('chatgpt_plan_inbox');
    expect(String(prepare.mock.calls[0][0])).not.toContain('sync_keys');
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('allows acknowledgement only with the internal secret and writes only the inbox row', async () => {
    const { env, prepare } = internalEnvWithInboxRow();
    const response = await chatgptPlanInboxRoutes.fetch(new Request('https://worker.test/sync_internal_1/ack', {
      method: 'POST',
      headers: { Authorization: `Bearer ${INTERNAL_SECRET}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        importedAt: '2026-07-30T00:00:02.000Z',
        localPlanId: 'local-internal-auth-test',
        savedWeekCount: 1,
      }),
    }), env);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ success: true, data: { record: { status: 'imported' } } });
    expect(prepare.mock.calls.map(([sql]) => String(sql)).join('\n')).toContain('chatgpt_plan_inbox');
    expect(prepare.mock.calls.map(([sql]) => String(sql)).join('\n')).not.toContain('sync_keys');
  });
});
