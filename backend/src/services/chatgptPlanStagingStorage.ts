import type { ChatGPTTrainingWeek } from '../../../src/services/chatgptPlanSyncTypes';
import {
  PlanStagingStorageError,
  type ChatGPTPlanStagingStorage,
  type ChatGPTPlanUploadManifest,
} from '../chatgptPlanSync/stagingContract';
import type { Env } from '../index';

const STAGING_PREFIX = 'chatgpt-plan-staging';
type R2JsonObject = NonNullable<Awaited<ReturnType<Env['SYNC_SNAPSHOTS']['get']>>>;

export const chatGPTPlanStagingKeys = {
  manifest: (uploadId: string) => `${STAGING_PREFIX}/${uploadId}/manifest.json`,
  week: (uploadId: string, weekNumber: number) => `${STAGING_PREFIX}/${uploadId}/weeks/${weekNumber}.json`,
};

const parseJsonObject = async <T>(object: R2JsonObject): Promise<T> => {
  try { return JSON.parse(await object.text()) as T; } catch { throw new PlanStagingStorageError(); }
};

export class R2ChatGPTPlanStagingStorage implements ChatGPTPlanStagingStorage {
  constructor(private readonly bucket: Env['SYNC_SNAPSHOTS']) {}

  async getManifest(uploadId: string): Promise<ChatGPTPlanUploadManifest | null> {
    try {
      const object = await this.bucket.get(chatGPTPlanStagingKeys.manifest(uploadId));
      return object ? await parseJsonObject<ChatGPTPlanUploadManifest>(object) : null;
    } catch (error) {
      if (error instanceof PlanStagingStorageError) throw error;
      throw new PlanStagingStorageError();
    }
  }

  async putManifest(manifest: ChatGPTPlanUploadManifest): Promise<void> {
    try {
      await this.bucket.put(chatGPTPlanStagingKeys.manifest(manifest.uploadId), JSON.stringify(manifest));
    } catch { throw new PlanStagingStorageError(); }
  }

  async getWeek(uploadId: string, weekNumber: number): Promise<ChatGPTTrainingWeek | null> {
    try {
      const object = await this.bucket.get(chatGPTPlanStagingKeys.week(uploadId, weekNumber));
      return object ? await parseJsonObject<ChatGPTTrainingWeek>(object) : null;
    } catch (error) {
      if (error instanceof PlanStagingStorageError) throw error;
      throw new PlanStagingStorageError();
    }
  }

  async putWeek(uploadId: string, week: ChatGPTTrainingWeek): Promise<void> {
    try {
      await this.bucket.put(chatGPTPlanStagingKeys.week(uploadId, week.weekNumber), JSON.stringify(week));
    } catch { throw new PlanStagingStorageError(); }
  }
}
