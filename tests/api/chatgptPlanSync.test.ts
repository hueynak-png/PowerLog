import { createChatGPTPlanHandlers } from '../../server/chatgptPlanSync/handlers';
import { createChatGPTPlanSyncService } from '../../server/chatgptPlanSync/service';
import type { ChatGPTPlanStorage } from '../../server/chatgptPlanSync/storage';
import type { ChatGPTPlanSyncRequest, PendingChatGPTPlanRecord } from '../../server/chatgptPlanSync/types';
import { InvalidPlanError, validateChatGPTPlanSyncRequest } from '../../server/chatgptPlanSync/validate';
import plansRoute from '../../api/sync/chatgpt/plans';
import pendingRoute from '../../api/sync/chatgpt/plans/pending';
import ackRoute from '../../api/sync/chatgpt/plans/[syncId]/ack';

const WRITE_SECRET = 'chatgpt-write-secret';
const READ_CODE = 'ironbase-read-code';

class InMemoryPlanStorage implements ChatGPTPlanStorage {
  private readonly records = new Map<string, PendingChatGPTPlanRecord>();
  private readonly byKey = new Map<string, string>();

  async findByIdempotencyKey(idempotencyKey: string) {
    const syncId = this.byKey.get(idempotencyKey);
    return syncId ? this.records.get(syncId) ?? null : null;
  }

  async createIfAbsent(record: PendingChatGPTPlanRecord) {
    const existing = await this.findByIdempotencyKey(record.idempotencyKey);
    if (existing) return { record: existing, created: false };
    this.records.set(record.syncId, record);
    this.byKey.set(record.idempotencyKey, record.syncId);
    return { record, created: true };
  }

  async findPending() {
    return Array.from(this.records.values()).filter((record) => record.status === 'pending');
  }

  async findBySyncId(syncId: string) {
    return this.records.get(syncId) ?? null;
  }

  async update(record: PendingChatGPTPlanRecord) {
    this.records.set(record.syncId, record);
  }

  count() { return this.records.size; }
}

const createPlan = (): ChatGPTPlanSyncRequest => ({
  schemaVersion: 1,
  source: 'chatgpt_project',
  sourcePlanId: 'strength-cycle-2026-07-v1',
  plan: {
    name: '5周力量训练周期',
    description: 'Retain strength while cutting.',
    durationWeeks: 5,
    weeks: Array.from({ length: 5 }, (_, index) => ({
      weekNumber: index + 1,
      name: index === 4 ? 'Deload' : `Week ${index + 1}`,
      days: [1, 2, 3, 4].map((dayNumber) => ({
        dayNumber,
        name: `Day ${dayNumber}`,
        exercises: [{
          name: dayNumber === 1 ? 'Competition squat' : 'Row',
          liftFamily: dayNumber === 1 ? 'squat' : 'accessory',
          variation: dayNumber === 1 ? 'high bar' : undefined,
          sets: index === 4
            ? [{ setRole: 'deload', sets: 2, reps: 5, targetRpe: 6, percentage: 60 }]
            : [
              { setRole: 'top_single', sets: 1, reps: 1, targetRpe: 8, percentage: 88 },
              { setRole: 'backoff', sets: 3, reps: 5, targetRpe: 7, percentage: 75 },
            ],
        }],
      })),
    })),
  },
});

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const expectInvalid = (mutate: (plan: ChatGPTPlanSyncRequest) => void, expectedPath: string) => {
  const plan = createPlan();
  mutate(plan);
  expect(() => validateChatGPTPlanSyncRequest(plan)).toThrow(InvalidPlanError);
  try { validateChatGPTPlanSyncRequest(plan); } catch (error) {
    expect((error as InvalidPlanError).path).toBe(expectedPath);
  }
};

