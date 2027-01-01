/**
 * AI Service - Frontend client for the PowerLog AI backend.
 * Handles all AI-related API calls with graceful degradation.
 * Pure request/response contracts live in `./aiTypes`.
 */

import {
  getCachedAiResponse,
  hashAiCacheKey,
  setCachedAiResponse,
} from './aiResponseCache';
import type {
  AIRequestOptions,
  AIResponse,
  AIStreamProgress,
  DailyStrengthAnalysisRequest,
  DailyStrengthAnalysisResponse,
  FatigueAdjustmentRequest,
  FatigueAdjustmentResponse,
  FormAnalysisRequest,
  FormAnalysisResponse,
  NutritionCoachData,
  NutritionCoachRequest,
  NutritionParseRequest,
  NutritionParseResponse,
  NutritionTagsRequest,
  NutritionTagsResponse,
  PlanGenerationRequest,
  PlanGenerationResponse,
  PlanParseRequest,
  WeeklyReviewRequest,
  WeeklyReviewResponse,
} from './aiTypes';
import {
  buildAthleteCoachContextPrompt,
  getAthleteCoachProfile,
  parseBlacklistArray,
} from './athleteCoachContextService';

export type * from './aiTypes';

const WEB_AI_BASE_URL = '/api/ai';

const isAbortError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';

export class AICancelledError extends Error {
  constructor(message = 'AI request cancelled') {
    super(message);
    this.name = 'AICancelledError';
  }
}

export const isAICancelledError = (error: unknown): boolean =>
  error instanceof AICancelledError ||
  (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AICancelledError');

const fetchWithTimeout = async (
  url: string,
  options: RequestInit,
  timeoutMs: number,
  timeoutMessage: string,
  externalSignal?: AbortSignal,
): Promise<Response> => {
  if (externalSignal?.aborted) {
    throw new AICancelledError();
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let cancelledByUser = false;

  const onExternalAbort = () => {
    cancelledByUser = true;
    controller.abort();
  };

  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (cancelledByUser || externalSignal?.aborted) {
      throw new AICancelledError();
    }
    if (isAbortError(error)) {
      const timeoutError = new Error(timeoutMessage);
      timeoutError.name = 'AbortError';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
};

const CHINESE_CHAR_RE = /[\u4e00-\u9fff]/;

const parseRetryAfterSeconds = (
  headerValue: string | null | undefined,
  bodyRetryAfter: unknown,
): number | undefined => {
  if (typeof bodyRetryAfter === 'number' && Number.isFinite(bodyRetryAfter) && bodyRetryAfter > 0) {
    return Math.ceil(bodyRetryAfter);
  }
  if (typeof bodyRetryAfter === 'string' && bodyRetryAfter.trim().length > 0) {
    const parsed = Number(bodyRetryAfter.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.ceil(parsed);
    }
  }
  if (headerValue) {
    const trimmed = headerValue.trim();
    if (trimmed.length > 0) {
      if (/^\d+$/.test(trimmed)) {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed) && parsed > 0) {
          return Math.ceil(parsed);
        }
      }
      const dateMs = Date.parse(trimmed);
      if (!Number.isNaN(dateMs)) {
        const seconds = Math.ceil((dateMs - Date.now()) / 1000);
        if (seconds > 0) {
          return seconds;
        }
      }
    }
  }
  return undefined;
};

const buildRateLimitMessage = (
  errBody: any,
  retryAfterHeader: string | null | undefined,
): string => {
  const serverMessage =
    (typeof errBody?.error === 'string' && errBody.error.trim()) ||
    (typeof errBody?.message === 'string' && errBody.message.trim()) ||
    '';

  const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader, errBody?.retryAfterSeconds);

  if (serverMessage && CHINESE_CHAR_RE.test(serverMessage)) {
    return serverMessage;
  }

  if (retryAfterSeconds !== undefined && retryAfterSeconds <= 120) {
    return `AI 教练当前请求较多，请在 ${retryAfterSeconds} 秒后重试。`;
  }

  return 'AI 教练当前请求较多或今日额度已用完，请稍后再试。';
};

