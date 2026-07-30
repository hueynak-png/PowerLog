import { createChatGPTPlanSyncService } from '../../server/chatgptPlanSync/service';
import { CloudflareD1ChatGPTPlanStorage, DurableStorageUnavailableError } from '../../server/chatgptPlanSync/storage';
import type { ChatGPTPlanSyncRequest, PendingChatGPTPlanRecord } from '../../server/chatgptPlanSync/types';

const WORKER_URL = 'https://sync-worker.example.test';
const INTERNAL_SECRET = 'test-chatgpt-internal-secret';
const originalFetch = global.fetch;

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const createPlan = (): ChatGPTPlanSyncRequest => ({
  schemaVersion: 1,
  source: 'chatgpt_project',
  sourcePlanId: 'd1-five-week-cycle',
  plan: {
    name: 'D1 五周力量周期',
    durationWeeks: 5,
    weeks: Array.from({ length: 5 }, (_, weekIndex) => ({
      weekNumber: weekIndex + 1,
      name: weekIndex === 4 ? 'Deload' : `Week ${weekIndex + 1}`,
      days: Array.from({ length: 4 }, (_, dayIndex) => ({
        dayNumber: dayIndex + 1,
        name: `Day ${dayIndex + 1}`,
        exercises: [
          {
            name: 'Squat',
            liftFamily: 'squat',
            sets: weekIndex === 4
              ? [{ setRole: 'deload', sets: 2, reps: 5, targetRpe: 6, percentage: 60 }]
              : [
                { setRole: 'top_single', sets: 1, reps: 1, targetRpe: 8, percentage: 88 },
                { setRole: 'backoff', sets: 3, reps: 5, targetRpe: 7, percentage: 75 },
              ],
          },
          { name: 'Row', liftFamily: 'accessory', sets: [{ setRole: 'accessory', sets: 3, reps: 10, weightKg: 30 }] },
        ],
      })),
    })),
  },
});

const json = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), {
  status,
  headers: { 'content-type': 'application/json' },
});

const fakeInboxWorker = () => {
  const records = new Map<string, PendingChatGPTPlanRecord>();
  const byIdempotencyKey = new Map<string, string>();

  const fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${INTERNAL_SECRET}`);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    const path = url.pathname;
    if (path.endsWith('/lookup')) {
      const key = body?.idempotencyKey as string;
      const syncId = byIdempotencyKey.get(key);
      return json(syncId ? clone(records.get(syncId)) : null);
    }
    if (path.endsWith('/pending')) {
      return json(Array.from(records.values()).filter((record) => record.status === 'pending').map(clone));
    }
    if ((path.endsWith('/plans') || path.endsWith('/plans/')) && init?.method === 'POST') {
      const incoming = clone(body) as unknown as PendingChatGPTPlanRecord;
      const existingId = byIdempotencyKey.get(incoming.idempotencyKey);
      if (existingId) return json({ record: clone(records.get(existingId)), created: false });
      records.set(incoming.syncId, incoming);
      byIdempotencyKey.set(incoming.idempotencyKey, incoming.syncId);
      return json({ record: clone(incoming), created: true }, 201);
    }
    const match = path.match(/\/plans\/([^/]+)(\/ack)?$/);
    const syncId = match?.[1] ? decodeURIComponent(match[1]) : undefined;
    const record = syncId ? records.get(syncId) : undefined;
    if (!record) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
    if (!match?.[2]) return json(clone(record));
    const ack = body as { importedAt: string; localPlanId: string; savedWeekCount: number };
    if (record.status === 'imported') {
      if (record.localPlanId === ack.localPlanId && record.savedWeekCount === ack.savedWeekCount) return json({ record: clone(record), idempotent: true });
      return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
    }
    record.status = 'imported';
    record.importedAt = ack.importedAt;
    record.localPlanId = ack.localPlanId;
    record.savedWeekCount = ack.savedWeekCount;
    return json({ record: clone(record), idempotent: false });
  });
  return { fetch, records };
};

describe('Cloudflare D1 ChatGPT inbox storage adapter', () => {
  afterEach(() => { global.fetch = originalFetch; });

  it('persists every field of a five-week plan and handles unique-key recovery and ack semantics', async () => {
    const worker = fakeInboxWorker();
    global.fetch = worker.fetch as typeof global.fetch;
    let sequence = 0;
    const service = createChatGPTPlanSyncService({
      storage: new CloudflareD1ChatGPTPlanStorage(WORKER_URL, INTERNAL_SECRET),
      createSyncId: () => `sync_${++sequence}`,
      now: () => '2026-07-27T03:00:00.000Z',
    });
    const plan = createPlan();

    const [first, duplicate] = await Promise.all([
      service.receive(plan, 'same-key'),
      service.receive(clone(plan), 'same-key'),
    ]);
    expect(first.record.syncId).toBe(duplicate.record.syncId);
    expect(worker.records.size).toBe(1);
    const [pending] = await service.listPending();
    if (!pending || pending.payload.kind !== 'structured_plan') throw new Error('Expected structured test record');
    const storedPlan = pending.payload.request.plan;
    expect(storedPlan.weeks).toHaveLength(5);
    expect(storedPlan.weeks[4].days[0].exercises[0].sets[0]).toMatchObject({ setRole: 'deload', targetRpe: 6 });
    expect(storedPlan.weeks[0].days).toHaveLength(4);
    expect(storedPlan.weeks[0].days[0].exercises).toHaveLength(2);

    const changed = clone(plan);
    changed.plan.weeks[0].days[0].exercises[1].sets[0].weightKg = 32.5;
    await expect(service.receive(changed, 'same-key')).rejects.toThrow('different payload');

    await expect(service.acknowledge(first.record.syncId, {
      status: 'imported', localPlanId: 'local-plan-1', savedWeekCount: 1,
    })).rejects.toThrow('savedWeekCount');
    expect((await service.listPending())).toHaveLength(1);

    const ack = { status: 'imported' as const, localPlanId: 'local-plan-1', savedWeekCount: 5 };
    await expect(service.acknowledge(first.record.syncId, ack)).resolves.toMatchObject({ idempotent: false });
    await expect(service.acknowledge(first.record.syncId, ack)).resolves.toMatchObject({ idempotent: true });
    await expect(service.acknowledge(first.record.syncId, { ...ack, localPlanId: 'other-local-plan' })).rejects.toThrow('different import details');
    await expect(service.listPending()).resolves.toEqual([]);
  });

  it('fails closed when the Worker is unavailable', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('network unavailable')) as typeof global.fetch;
    const storage = new CloudflareD1ChatGPTPlanStorage(WORKER_URL, INTERNAL_SECRET);
    await expect(storage.findPending()).rejects.toBeInstanceOf(DurableStorageUnavailableError);
  });
});
