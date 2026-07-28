import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ChatGPTPlanStorage, PendingChatGPTPlanRecord } from '../../backend/src/chatgptPlanSync/contract';
import type {
  ChatGPTPlanStagingStorage,
  ChatGPTPlanUploadManifest,
} from '../../backend/src/chatgptPlanSync/stagingContract';
import type { Env } from '../../backend/src/index';
import { createChatGPTActionRoutes } from '../../backend/src/routes/chatgptAction';
import type { ChatGPTPlanSyncRequest, ChatGPTTrainingWeek } from '../../src/services/chatgptPlanSyncTypes';

const WRITE_SECRET = 'test-preview-staged-action-write-secret';
const FIXTURE_PATH = join(process.cwd(), 'tests/fixtures/chatgpt-action-preview-plan.json');

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const fixture = (): ChatGPTPlanSyncRequest => JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as ChatGPTPlanSyncRequest;

class InMemoryInboxStorage implements ChatGPTPlanStorage {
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

class InMemoryStagingStorage implements ChatGPTPlanStagingStorage {
  readonly manifests = new Map<string, ChatGPTPlanUploadManifest>();
  readonly weeks = new Map<string, ChatGPTTrainingWeek>();
  readonly existingSnapshotKeys = ['snapshots/preexisting.json'];

