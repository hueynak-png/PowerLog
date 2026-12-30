import type { Env } from '../index';

export type AiTier = 'pro' | 'flash';

export const PRO_AI_ENDPOINTS: readonly string[] = [
  'daily-strength-analysis',
  'weekly-review',
  'generate-plan',
];

export const FLASH_AI_ENDPOINTS: readonly string[] = [
  'session-summary',
  'workout-suggestion',
  'nutrition-tags',
  'nutrition-parse',
  'nutrition-coach',
  'fatigue-adjustment',
  'parse-plan',
  'form-analysis',
];

const DEFAULT_RATE_LIMIT_PER_MIN = 5;
const DEFAULT_DAILY_PRO_LIMIT = 20;
const DEFAULT_DAILY_FLASH_LIMIT = 60;

export type AiQuotaCheckResult =
  | { allowed: true }
  | {
      allowed: false;
      reason: 'rate_limit' | 'daily_quota';
      retryAfterSeconds: number;
      error: string;
    };

export interface AiQuotaStatus {
  perMinuteLimit: number;
  proLimit: number;
  flashLimit: number;
  proUsed: number;
  flashUsed: number;
}

const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const getAiLimits = (env: Env) => ({
  perMinuteLimit: parsePositiveInt(env.AI_RATE_LIMIT_PER_MIN, DEFAULT_RATE_LIMIT_PER_MIN),
  proLimit: parsePositiveInt(env.AI_DAILY_PRO_LIMIT, DEFAULT_DAILY_PRO_LIMIT),
  flashLimit: parsePositiveInt(env.AI_DAILY_FLASH_LIMIT, DEFAULT_DAILY_FLASH_LIMIT),
});

export const getAiTierForEndpoint = (endpoint: string): AiTier | null => {
  if (PRO_AI_ENDPOINTS.includes(endpoint)) return 'pro';
  if (FLASH_AI_ENDPOINTS.includes(endpoint)) return 'flash';
  return null;
};

export const checkAndConsumeAiQuota = async (
  env: Env,
  userId: string,
  tier: AiTier,
  nowMs = Date.now(),
): Promise<AiQuotaCheckResult> => {
  if (!env.SYNC_DB || !userId || userId.startsWith('ephemeral-')) {
    return { allowed: true };
  }

  const { perMinuteLimit, proLimit, flashLimit } = getAiLimits(env);
  const windowStart = Math.floor(nowMs / 60_000);

  await env.SYNC_DB.prepare(
    'INSERT OR IGNORE INTO ai_rate_windows (user_id, window_start, request_count) VALUES (?, ?, 0)',
  ).bind(userId, windowStart).run();

  const rateResult = await env.SYNC_DB.prepare(
    'UPDATE ai_rate_windows SET request_count = request_count + 1 WHERE user_id = ? AND window_start = ? AND request_count < ?',
  ).bind(userId, windowStart, perMinuteLimit).run();

  if ((rateResult.meta?.changes ?? 0) === 0) {
    const retryAfterSeconds = Math.max(1, 60 - Math.floor((nowMs % 60_000) / 1000));
    return {
      allowed: false,
      reason: 'rate_limit',
      retryAfterSeconds,
      error: 'AI 请求过于频繁，请稍后再试。',
    };
  }

  await env.SYNC_DB.prepare(
    'DELETE FROM ai_rate_windows WHERE user_id = ? AND window_start < ?',
  ).bind(userId, windowStart - 5).run().catch(() => undefined);

  const dateUtc = new Date(nowMs).toISOString().slice(0, 10);
  const nowIso = new Date(nowMs).toISOString();
  const dailyLimit = tier === 'pro' ? proLimit : flashLimit;
  const countColumn = tier === 'pro' ? 'pro_count' : 'flash_count';

  await env.SYNC_DB.prepare(
    'INSERT OR IGNORE INTO ai_usage_daily (user_id, date_utc, pro_count, flash_count, updated_at) VALUES (?, ?, 0, 0, ?)',
  ).bind(userId, dateUtc, nowIso).run();

  const dailyResult = await env.SYNC_DB.prepare(
    `UPDATE ai_usage_daily SET ${countColumn} = ${countColumn} + 1, updated_at = ? WHERE user_id = ? AND date_utc = ? AND ${countColumn} < ?`,
  ).bind(nowIso, userId, dateUtc, dailyLimit).run();

  if ((dailyResult.meta?.changes ?? 0) === 0) {
    const nowDate = new Date(nowMs);
    const nextUtcDayMs = Date.UTC(
      nowDate.getUTCFullYear(),
      nowDate.getUTCMonth(),
      nowDate.getUTCDate() + 1,
    );
    const retryAfterSeconds = Math.max(1, Math.ceil((nextUtcDayMs - nowMs) / 1000));
    return {
      allowed: false,
      reason: 'daily_quota',
      retryAfterSeconds,
      error: '今日 AI 教练额度已用完，明天将自动重置。',
    };
  }

  return { allowed: true };
};

export const getAiQuotaStatus = async (
  env: Env,
  userId: string,
  nowMs = Date.now(),
): Promise<AiQuotaStatus> => {
  const { perMinuteLimit, proLimit, flashLimit } = getAiLimits(env);

  if (!env.SYNC_DB || !userId || userId.startsWith('ephemeral-')) {
    return {
      perMinuteLimit,
      proLimit,
      flashLimit,
      proUsed: 0,
      flashUsed: 0,
    };
  }

  const dateUtc = new Date(nowMs).toISOString().slice(0, 10);
  const row = await env.SYNC_DB.prepare(
    'SELECT pro_count, flash_count FROM ai_usage_daily WHERE user_id = ? AND date_utc = ? LIMIT 1',
  ).bind(userId, dateUtc).first<{ pro_count: number; flash_count: number }>();

  return {
    perMinuteLimit,
    proLimit,
    flashLimit,
    proUsed: row?.pro_count ?? 0,
    flashUsed: row?.flash_count ?? 0,
  };
};