export const isAIConfigured = (): boolean => true;

const COACHING_CONTEXT_ENDPOINTS = new Set([
  '/generate-plan',
  '/weekly-review',
  '/daily-strength-analysis',
  '/workout-suggestion',
  '/fatigue-adjustment',
  '/form-analysis',
  '/nutrition-coach',
]);

// High-cost, long-running generation endpoints must not be blindly retried on
// timeout, otherwise a single user action can trigger duplicate billed requests.
const NO_TIMEOUT_RETRY_ENDPOINTS = new Set([
  '/generate-plan',
  '/weekly-review',
  '/form-analysis',
]);

const enrichWithAthleteContext = (endpoint: string, body: unknown): unknown => {
  if (
    !COACHING_CONTEXT_ENDPOINTS.has(endpoint) ||
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    return body;
  }
  const profile = getAthleteCoachProfile();
  const athleteContext = buildAthleteCoachContextPrompt(profile);
  if (!athleteContext) return body;

  const record = body as Record<string, unknown>;
  const enriched: Record<string, unknown> = {
    ...record,
    athleteContext: record.athleteContext ?? athleteContext,
  };

  if (endpoint === '/generate-plan') {
    const existingAvoid = Array.isArray(record.avoidExercises)
      ? record.avoidExercises.filter((item): item is string => typeof item === 'string')
      : [];
    const existingBlacklist = Array.isArray(record.blacklistExercises)
      ? record.blacklistExercises.filter((item): item is string => typeof item === 'string')
      : [];
    const profileBlacklist = parseBlacklistArray(profile.blacklistExercises);
    const mergedAvoid = Array.from(new Set([...existingAvoid, ...profileBlacklist]));
    if (mergedAvoid.length > 0) {
      enriched.avoidExercises = mergedAvoid;
    }
    const mergedBlacklist = Array.from(new Set([...existingBlacklist, ...profileBlacklist]));
    if (mergedBlacklist.length > 0) {
      enriched.blacklistExercises = mergedBlacklist.slice(0, 30);
    }
  }

  return enriched;
};

const buildStreamTimeoutError = (): Error => {
  const err = new Error('AI request timed out. Please try again.');
  err.name = 'AbortError';
  return err;
};

const consumeSseResponse = async <T>(
  resp: Response,
  onStreamProgress?: (progress: AIStreamProgress) => void,
  externalSignal?: AbortSignal,
  timeoutMs?: number,
): Promise<T> => {
  if (externalSignal?.aborted) {
    throw new AICancelledError();
  }

  const reader = resp.body?.getReader?.();
  if (!reader) {
    return (await resp.json()) as T;
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: T | null = null;
  let streamError: Error | null = null;
  let timedOut = false;

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      void reader.cancel().catch(() => undefined);
    }, timeoutMs);
  }

  const handleFrame = (rawFrame: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const rawLine of rawFrame.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n').trim();
    if (!rawData) return;

    let parsed: any;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }

    if (eventName === 'chunk') {
      onStreamProgress?.({
        chars: typeof parsed.chars === 'number' ? parsed.chars : 0,
        model: typeof parsed.model === 'string' ? parsed.model : undefined,
        delta: typeof parsed.delta === 'string' ? parsed.delta : undefined,
      });
    } else if (eventName === 'result') {
      finalResult = parsed as T;
    } else if (eventName === 'error') {
      streamError = new Error(
        (typeof parsed.message === 'string' && parsed.message) ||
          (typeof parsed.error === 'string' && parsed.error) ||
          'AI streaming request failed',
      );
      streamError.name = 'AIServerError';
    }
  };

  const onExternalAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  externalSignal?.addEventListener('abort', onExternalAbort);

  try {
    while (true) {
      if (timedOut) {
        throw buildStreamTimeoutError();
      }
      if (externalSignal?.aborted) {
        throw new AICancelledError();
      }

      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await reader.read();
      } catch (error) {
        if (timedOut) {
          throw buildStreamTimeoutError();
        }
        if (externalSignal?.aborted) {
          throw new AICancelledError();
        }
        throw error;
      }

      if (timedOut) {
        throw buildStreamTimeoutError();
      }
      if (externalSignal?.aborted) {
        throw new AICancelledError();
      }

      const { done, value } = readResult;
      if (value) {
        buffer += decoder.decode(value, { stream: !done });
      }
      if (done) {
        buffer += decoder.decode();
      }

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        handleFrame(frame);
      }

      if (done) {
        if (buffer.trim().length > 0) {
          handleFrame(buffer);
        }
        break;
      }
    }
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }

  if (streamError) throw streamError;
  if (finalResult !== null) return finalResult;
  throw new Error('AI stream ended without a final result');
};