  async getManifest(uploadId: string) { return this.manifests.get(uploadId) ? clone(this.manifests.get(uploadId)) : null; }
  async putManifest(manifest: ChatGPTPlanUploadManifest) { this.manifests.set(manifest.uploadId, clone(manifest)); }
  async getWeek(uploadId: string, weekNumber: number) { return this.weeks.get(`${uploadId}/${weekNumber}`) ? clone(this.weeks.get(`${uploadId}/${weekNumber}`)) : null; }
  async putWeek(uploadId: string, week: ChatGPTTrainingWeek) { this.weeks.set(`${uploadId}/${week.weekNumber}`, clone(week)); }
  keys() {
    return [
      ...Array.from(this.manifests.keys()).map((uploadId) => `chatgpt-plan-staging/${uploadId}/manifest.json`),
      ...Array.from(this.weeks.keys()).map((key) => `chatgpt-plan-staging/${key}.json`),
    ];
  }
}

const createApp = () => {
  const inbox = new InMemoryInboxStorage();
  const staging = new InMemoryStagingStorage();
  const logs: unknown[] = [];
  let sequence = 0;
  const app = createChatGPTActionRoutes({
    createStorage: () => inbox,
    createStagingStorage: () => staging,
    createSyncId: () => `staged_sync_${++sequence}`,
    now: () => '2026-07-28T00:00:00.000Z',
    log: (event) => logs.push(event),
  });
  const env = { ENVIRONMENT: 'preview', CHATGPT_SYNC_WRITE_SECRET: WRITE_SECRET } as Env;
  return { app, env, inbox, staging, logs };
};

const request = (path: string, method: string, body?: unknown, authorization = `Bearer ${WRITE_SECRET}`) => new Request(
  `https://preview-worker.test${path}`,
  {
    method,
    headers: {
      ...(authorization ? { Authorization: authorization } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  },
);

const call = (app: ReturnType<typeof createChatGPTActionRoutes>, env: Env, value: Request) => app.request(value, undefined, env);

const beginBody = (plan = fixture()) => ({
  schemaVersion: 1 as const,
  source: 'chatgpt_project' as const,
  sourcePlanId: plan.sourcePlanId,
  idempotencyKey: plan.sourcePlanId,
  plan: {
    name: plan.plan.name,
    description: plan.plan.description,
    durationWeeks: plan.plan.durationWeeks,
  },
});

const begin = async (app: ReturnType<typeof createChatGPTActionRoutes>, env: Env, plan = fixture()) => {
  const response = await call(app, env, request('/chatgpt/plan-uploads', 'POST', beginBody(plan)));
  return { response, body: await response.json() as { uploadId: string; expectedWeeks: number; status: string; created: boolean } };
};

const uploadWeek = (app: ReturnType<typeof createChatGPTActionRoutes>, env: Env, uploadId: string, week: ChatGPTTrainingWeek, pathWeekNumber = week.weekNumber) =>
  call(app, env, request(`/chatgpt/plan-uploads/${uploadId}/weeks/${pathWeekNumber}`, 'PUT', week));

describe('Preview ChatGPT weekly staged plan uploads', () => {
  it('requires a Bearer secret before beginning an upload', async () => {
    const { app, env, staging, inbox } = createApp();
    const response = await call(app, env, request('/chatgpt/plan-uploads', 'POST', beginBody(), ''));
    expect(response.status).toBe(401);
    expect(staging.manifests.size).toBe(0);
    expect(inbox.count()).toBe(0);
  });

  it('creates an R2-style manifest idempotently without creating an inbox record', async () => {
    const { app, env, staging, inbox } = createApp();
    const first = await begin(app, env);
    const second = await begin(app, env);
    expect(first.response.status).toBe(201);
    expect(second.response.status).toBe(200);
    expect(second.body.uploadId).toBe(first.body.uploadId);
    expect(first.body).toMatchObject({ expectedWeeks: 5, status: 'uploading', created: true });
    expect(staging.manifests.get(first.body.uploadId)).toMatchObject({
      sourcePlanId: 'test-gpt-action-preview-metadata-v1',
      idempotencyKey: 'test-gpt-action-preview-metadata-v1',
      expectedWeeks: 5,
      status: 'uploading',
      weekPayloadHashes: {},
    });
    expect(inbox.count()).toBe(0);
    expect(staging.keys().every((key) => key.startsWith('chatgpt-plan-staging/'))).toBe(true);
    expect(staging.existingSnapshotKeys).toEqual(['snapshots/preexisting.json']);

    const changedHeader = fixture();
    changedHeader.plan.name = 'Changed synthetic staged header';
    expect((await call(app, env, request('/chatgpt/plan-uploads', 'POST', beginBody(changedHeader)))).status).toBe(409);
    expect(staging.manifests.size).toBe(1);

    const oversizedBegin = beginBody();
    (oversizedBegin.plan as { weeks?: unknown }).weeks = fixture().plan.weeks;
    expect((await call(app, env, request('/chatgpt/plan-uploads', 'POST', oversizedBegin))).status).toBe(400);
    expect(staging.manifests.size).toBe(1);
  });

  it('accepts one valid week at a time and makes the same week idempotent without creating a pending record', async () => {
    const { app, env, inbox } = createApp();
    const started = await begin(app, env);
    const week = fixture().plan.weeks[0];
    const first = await uploadWeek(app, env, started.body.uploadId, week);
    const repeat = await uploadWeek(app, env, started.body.uploadId, clone(week));
    expect(first.status).toBe(201);
    await expect(first.json()).resolves.toMatchObject({ receivedWeeks: [1], remainingWeeks: [2, 3, 4, 5], idempotent: false });
    expect(repeat.status).toBe(200);
    await expect(repeat.json()).resolves.toMatchObject({ receivedWeeks: [1], idempotent: true });
    expect(inbox.count()).toBe(0);
  });

  it('rejects different, mismatched, and out-of-range weeks without changing the staged week or inbox', async () => {
    const { app, env, inbox } = createApp();
    const started = await begin(app, env);
    const week = fixture().plan.weeks[0];
    await uploadWeek(app, env, started.body.uploadId, week);

    const changed = clone(week);
    changed.days[0].exercises[0].sets[0].notes = 'conflicting synthetic note';
    expect((await uploadWeek(app, env, started.body.uploadId, changed)).status).toBe(409);
    expect((await uploadWeek(app, env, started.body.uploadId, week, 2)).status).toBe(409);
    expect((await uploadWeek(app, env, started.body.uploadId, { ...clone(week), weekNumber: 6 }, 6)).status).toBe(409);
    const invalid = clone(week);
    invalid.days = [];
    expect((await uploadWeek(app, env, started.body.uploadId, invalid, 2)).status).toBe(400);
    expect(inbox.count()).toBe(0);
  });

  it('blocks finalize with INCOMPLETE_UPLOAD and never writes D1 when Week 4 is absent', async () => {
    const { app, env, inbox } = createApp();
    const plan = fixture();
    const started = await begin(app, env, plan);
    for (const week of [plan.plan.weeks[0], plan.plan.weeks[1], plan.plan.weeks[2], plan.plan.weeks[4]]) {
      expect((await uploadWeek(app, env, started.body.uploadId, week)).status).toBe(201);
    }
    const finalize = await call(app, env, request(`/chatgpt/plan-uploads/${started.body.uploadId}/finalize`, 'POST'));
    expect(finalize.status).toBe(409);
    await expect(finalize.json()).resolves.toEqual({
      success: false,
      error: { code: 'INCOMPLETE_UPLOAD', message: 'Plan upload is missing required weeks', missingWeeks: [4] },
    });
    expect(inbox.count()).toBe(0);
  });

  it('finalizes all five weeks once, preserves full metadata, and keeps an unrelated imported record unchanged', async () => {
    const { app, env, inbox, staging } = createApp();
    const imported = fixture();
    imported.sourcePlanId = 'existing-imported-staged-fixture';
    await inbox.createIfAbsent({
      syncId: 'existing_imported', sourcePlanId: imported.sourcePlanId, idempotencyKey: 'existing-imported',
      payloadHash: 'a'.repeat(64), payload: imported, status: 'imported', createdAt: '2026-07-27T00:00:00.000Z',
      importedAt: '2026-07-27T00:00:01.000Z', localPlanId: 'local-imported-fixture', savedWeekCount: 5,
    });
    const plan = fixture();
    const started = await begin(app, env, plan);
    for (const week of plan.plan.weeks) expect((await uploadWeek(app, env, started.body.uploadId, week)).status).toBe(201);

    const finalized = await call(app, env, request(`/chatgpt/plan-uploads/${started.body.uploadId}/finalize`, 'POST'));
    expect(finalized.status).toBe(201);
    await expect(finalized.json()).resolves.toMatchObject({
      success: true, syncId: 'staged_sync_1', status: 'pending', weekCount: 5, created: true, idempotent: false,
    });
    expect(inbox.count()).toBe(2);
    const pending = await inbox.findBySyncId('staged_sync_1');
    expect(pending).toMatchObject({ status: 'pending' });
    expect(pending?.payload.plan.weeks).toHaveLength(5);
    expect(pending?.payload.plan.weeks[4]).toMatchObject({ name: 'Week 5 Deload' });
    expect(pending?.payload.plan.weeks[0].days[0].exercises[0]).toMatchObject({ variation: 'TEST paused', notes: 'TEST exercise note 1.' });
    expect(pending?.payload.plan.weeks[0].days[0].exercises[0].sets[0]).toMatchObject({ restSeconds: 240, notes: 'TEST top single note.' });
    expect(await inbox.findBySyncId('existing_imported')).toMatchObject({ status: 'imported', localPlanId: 'local-imported-fixture' });
    expect(staging.manifests.get(started.body.uploadId)).toMatchObject({ status: 'finalized', finalSyncId: 'staged_sync_1' });
  });

  it('returns the same syncId on repeated finalize and does not create another pending record', async () => {
    const { app, env, inbox } = createApp();
    const plan = fixture();
    const started = await begin(app, env, plan);
    for (const week of plan.plan.weeks) await uploadWeek(app, env, started.body.uploadId, week);
    const first = await call(app, env, request(`/chatgpt/plan-uploads/${started.body.uploadId}/finalize`, 'POST'));
    const second = await call(app, env, request(`/chatgpt/plan-uploads/${started.body.uploadId}/finalize`, 'POST'));
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toMatchObject({
      syncId: 'staged_sync_1', status: 'pending', created: false, idempotent: true,
    });
    expect(inbox.count()).toBe(1);
  });

  it('keeps staged logs free of secrets, idempotency keys, and weekly payload text', async () => {
    const { app, env, logs } = createApp();
    const started = await begin(app, env);
    await uploadWeek(app, env, started.body.uploadId, fixture().plan.weeks[0]);
    const rendered = JSON.stringify(logs);
    expect(rendered).toContain('durationMs');
    expect(rendered).not.toContain(WRITE_SECRET);
    expect(rendered).not.toContain('test-gpt-action-preview-metadata-v1');
    expect(rendered).not.toContain('TEST top single note.');
  });
});
