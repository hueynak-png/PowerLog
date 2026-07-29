import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ChatGPTPlanStorage, PendingChatGPTPlanRecord } from '../../backend/src/chatgptPlanSync/contract';
import type { Env } from '../../backend/src/index';
import { createChatGPTActionRoutes } from '../../backend/src/routes/chatgptAction';
import type { ChatGPTPlanSyncRequest } from '../../src/services/chatgptPlanSyncTypes';

const WRITE_SECRET = 'test-preview-action-write-secret';
const FIXTURE_PATH = join(process.cwd(), 'tests/fixtures/chatgpt-action-preview-plan.json');

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const fixture = (): ChatGPTPlanSyncRequest => JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as ChatGPTPlanSyncRequest;

class InMemoryActionStorage implements ChatGPTPlanStorage {
  private readonly records = new Map<string, PendingChatGPTPlanRecord>();
  private readonly idempotencyKeys = new Map<string, string>();

  async findByIdempotencyKey(idempotencyKey: string) {
    const syncId = this.idempotencyKeys.get(idempotencyKey);
    return syncId ? this.records.get(syncId) ?? null : null;
  }

  async createIfAbsent(record: PendingChatGPTPlanRecord) {
    const existing = await this.findByIdempotencyKey(record.idempotencyKey);
    if (existing) return { record: existing, created: false };
    this.records.set(record.syncId, clone(record));
    this.idempotencyKeys.set(record.idempotencyKey, record.syncId);
    return { record, created: true };
  }

  async findPending() { return Array.from(this.records.values()).filter((record) => record.status === 'pending'); }
  async findBySyncId(syncId: string) { return this.records.get(syncId) ?? null; }
  async update(record: PendingChatGPTPlanRecord) { this.records.set(record.syncId, clone(record)); }
  count() { return this.records.size; }
  all() { return Array.from(this.records.values()); }
}

const createApp = (
  storage = new InMemoryActionStorage(),
  secret: string | null = WRITE_SECRET,
  logs: unknown[] = [],
  environment = 'preview',
) => {
  let sequence = 0;
  const app = createChatGPTActionRoutes({
    createStorage: () => storage,
    createSyncId: () => `action_sync_${++sequence}`,
    now: () => '2026-07-28T00:00:00.000Z',
    log: (event) => logs.push(event),
  });
  const env = {
    ENVIRONMENT: environment,
    ...(secret === null ? {} : { CHATGPT_SYNC_WRITE_SECRET: secret }),
  } as Env;
  return { app, env, storage, logs };
};

const actionRequest = (
  payload: unknown,
  {
    authorization = `Bearer ${WRITE_SECRET}`,
    contentType = 'application/json',
    idempotencyKey = 'test-action-revision-v1',
    method = 'POST',
    rawBody,
    extraHeaders = {},
  }: {
    authorization?: string;
    contentType?: string;
    idempotencyKey?: string | null;
    method?: string;
    rawBody?: string;
    extraHeaders?: Record<string, string>;
  } = {},
): Request => new Request('https://preview-worker.test/chatgpt/plans', {
  method,
  headers: {
    ...(authorization ? { Authorization: authorization } : {}),
    ...(contentType ? { 'Content-Type': contentType } : {}),
    ...(idempotencyKey === null ? {} : { 'Idempotency-Key': idempotencyKey }),
    ...extraHeaders,
  },
  ...(method === 'GET' ? {} : { body: rawBody ?? JSON.stringify(payload) }),
});

const callAction = (app: ReturnType<typeof createChatGPTActionRoutes>, env: Env, request: Request) => app.request(request, undefined, env);

const planText = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  source: 'chatgpt_project',
  sourcePlanId: 'test-plan-text-v1',
  idempotencyKey: 'test-plan-text-v1',
  planName: 'TEST 5-Week Text Plan',
  durationWeeks: 5,
  planText: 'Plan: TEST 5-Week Text Plan\nWeek 1\nDay 1 — Squat\n- Squat: 3x5 @ RPE 7\nWeek 2\nDay 1 — Bench\n- Bench: 3x5 @ RPE 7\nWeek 3\nDay 1 — Deadlift\n- Deadlift: 3x5 @ RPE 7\nWeek 4\nDay 1 — Row\n- Row: 3x8 @ RPE 7\nWeek 5 — Deload\nDay 1 — Squat\n- Squat: 2x5 @ RPE 6',
  ...overrides,
});