const aiRequest = async <T>(
  endpoint: string,
  body: unknown,
  options: AIRequestOptions = {},
): Promise<T> => {
  const wantsStream = Boolean(options.stream || options.onStreamProgress);
  const baseEndpointUrl = `${WEB_AI_BASE_URL}${endpoint}`;
  const url = wantsStream ? `${baseEndpointUrl}?stream=1` : baseEndpointUrl;
  const timeoutMs = options.timeout ?? 30000;
  const payload = JSON.stringify(enrichWithAthleteContext(endpoint, body));

  for (let attempt = 0; attempt < 2; attempt++) {
    let isRateLimited = false;
    try {
      const headers: Record<string, string> = wantsStream
        ? { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
        : { 'Content-Type': 'application/json' };
      const resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers,
          body: payload,
          credentials: 'include',
        },
        timeoutMs,
        'AI request timed out. Please try again.',
        options.signal,
      );

      if (!resp.ok) {
        if (resp.status === 429) {
          isRateLimited = true;
          const rawBody = await resp.text().catch(() => '');
          let errBody: any = {};
          if (rawBody) {
            try {
              errBody = JSON.parse(rawBody);
            } catch {
              errBody = {};
            }
          }
          const retryAfterHeader = resp.headers?.get?.('Retry-After') ?? null;
          throw new Error(buildRateLimitMessage(errBody, retryAfterHeader));
        }

        const err = await resp.json().catch(() => ({}));
        throw new Error((err as any).message ?? (err as any).error ?? `HTTP ${resp.status}`);
      }

      const contentType = resp.headers?.get?.('content-type')?.toLowerCase() ?? '';
      if (wantsStream && contentType.includes('text/event-stream')) {
        return await consumeSseResponse<T>(
          resp,
          options.onStreamProgress,
          options.signal,
          timeoutMs,
        );
      }

      return await resp.json() as T;
    } catch (error: any) {
      if (isAICancelledError(error)) {
        throw error;
      }
      if (error?.name === 'AIServerError') {
        throw error;
      }
      if (isRateLimited) {
        throw error;
      }
      const msg = error?.message?.toLowerCase() ?? '';
      const isNetworkError = msg.includes('network') || msg.includes('fetch');
      const isTimeoutError = isAbortError(error) || msg.includes('timed out') || msg.includes('timeout');
      const canRetry = isNetworkError || (isTimeoutError && !NO_TIMEOUT_RETRY_ENDPOINTS.has(endpoint));
      if (attempt === 0 && canRetry) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      throw error;
    }
  }

  throw new Error('AI request failed');
};

// --- Response Cache ---

const NUTRITION_COACH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

// --- API Functions ---

export const requestDailyStrengthAnalysis = async (
  data: DailyStrengthAnalysisRequest,
  options?: { bypassCache?: boolean; onStreamProgress?: (progress: AIStreamProgress) => void },
): Promise<DailyStrengthAnalysisResponse> => {
  const existingAthleteContext =
    typeof data.athleteContext === 'string' && data.athleteContext.trim().length > 0
      ? data.athleteContext
      : undefined;
  const athleteContext = existingAthleteContext ?? buildAthleteCoachContextPrompt();
  const cacheKey = hashAiCacheKey('daily-strength-analysis:v2', {
    ...data,
    athleteContext,
    recentNutrition: data.recentNutrition,
  });
  if (!options?.bypassCache) {
    const cached = getCachedAiResponse<DailyStrengthAnalysisResponse>(cacheKey);
    if (cached) return cached;
  }
  const result = await aiRequest<DailyStrengthAnalysisResponse>('/daily-strength-analysis', data, {
    timeout: 95_000,
    onStreamProgress: options?.onStreamProgress,
  });
  setCachedAiResponse(cacheKey, result);
  return result;
};

