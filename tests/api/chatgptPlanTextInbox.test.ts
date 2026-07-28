import {
  normalizeChatGPTInboxPayload,
  type ChatGPTPlanStorage,
  type PendingChatGPTPlanRecord,
} from '../../backend/src/chatgptPlanSync/contract';
import { createChatGPTPlanTextInboxService } from '../../backend/src/chatgptPlanSync/planTextService';
import { createChatGPTPlanSyncService } from '../../backend/src/chatgptPlanSync/service';
import { createChatGPTPlanHandlers } from '../../server/chatgptPlanSync/handlers';

const planText = {
  schemaVersion: 1 as const,
  source: 'chatgpt_project' as const,
  sourcePlanId: 'raw-plan-v1',
  idempotencyKey: 'raw-plan-v1',
  planName: 'TEST Raw 5-Week Plan',
  durationWeeks: 5,
  planText: 'Week 1\nDay 1 Squat\nWeek 2\nDay 1 Bench\nWeek 3\nDay 1 Deadlift\nWeek 4\nDay 1 Row\nWeek 5 Deload\nDay 1 Squat',
};

class MemoryStorage implements ChatGPTPlanStorage {
  readonly records = new Map<string, PendingChatGPTPlanRecord>();
  async findByIdempotencyKey(key: string) { return Array.from(this.records.values()).find((record) => record.idempotencyKey === key) ?? null; }
  async createIfAbsent(record: PendingChatGPTPlanRecord) {
    const existing = await this.findByIdempotencyKey(record.idempotencyKey);
    if (existing) return { record: existing, created: false };
    this.records.set(record.syncId, record);
    return { record, created: true };
  }
  async findPending() { return Array.from(this.records.values()).filter((record) => record.status === 'pending'); }
  async findBySyncId(syncId: string) { return this.records.get(syncId) ?? null; }
  async update(record: PendingChatGPTPlanRecord) { this.records.set(record.syncId, record); }
}

describe('ChatGPT inbox payload compatibility and raw text acknowledgement', () => {
  it('reads legacy structured payloads without rewriting them and retains explicit structured payloads', () => {
    const legacy = {
      schemaVersion: 1 as const,
      source: 'chatgpt_project' as const,
      sourcePlanId: 'legacy-v1',
      plan: { name: 'Legacy', durationWeeks: 1, weeks: [{ weekNumber: 1, days: [{ dayNumber: 1, name: 'Day 1', exercises: [{ name: 'Squat', sets: [{ setRole: 'top_set', sets: 1, reps: 1 }] }] }] }] },
    };
    expect(normalizeChatGPTInboxPayload(legacy)).toMatchObject({ kind: 'structured_plan', request: legacy });
    expect(normalizeChatGPTInboxPayload({ kind: 'structured_plan', request: legacy })).toMatchObject({ kind: 'structured_plan', request: legacy });
  });

  it('lists both payload kinds and acknowledges raw text only after the expected week count is provided', async () => {
    const storage = new MemoryStorage();
    const rawService = createChatGPTPlanTextInboxService({
      storage,
      createSyncId: () => 'raw_sync_1',
      now: () => '2026-07-28T00:00:00.000Z',
    });
    const result = await rawService.receive(planText);
    expect(result.record.payload).toMatchObject({ kind: 'raw_plan_text', durationWeeks: 5 });
    const syncService = createChatGPTPlanSyncService({ storage, createSyncId: () => 'unused', now: () => '2026-07-28T00:00:00.000Z' });
    await expect(syncService.acknowledge('raw_sync_1', { status: 'imported', localPlanId: 'local-raw-1', savedWeekCount: 4 })).rejects.toThrow('savedWeekCount');
    await expect(syncService.acknowledge('raw_sync_1', { status: 'imported', localPlanId: 'local-raw-1', savedWeekCount: 5 })).resolves.toMatchObject({ idempotent: false });

    const handlers = createChatGPTPlanHandlers({
      ...syncService,
      async listPending() {
        return [{ ...result.record, syncId: 'raw_pending_1' }];
      },
    });
    const before = process.env.IRONBASE_PERSONAL_SYNC_CODE;
    process.env.IRONBASE_PERSONAL_SYNC_CODE = 'test-code';
    const response = await handlers.pending(new Request('https://ironbase.test/api/sync/chatgpt/plans/pending', { headers: { 'x-ironbase-sync-code': 'test-code' } }));
    await expect(response.json()).resolves.toMatchObject({ items: [{ kind: 'raw_plan_text', planName: planText.planName, durationWeeks: 5, planText: planText.planText }] });
    if (before === undefined) delete process.env.IRONBASE_PERSONAL_SYNC_CODE;
    else process.env.IRONBASE_PERSONAL_SYNC_CODE = before;
  });
});