const planTextRequest = (payload: unknown, authorization = `Bearer ${WRITE_SECRET}`): Request => new Request('https://preview-worker.test/chatgpt/plan-text', {
  method: 'POST',
  headers: { Authorization: authorization, 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});

describe('Preview-only ChatGPT Action ingress', () => {
  it('fails closed for missing or incorrect bearer credentials without creating a record', async () => {
    const { app, env, storage } = createApp();
    for (const authorization of ['', 'Bearer incorrect-preview-secret']) {
      const response = await callAction(app, env, actionRequest(fixture(), { authorization }));
      await expect(response.json()).resolves.toEqual({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Invalid action credentials' },
      });
      expect(response.status).toBe(401);
    }
    expect(storage.count()).toBe(0);
  });

  it('fails closed when the Preview Worker has no action secret configured', async () => {
    const { app, env, storage } = createApp(undefined, null);
    const response = await callAction(app, env, actionRequest(fixture()));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: 'ACTION_NOT_CONFIGURED', message: 'GPT action ingress is unavailable' },
    });
    expect(storage.count()).toBe(0);
  });

  it('allows raw plan text only in the explicit production allowlist while legacy action routes remain Preview-only', async () => {
    const { app, env, storage } = createApp(undefined, WRITE_SECRET, [], 'production');
    const textResponse = await callAction(app, env, planTextRequest(planText()));
    expect(textResponse.status).toBe(201);
    await expect(textResponse.json()).resolves.toMatchObject({ success: true, status: 'pending' });

    const legacyResponse = await callAction(app, env, actionRequest(fixture()));
    expect(legacyResponse.status).toBe(503);
    expect(storage.count()).toBe(1);
  });

  it.each(['', 'development', 'test', 'staging'])('fails closed for raw plan text in %p environments', async (environment) => {
    const { app, env, storage } = createApp(undefined, WRITE_SECRET, [], environment);
    const response = await callAction(app, env, planTextRequest(planText()));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: { code: 'ACTION_NOT_CONFIGURED' } });
    expect(storage.count()).toBe(0);
  });

  it('allows only POST at the public action route', async () => {
    const { app, env, storage } = createApp();
    const response = await callAction(app, env, actionRequest(undefined, { method: 'GET' }));
    expect(response.status).toBe(405);
    const pending = await app.request('https://preview-worker.test/chatgpt/plans/pending', undefined, env);
    const ack = await app.request('https://preview-worker.test/chatgpt/plans/any-sync-id/ack', { method: 'POST' }, env);
    expect(pending.status).toBe(404);
    expect(ack.status).toBe(404);
    expect(storage.count()).toBe(0);
  });

  it('requires JSON and a bounded idempotency header before decoding the plan', async () => {
    const { app, env, storage } = createApp();
    const textResponse = await callAction(app, env, actionRequest(fixture(), { contentType: 'text/plain' }));
    expect(textResponse.status).toBe(415);
    const missingKeyResponse = await callAction(app, env, actionRequest(fixture(), { idempotencyKey: null }));
    expect(missingKeyResponse.status).toBe(400);
    const tooLongKeyResponse = await callAction(app, env, actionRequest(fixture(), { idempotencyKey: 'x'.repeat(513) }));
    expect(tooLongKeyResponse.status).toBe(400);
    expect(storage.count()).toBe(0);
  });

  it('rejects malformed or invalid plans atomically, including inconsistent and overlong durations', async () => {
    const { app, env, storage } = createApp();
    const malformed = await callAction(app, env, actionRequest(undefined, { rawBody: '{' }));
    expect(malformed.status).toBe(400);

    const durationMismatch = fixture();
    durationMismatch.plan.durationWeeks = 4;
    const mismatch = await callAction(app, env, actionRequest(durationMismatch, { idempotencyKey: 'invalid-duration' }));
    expect(mismatch.status).toBe(400);
    await expect(mismatch.json()).resolves.toMatchObject({ error: { code: 'INVALID_PLAN', path: 'plan.durationWeeks' } });

    const tooLong = fixture();
    tooLong.plan.durationWeeks = 53;
    tooLong.plan.weeks = Array.from({ length: 53 }, (_, index) => ({ ...clone(tooLong.plan.weeks[index % 5]), weekNumber: index + 1 }));
    const overlong = await callAction(app, env, actionRequest(tooLong, { idempotencyKey: 'invalid-53-weeks' }));
    expect(overlong.status).toBe(400);
    expect(storage.count()).toBe(0);
  });

  it('creates exactly one pending five-week, twenty-day plan and preserves every required metadata field', async () => {
    const { app, env, storage } = createApp();
    const response = await callAction(app, env, actionRequest(fixture()));
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      success: true,
      syncId: 'action_sync_1',
      status: 'pending',
      planName: 'TEST GPT Action Preview Metadata Plan',
      weekCount: 5,
      created: true,
      idempotent: false,
    });

    const [record] = storage.all();
    expect(record.status).toBe('pending');
    expect(record.localPlanId).toBeUndefined();
    expect(record.payload.kind).toBe('structured_plan');
    if (record.payload.kind !== 'structured_plan') throw new Error('Expected structured test record');
    const storedPlan = record.payload.request.plan;
    expect(storedPlan.weeks).toHaveLength(5);
    expect(storedPlan.weeks.reduce((count, week) => count + week.days.length, 0)).toBe(20);
    expect(storedPlan.weeks[4]).toMatchObject({ name: 'Week 5 Deload' });
    const firstExercise = storedPlan.weeks[0].days[0].exercises[0];
    expect(firstExercise).toMatchObject({ variation: 'TEST paused', notes: 'TEST exercise note 1.' });
    expect(firstExercise.sets).toEqual(expect.arrayContaining([
      expect.objectContaining({ setRole: 'top_single', targetRpe: 8, percentage: 88, weightKg: 180, restSeconds: 240 }),
      expect.objectContaining({ setRole: 'top_set', targetRpe: 7.5, percentage: 78, weightKg: 155, restSeconds: 180 }),
      expect.objectContaining({ setRole: 'backoff', targetRpe: 7, percentage: 70, weightKg: 140, restSeconds: 150 }),
    ]));
  });

  it('returns the same pending sync record for a semantic duplicate and never creates a second record', async () => {
    const { app, env, storage } = createApp();
    const first = await callAction(app, env, actionRequest(fixture()));
    const second = await callAction(app, env, actionRequest(clone(fixture())));
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toMatchObject({
      success: true, syncId: 'action_sync_1', status: 'pending', created: false, idempotent: true,
    });
    expect(storage.count()).toBe(1);
  });

  it('returns 409 for a changed payload under the same revision key and leaves the original and unrelated imported records untouched', async () => {
    const { app, env, storage } = createApp();
    const imported = fixture();
    imported.sourcePlanId = 'preexisting-imported-test-only';
    await storage.createIfAbsent({
      syncId: 'preexisting_imported', sourcePlanId: imported.sourcePlanId, idempotencyKey: 'existing-imported',
      payloadHash: 'a'.repeat(64), payload: { kind: 'structured_plan', request: imported }, status: 'imported', createdAt: '2026-07-27T00:00:00.000Z',
      importedAt: '2026-07-27T00:00:01.000Z', localPlanId: 'local_imported_fixture', savedWeekCount: 5,
    });
    const initial = fixture();
    await callAction(app, env, actionRequest(initial));
    const changed = clone(initial);
    changed.plan.weeks[0].days[0].exercises[0].sets[0].notes = 'Changed TEST note must conflict.';
    const conflict = await callAction(app, env, actionRequest(changed));
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toEqual({
      success: false,
      error: { code: 'IDEMPOTENCY_CONFLICT', message: 'This plan revision key was already used for different content' },
    });
    expect(storage.count()).toBe(2);
    expect(await storage.findBySyncId('action_sync_1')).toMatchObject({ status: 'pending' });
    expect(await storage.findBySyncId('preexisting_imported')).toMatchObject({ status: 'imported', localPlanId: 'local_imported_fixture' });
  });

  it('rejects bodies above 256 KiB before a pending record can be created', async () => {
    const { app, env, storage } = createApp();
    const response = await callAction(app, env, actionRequest(fixture(), {
      rawBody: 'x'.repeat(256 * 1024 + 1),
      extraHeaders: { 'Content-Length': String(256 * 1024 + 1) },
    }));
    expect(response.status).toBe(413);
    expect(storage.count()).toBe(0);
  });

  it('emits only safe structured log fields and never exposes the secret, idempotency key, or payload notes', async () => {
    const logs: unknown[] = [];
    const { app, env } = createApp(undefined, WRITE_SECRET, logs);
    await callAction(app, env, actionRequest(fixture(), { idempotencyKey: 'sensitive-revision-key' }));
    expect(logs).toHaveLength(1);
    const rendered = JSON.stringify(logs);
    expect(rendered).toContain('action_sync_1');
    expect(rendered).toContain('sourcePlanIdHash');
    expect(rendered).toContain('durationMs');
    expect(rendered).not.toContain(WRITE_SECRET);
    expect(rendered).not.toContain('sensitive-revision-key');
    expect(rendered).not.toContain('TEST top single note.');
  });

  it('validates raw plan text, normalizes its idempotency payload, and never imports it automatically', async () => {
    const { app, env, storage } = createApp();
    expect((await callAction(app, env, planTextRequest(planText(), ''))).status).toBe(401);
    expect((await callAction(app, env, planTextRequest({ ...planText(), planText: undefined }))).status).toBe(400);
    expect((await callAction(app, env, planTextRequest({ ...planText(), planText: 42 }))).status).toBe(400);
    expect((await callAction(app, env, planTextRequest({ ...planText(), planText: `${planText().planText}\n...` }))).status).toBe(400);
    expect((await callAction(app, env, planTextRequest({ ...planText(), planText: 'Week 1\nDay 1\n其余周类似' }))).status).toBe(400);
    const tooLarge = await callAction(app, env, planTextRequest({ ...planText(), planText: `Week 1\n${'x'.repeat(64 * 1024)}` }));
    expect(tooLarge.status).toBe(413);

    const first = await callAction(app, env, planTextRequest(planText({ planText: 'Week 1  \r\nDay 1\r\n- Squat 3x5\r\nWeek 2\r\nDay 1\r\n- Bench 3x5\r\nWeek 3\r\nDay 1\r\n- Deadlift 3x5\r\nWeek 4\r\nDay 1\r\n- Row 3x8\r\nWeek 5 Deload\r\nDay 1\r\n- Squat 2x5' })));
    expect(first.status).toBe(201);
    await expect(first.json()).resolves.toMatchObject({ success: true, status: 'pending', expectedWeekCount: 5, created: true, idempotent: false });
    const duplicate = await callAction(app, env, planTextRequest(planText({ planText: 'Week 1\nDay 1\n- Squat 3x5\nWeek 2\nDay 1\n- Bench 3x5\nWeek 3\nDay 1\n- Deadlift 3x5\nWeek 4\nDay 1\n- Row 3x8\nWeek 5 Deload\nDay 1\n- Squat 2x5' })));
    expect(duplicate.status).toBe(200);
    await expect(duplicate.json()).resolves.toMatchObject({ created: false, idempotent: true, syncId: 'action_sync_1' });
    expect(storage.count()).toBe(1);
    const [record] = storage.all();
    expect(record).toMatchObject({ status: 'pending', payload: { kind: 'raw_plan_text', durationWeeks: 5 } });
    expect(record.importedAt).toBeUndefined();
    expect((await callAction(app, env, planTextRequest(planText({ planText: `${planText().planText}\nChanged` })))).status).toBe(409);
  });
});