/**
 * Generate AI tags for a nutrition entry.
 */
export const requestNutritionTags = (
  data: NutritionTagsRequest,
): Promise<NutritionTagsResponse> =>
  aiRequest('/nutrition-tags', data, { timeout: 10000 });

export const requestNutritionParse = (
  data: NutritionParseRequest,
): Promise<NutritionParseResponse> =>
  aiRequest('/nutrition-parse', data, { timeout: data.imageBase64 ? 45_000 : 25_000 });

/**
 * On-demand Flash nutrition coach with a 6-hour response cache to avoid
 * triggering rate limits from repeated taps. Pass `bypassCache: true` to force
 * a fresh recommendation.
 */
export const requestNutritionCoach = async (
  data: NutritionCoachRequest,
  options?: { bypassCache?: boolean; onStreamProgress?: (text: string) => void },
): Promise<AIResponse<NutritionCoachData>> => {
  const athleteContext = buildAthleteCoachContextPrompt();
  const cacheKey = hashAiCacheKey('nutrition-coach:v1', {
    data,
    athleteContext,
  });

  if (!options?.bypassCache) {
    const cached = getCachedAiResponse<AIResponse<NutritionCoachData>>(
      cacheKey,
      NUTRITION_COACH_CACHE_TTL_MS,
    );
    if (cached) return cached;
  }

  const onStreamProgress = options?.onStreamProgress;
  const result = await aiRequest<AIResponse<NutritionCoachData>>('/nutrition-coach', data, {
    timeout: 25_000,
    onStreamProgress: onStreamProgress
      ? (progress: AIStreamProgress) => {
          if (typeof progress.delta === 'string' && progress.delta.length > 0) {
            onStreamProgress(progress.delta);
          }
        }
      : undefined,
  });

  setCachedAiResponse(cacheKey, result);
  return result;
};

/**
 * Generate weekly training review.
 */
export const requestWeeklyReview = (
  data: WeeklyReviewRequest,
  options?: { onStreamProgress?: (progress: AIStreamProgress) => void },
): Promise<WeeklyReviewResponse> =>
  aiRequest('/weekly-review', data, {
    timeout: 95_000,
    onStreamProgress: options?.onStreamProgress,
  });

/**
 * Generate a complete training program via AI.
 */
export const requestPlanGeneration = (
  data: PlanGenerationRequest,
  options?: { onStreamProgress?: (progress: AIStreamProgress) => void; signal?: AbortSignal },
): Promise<PlanGenerationResponse> =>
  aiRequest('/generate-plan', data, {
    timeout: 125_000,
    onStreamProgress: options?.onStreamProgress,
    signal: options?.signal,
  });

export const requestFatigueAdjustment = async (
  data: FatigueAdjustmentRequest,
): Promise<FatigueAdjustmentResponse> => {
  const response = await aiRequest<FatigueAdjustmentResponse | { success: boolean; data: FatigueAdjustmentResponse }>(
    '/fatigue-adjustment',
    data,
    { timeout: 65_000 },
  );
  if (response && typeof response === 'object' && 'data' in response && response.data && 'adjustments' in response.data) {
    return response.data;
  }
  return response as FatigueAdjustmentResponse;
};

/**
 * Parse a free-text training plan (pasted from external AI) into
 * the same structured PlanGenerationResponse used by generate-plan.
 */
export const requestPlanParse = (
  data: PlanParseRequest,
): Promise<PlanGenerationResponse> =>
  aiRequest('/parse-plan', data, { timeout: 95_000 });

export const requestFormAnalysis = async (
  data: FormAnalysisRequest,
  options?: { onStreamProgress?: (progress: AIStreamProgress) => void },
): Promise<FormAnalysisResponse> =>
  aiRequest<FormAnalysisResponse>('/form-analysis', data, {
    timeout: 95_000,
    onStreamProgress: options?.onStreamProgress,
  });