describe('ChatGPT training plan inbox validation', () => {
  it('accepts a full five-week plan without dropping any weeks', () => {
    const plan = createPlan();
    expect(validateChatGPTPlanSyncRequest(plan).plan.weeks).toHaveLength(5);
  });

  const invalidCases: Array<[(plan: ChatGPTPlanSyncRequest) => void, string]> = [
    [(plan) => { plan.plan.durationWeeks = 4; }, 'plan.durationWeeks'],
    [(plan) => { plan.plan.weeks = [plan.plan.weeks[0]]; }, 'plan.durationWeeks'],
    [(plan) => { plan.plan.weeks[1].weekNumber = 1; }, 'plan.weeks[1].weekNumber'],
    [(plan) => { plan.plan.weeks[0].days = []; }, 'plan.weeks[0].days'],
    [(plan) => { plan.plan.weeks[0].days[0].exercises = []; }, 'plan.weeks[0].days[0].exercises'],
    [(plan) => { plan.plan.weeks[0].days[0].exercises[0].sets = []; }, 'plan.weeks[0].days[0].exercises[0].sets'],
    [(plan) => { plan.plan.weeks[0].days[0].exercises[0].sets[0].targetRpe = 11; }, 'plan.weeks[0].days[0].exercises[0].sets[0].targetRpe'],
    [(plan) => { plan.plan.weeks[0].days[0].exercises[0].sets[0].weightKg = -1; }, 'plan.weeks[0].days[0].exercises[0].sets[0].weightKg'],
    [(plan) => { (plan.plan.weeks[0].days[0].exercises[0].sets[0] as unknown as { setRole: string }).setRole = 'unknown'; }, 'plan.weeks[0].days[0].exercises[0].sets[0].setRole'],
  ];
  it.each(invalidCases)('rejects an invalid plan atomically', (mutate, expectedPath) => expectInvalid(mutate, expectedPath));
});

describe('ChatGPT training plan inbox handlers', () => {
  const originalWriteSecret = process.env.CHATGPT_SYNC_WRITE_SECRET;
  const originalReadCode = process.env.IRONBASE_PERSONAL_SYNC_CODE;

  let storage: InMemoryPlanStorage;
  let handlers: ReturnType<typeof createChatGPTPlanHandlers>;
  let syncSequence: number;

  const request = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) => new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  beforeEach(() => {
    process.env.CHATGPT_SYNC_WRITE_SECRET = WRITE_SECRET;
    process.env.IRONBASE_PERSONAL_SYNC_CODE = READ_CODE;
    storage = new InMemoryPlanStorage();
    syncSequence = 0;
    handlers = createChatGPTPlanHandlers(createChatGPTPlanSyncService({
      storage,
      createSyncId: () => `sync_${++syncSequence}`,
      now: () => '2026-07-27T03:00:00.000Z',
    }));
  });

  afterAll(() => {
    if (originalWriteSecret === undefined) delete process.env.CHATGPT_SYNC_WRITE_SECRET;
    else process.env.CHATGPT_SYNC_WRITE_SECRET = originalWriteSecret;
    if (originalReadCode === undefined) delete process.env.IRONBASE_PERSONAL_SYNC_CODE;
    else process.env.IRONBASE_PERSONAL_SYNC_CODE = originalReadCode;
  });

  const writeHeaders = (key = 'strength-cycle-2026-07-v1') => ({
    authorization: `Bearer ${WRITE_SECRET}`,
    'idempotency-key': key,
  });
  const readHeaders = () => ({ 'x-ironbase-sync-code': READ_CODE });

  it('rejects missing or incorrect write secrets', async () => {
    expect((await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', createPlan(), { 'idempotency-key': 'a' }))).status).toBe(401);
    expect((await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', createPlan(), {
      authorization: 'Bearer wrong', 'idempotency-key': 'a',
    }))).status).toBe(401);
    expect(storage.count()).toBe(0);
  });

  it('stores, returns, and acknowledges all five weeks with idempotency', async () => {
    const plan = createPlan();
    const createResponse = await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', plan, writeHeaders()));
    expect(createResponse.status).toBe(201);
    await expect(createResponse.json()).resolves.toMatchObject({ syncId: 'sync_1', status: 'pending', weekCount: 5, idempotent: false });

    const repeatResponse = await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', clone(plan), writeHeaders()));
    await expect(repeatResponse.json()).resolves.toMatchObject({ syncId: 'sync_1', idempotent: true });
    expect(storage.count()).toBe(1);

    const pendingResponse = await handlers.pending(request('https://ironbase.test/api/sync/chatgpt/plans/pending', 'GET', undefined, readHeaders()));
    const pending = await pendingResponse.json() as { items: Array<{ status: string; plan: { weeks: unknown[] } }> };
    expect(pending.items).toHaveLength(1);
    expect(pending.items[0].status).toBe('pending');
    expect(pending.items[0].plan.weeks).toHaveLength(5);

    const ack = { status: 'imported', localPlanId: 'plan_local_1', savedWeekCount: 5 };
    const ackResponse = await handlers.acknowledge(request('https://ironbase.test/api/sync/chatgpt/plans/sync_1/ack', 'POST', ack, readHeaders()));
    await expect(ackResponse.json()).resolves.toMatchObject({ status: 'imported', idempotent: false });
    const repeatedAck = await handlers.acknowledge(request('https://ironbase.test/api/sync/chatgpt/plans/sync_1/ack', 'POST', ack, readHeaders()));
    await expect(repeatedAck.json()).resolves.toMatchObject({ status: 'imported', idempotent: true });
    const afterAckPending = await handlers.pending(request('https://ironbase.test/api/sync/chatgpt/plans/pending', 'GET', undefined, readHeaders()));
    await expect(afterAckPending.json()).resolves.toEqual({ success: true, items: [] });
  });

  it('rejects idempotency key reuse with a different payload and never writes invalid data', async () => {
    const valid = createPlan();
    await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', valid, writeHeaders('stable-key')));
    const changed = clone(valid);
    changed.plan.name = 'Changed name';
    expect((await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', changed, writeHeaders('stable-key')))).status).toBe(409);

    const invalid = createPlan();
    invalid.plan.durationWeeks = 4;
    expect((await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', invalid, writeHeaders('invalid-key')))).status).toBe(400);
    expect(storage.count()).toBe(1);
  });

  it('protects pending and ack routes and rejects a mismatched saved week count', async () => {
    expect((await handlers.pending(request('https://ironbase.test/api/sync/chatgpt/plans/pending', 'GET'))).status).toBe(401);
    await handlers.receive(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', createPlan(), writeHeaders()));
    expect((await handlers.acknowledge(request('https://ironbase.test/api/sync/chatgpt/plans/sync_1/ack', 'POST', {
      status: 'imported', localPlanId: 'plan_local_1', savedWeekCount: 4,
    }, readHeaders()))).status).toBe(400);
    expect((await storage.findBySyncId('sync_1'))?.status).toBe('pending');
  });

  it('exposes the three Vercel Functions and fails closed until a durable adapter is approved', async () => {
    expect(typeof plansRoute.fetch).toBe('function');
    expect(typeof pendingRoute.fetch).toBe('function');
    expect(typeof ackRoute.fetch).toBe('function');

    const createResponse = await plansRoute.fetch(request('https://ironbase.test/api/sync/chatgpt/plans', 'POST', createPlan(), writeHeaders()));
    const pendingResponse = await pendingRoute.fetch(request('https://ironbase.test/api/sync/chatgpt/plans/pending', 'GET', undefined, readHeaders()));
    const ackResponse = await ackRoute.fetch(request('https://ironbase.test/api/sync/chatgpt/plans/sync_unknown/ack', 'POST', {
      status: 'imported', localPlanId: 'plan_local_1', savedWeekCount: 5,
    }, readHeaders()));

    expect(createResponse.status).toBe(503);
    expect(pendingResponse.status).toBe(503);
    expect(ackResponse.status).toBe(503);
  });
});
