/**
 * AI Service - Frontend client for the PowerLog AI backend.
 * Handles all AI-related API calls with graceful degradation.
 */

import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getCachedAiResponse,
  hashAiCacheKey,
  setCachedAiResponse,
} from './aiResponseCache';
import {
  buildAthleteCoachContextPrompt,
  getAthleteCoachProfile,
  parseBlacklistArray,
} from './athleteCoachContextService';
import type {
  NormalizedDailyAnalysis,
  NormalizedDailyAnalysisV2,
  NormalizedDailyAnalysisLegacy,
  NormalizedWeeklyReview,
} from '@/src/lib/aiReportNormalizer';
import type {
  FormAiFeedback,
  FormLiftFamily,
  NutritionCyclingMode,
  NutritionDayType,
  NutritionGoal,
  NutritionMealType,
  NutritionParseConfidence,
  NutritionRolloverMode,
  PeriodicFormLiftTrend,
} from '@/src/domain/types';

const STORAGE_KEY = 'powerlog-ai-config';
const WEB_AI_BASE_URL = '/api/ai';

interface AIConfig {
  baseUrl: string;
  authToken: string;
}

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

const normalizeAIBaseUrl = (baseUrl: string): string =>
  baseUrl.trim().replace(/\/+$/, '').replace(/\/ai$/i, '');

let config: AIConfig = Platform.OS === 'web'
  ? { baseUrl: WEB_AI_BASE_URL, authToken: '' }
  : { baseUrl: '', authToken: '' };

const persist = async (cfg: AIConfig) => {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch { /* ignore */ }
};

export const initAI = async () => {
  if (Platform.OS === 'web') {
    config = { baseUrl: WEB_AI_BASE_URL, authToken: '' };
    return;
  }

  try {
    const stored = await AsyncStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as AIConfig;
      config = { ...parsed, baseUrl: normalizeAIBaseUrl(parsed.baseUrl) };
    }
  } catch { /* ignore */ }
};

export const configureAI = (baseUrl: string, authToken: string) => {
  if (Platform.OS === 'web') {
    config = { baseUrl: WEB_AI_BASE_URL, authToken: '' };
    return;
  }

  config = { baseUrl: normalizeAIBaseUrl(baseUrl), authToken: authToken.trim() };
  persist(config);
};

export const getAIConfig = (): AIConfig => config;

export const isAIConfigured = (): boolean =>
  Platform.OS === 'web' || (config.baseUrl.length > 0 && config.authToken.length > 0);

export interface AIConnectionTestResult {
  baseUrl: string;
  healthStatus: number;
  parseStatus: number;
  parseBody: string;
}

export const testAIConnection = async (
  baseUrl: string,
  authToken: string,
): Promise<AIConnectionTestResult> => {
  if (Platform.OS === 'web') {
    return {
      baseUrl: WEB_AI_BASE_URL,
      healthStatus: 200,
      parseStatus: 200,
      parseBody: 'Built-in AI service',
    };
  }

  const normalizedBaseUrl = normalizeAIBaseUrl(baseUrl);
  const health = await rawAIRequest('GET', normalizedBaseUrl, undefined, undefined, 15000);
  const parse = await rawAIRequest(
    'POST',
    `${normalizedBaseUrl}/ai/parse-plan`,
    authToken.trim(),
    JSON.stringify({ planText: 'Week 1 Day 1: Squat 3x5, Bench 3x5' }),
    30000,
  );

  return {
    baseUrl: normalizedBaseUrl,
    healthStatus: health.status,
    parseStatus: parse.status,
    parseBody: parse.body.slice(0, 500),
  };
};

const rawAIRequest = (
  method: 'GET' | 'POST',
  url: string,
  authToken?: string,
  body?: string,
  timeoutMs = 30000,
): Promise<{ status: number; body: string }> => {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    if (body) xhr.setRequestHeader('Content-Type', 'application/json');
    if (authToken) xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
    xhr.timeout = timeoutMs;
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText ?? '' });
    xhr.onerror = () => reject(new Error(`XHR network error for ${url}`));
    xhr.ontimeout = () => reject(new Error(`XHR timeout for ${url}`));
    xhr.send(body);
  });
};

export interface AIStreamProgress {
  chars: number;
  model?: string;
  delta?: string;
}

interface AIRequestOptions {
  timeout?: number;
  stream?: boolean;
  onStreamProgress?: (progress: AIStreamProgress) => void;
  signal?: AbortSignal;
}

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
    const mergedAvoid = Array.from(
      new Set([...existingAvoid, ...parseBlacklistArray(profile.blacklistExercises)]),
    );
    if (mergedAvoid.length > 0) {
      enriched.avoidExercises = mergedAvoid;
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
  if (!isAIConfigured()) {
    throw new Error('AI service not configured');
  }

  const wantsStream = Platform.OS === 'web' && Boolean(options.stream || options.onStreamProgress);
  const baseEndpointUrl = Platform.OS === 'web'
    ? `${config.baseUrl}${endpoint}`
    : `${config.baseUrl}/ai${endpoint}`;
  const url = wantsStream ? `${baseEndpointUrl}?stream=1` : baseEndpointUrl;
  const timeoutMs = options.timeout ?? 30000;
  const payload = JSON.stringify(enrichWithAthleteContext(endpoint, body));

  // Use XMLHttpRequest on native (React Native fetch polyfill is unreliable on iOS).
  // Keep fetch on web where it's natively supported.
  if (Platform.OS !== 'web') {
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new AICancelledError());
        return;
      }

      const xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('Authorization', `Bearer ${config.authToken}`);
      xhr.timeout = timeoutMs;

      const cleanup = () => {
        options.signal?.removeEventListener('abort', onAbort);
      };

      const onAbort = () => {
        cleanup();
        try {
          xhr.abort();
        } catch { /* ignore */ }
        reject(new AICancelledError());
      };

      options.signal?.addEventListener('abort', onAbort, { once: true });

      xhr.onload = () => {
        cleanup();
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as T);
          } catch {
            reject(new Error('Invalid JSON response'));
          }
        } else {
          let msg = `HTTP ${xhr.status}`;
          try {
            const err = JSON.parse(xhr.responseText);
            msg = err.message ?? err.error ?? msg;
          } catch { /* use status code */ }
          reject(new Error(msg));
        }
      };

      xhr.onerror = () => {
        cleanup();
        reject(new Error(`Network error: could not reach ${config.baseUrl}. Check your connection and AI backend URL.`));
      };
      xhr.ontimeout = () => {
        cleanup();
        reject(new Error('AI request timed out. Please try again.'));
      };
      xhr.onabort = () => {
        cleanup();
        reject(new AICancelledError());
      };
      xhr.send(payload);
    });
  }

  // Web path: fetch with an abortable timeout and same-origin cookies.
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
        await new Promise(r => setTimeout(r, 1000));
        continue;
      }
      throw error;
    }
  }

  throw new Error('AI request failed');
};

// --- Response Types ---

export interface AIResponse<T = unknown> {
  success: boolean;
  data: T;
  model?: string;
}

export interface AdaptiveTdeeSummary {
  confidence?: string;
  estimatedTdee?: number | null;
  weeklyWeightChangePct?: number | null;
  targetWeeklyWeightRatePct?: number | null;
  sampleDays?: number;
  [key: string]: unknown;
}

export interface WeeklyReviewNutritionTargets {
  proteinTarget?: number;
  calorieTarget?: number;
  fatTarget?: number;
  carbTarget?: number;
  proteinTargetGrams?: number;
  calorieTargetCalories?: number;
  fatTargetGrams?: number;
  carbTargetGrams?: number;
  trainingDayCalorieBoostPct?: number;
  nutritionGoal?: NutritionGoal;
  nutritionCyclingMode?: NutritionCyclingMode;
  nutritionRolloverMode?: NutritionRolloverMode;
  targetWeeklyWeightRatePct?: number;
  estimatedTdee?: number;
  [key: string]: unknown;
}

export interface WeeklyReviewNutritionEntry {
  date: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  statusTags?: string[];
  dayType?: NutritionDayType;
  isPartialLog?: boolean;
}

export interface RecentNutritionSummary {
  todayDayType?: string;
  todayCalories?: number;
  todayCalorieTarget?: number;
  todayProtein?: number;
  todayProteinTarget?: number;
  todayCarbs?: number;
  todayCarbTarget?: number;
  todayFat?: number;
  todayFatTarget?: number;
  todayFatFloor?: number;
  avg3dCalorieDelta?: number;
  lowFatDaysLast3?: number;
  recentTags?: string[];
}

export type RecentNutrition = RecentNutritionSummary;

export interface SessionSummaryResponse {
  success: boolean;
  data: {
    summary: string;
    highlights: string[];
    concerns: string[];
    suggestions: string[];
    overallRating: 'excellent' | 'good' | 'fair' | 'poor';
  };
}

type DailyStrengthAnalysisDataV2OrLegacy =
  | NormalizedDailyAnalysisV2
  | NormalizedDailyAnalysisLegacy;

export interface DailyStrengthAnalysisResponse {
  success: boolean;
  data: NormalizedDailyAnalysis | DailyStrengthAnalysisDataV2OrLegacy;
}

export interface WorkoutSuggestionResponse {
  success: boolean;
  data: {
    suggestion: string;
    adjustedWeight: number | null;
    adjustedReps: number | null;
    severity: 'info' | 'warning' | 'alert';
    reasoning: string;
  };
}

export interface NutritionTagsResponse {
  success: boolean;
  data: { tags: string[] };
}

export interface NutritionParseItem {
  nameZh: string;
  nameEn: string;
  serving: string;
  quantity: number;
  unitCalories: number;
  unitProtein: number;
  unitCarbs: number;
  unitFat: number;
  mealType?: NutritionMealType;
  grams?: number;
  confidence?: NutritionParseConfidence;
}

export interface NutritionParseExistingItem {
  id: string;
  nameZh: string;
  nameEn?: string;
  serving: string;
  quantity: number;
  totalCalories: number;
  totalProtein: number;
  totalCarbs: number;
  totalFat: number;
}

export interface NutritionParseUpdate {
  targetId: string;
  totalCalories?: number;
  totalProtein?: number;
  totalCarbs?: number;
  totalFat?: number;
  serving?: string;
  quantity?: number;
  reason?: string;
}

export interface NutritionParseResponse {
  success: boolean;
  data: {
    items: NutritionParseItem[];
    updates?: NutritionParseUpdate[];
    removeIds?: string[];
    suggestedTags?: string[];
    mealType?: NutritionMealType;
    confidence?: NutritionParseConfidence;
  };
  model?: string;
}

export type NutritionCoachStatus =
  | 'on_track'
  | 'adjust_today'
  | 'recover_gently'
  | 'protect_floor';

export interface NutritionCoachMealAction {
  timing: string;
  suggestion: string;
  approxMacros: string;
}

export interface NutritionCoachData {
  headline: string;
  status: NutritionCoachStatus;
  diagnosis: string;
  mealActionPlan: NutritionCoachMealAction[];
  tomorrowGuidance: string;
  guardrailReminder?: string;
}

export interface WeeklyReviewResponse {
  success: boolean;
  data: Omit<NormalizedWeeklyReview, 'schemaVersion' | 'deloadRecommendation'> & {
    schemaVersion?: 1 | 2;
    deloadRecommendation: {
      needed: boolean;
      level?: 'none' | 'local_reduce' | 'reactive_deload';
      reasoning: string;
      prescription?: string;
    };
  };
}

// --- Response Cache ---

const summaryCache = new Map<string, SessionSummaryResponse>();

const NUTRITION_COACH_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

// --- API Functions ---

/**
 * Generate AI summary for a completed workout session.
 * Results are cached in-memory by sessionId to avoid redundant API calls.
 * @deprecated Kept for backward compatibility. Prefer the v2 daily strength analysis flow.
 */
export const requestSessionSummary = async (
  data: {
    exercises: Array<{
      nameEn: string;
      nameZh: string;
      role: string;
      sets: Array<{
        plannedWeight?: number;
        actualWeight?: number;
        plannedReps?: number;
        actualReps?: number;
        plannedRpe?: number;
        actualRpe?: number;
        completed: boolean;
      }>;
    }>;
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
  },
  sessionId?: string,
): Promise<SessionSummaryResponse> => {
  if (sessionId) {
    if (summaryCache.has(sessionId)) {
      return summaryCache.get(sessionId)!;
    }
    const persisted = getCachedAiResponse<SessionSummaryResponse>(`session-summary:${sessionId}`);
    if (persisted) {
      summaryCache.set(sessionId, persisted);
      return persisted;
    }
  }
  const result = await aiRequest<SessionSummaryResponse>('/session-summary', data, { timeout: 60_000 });
  if (sessionId) {
    summaryCache.set(sessionId, result);
    setCachedAiResponse(`session-summary:${sessionId}`, result);
  }
  return result;
};

export interface DailyStrengthAnalysisRequest {
  session: {
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    perceivedGoal?: 'hypertrophy' | 'strength' | 'powerbuilding' | 'fat_loss_maintenance' | 'technique' | 'recovery' | 'unknown';
    notes?: string;
    currentPhase?: string;
    weekNumber?: number;
  };
  exercises: Array<{
    nameEn: string;
    nameZh: string;
    category?: string;
    liftFamily?: string;
    role: string;
    muscleGroups?: string[];
    sets: Array<{
      setNumber: number;
      plannedWeight?: number;
      actualWeight?: number;
      plannedReps?: number;
      actualReps?: number;
      plannedRpe?: number;
      actualRpe?: number;
      rir?: number;
      completed: boolean;
      isWarmup?: boolean;
      notes?: string;
    }>;
  }>;
  history?: Array<{
    date: string;
    exerciseNameEn: string;
    exerciseNameZh: string;
    topWeight?: number;
    topReps?: number;
    avgRpe?: number;
    setsCompleted?: number;
    setsTotal?: number;
    notes?: string;
  }>;
  recovery?: {
    sleepQuality?: string;
    soreness?: string;
    stress?: string;
    painNotes?: string;
  };
  formAnalyses?: Array<{
    exerciseNameEn: string;
    exerciseNameZh: string;
    liftFamily: string;
    setNumber?: number | null;
    weightKg?: number | null;
    repCount: number;
    velocityLossPct?: number | null;
    firstRepMcvMs?: number | null;
    lastRepMcvMs?: number | null;
    suggestedRpe?: number | null;
    actualRpeAtSave?: number | null;
    depthPassRate?: number | null;
    avgTorsoLeanDeg?: number | null;
    flagSummary?: Record<string, number>;
  }>;
  recentNutrition?: RecentNutrition;
  athleteContext?: string;
}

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
 * Get AI suggestion for next set during workout.
 */
export const requestWorkoutSuggestion = (data: {
  exerciseNameEn: string;
  exerciseNameZh: string;
  exerciseRole: string;
  completedSets: Array<{
    setNumber: number;
    weight: number;
    reps: number;
    rpe: number;
  }>;
  plannedWeight?: number;
  plannedReps?: number;
  plannedRpe?: number;
  currentPhase?: string;
}): Promise<WorkoutSuggestionResponse> =>
  aiRequest('/workout-suggestion', data, { timeout: 15000 });

/**
 * Generate AI tags for a nutrition entry.
 */
export const requestNutritionTags = (data: {
  notes: string;
  statusTags: string[];
  bodyweight?: number;
}): Promise<NutritionTagsResponse> =>
  aiRequest('/nutrition-tags', data, { timeout: 10000 });

export const requestNutritionParse = (data: {
  text?: string;
  imageBase64?: string;
  imageMimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  locale?: 'zh' | 'en';
  bodyweight?: number;
  proteinTarget?: number;
  calorieTarget?: number;
  existingItems?: NutritionParseExistingItem[];
}): Promise<NutritionParseResponse> =>
  aiRequest('/nutrition-parse', data, { timeout: data.imageBase64 ? 45_000 : 25_000 });

export interface NutritionCoachRequest {
  date: string;
  locale?: string;
  goal: NutritionGoal;
  dayType: NutritionDayType;
  cyclingMode: NutritionCyclingMode;
  rolloverMode: NutritionRolloverMode;
  bodyweightKg?: number;
  todayTotals: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
  };
  todayTargets: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    fatFloor: number;
    fatSoftCap: number;
  };
  breakdown: {
    baseAvgCalories: number;
    dayTypeDeltaKcal: number;
    rolloverDeltaKcal: number;
    priorCumulativeDeviationKcal: number;
    guardrailsTriggered: string[];
  };
  weeklyBudget: {
    weeklyBudgetCalories: number;
    weeklyConsumedCalories: number;
    weeklyRemainingCalories: number;
  };
  todayTrainingSummary?: {
    programDayTitle?: string;
    hasCompletedWorkout?: boolean;
    hasActiveWorkout?: boolean;
    completedVolume?: number;
    isDeloadWeek?: boolean;
  };
  recentDays?: Array<{
    date: string;
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    dayType?: NutritionDayType;
    statusTags?: string[];
    isPartialLog?: boolean;
  }>;
  adaptiveTdee?: AdaptiveTdeeSummary;
  userQuestion?: string;
  athleteContext?: string;
}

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

export interface WeeklyReviewRequest {
  sessions: Array<{
    date: string;
    durationSeconds: number;
    totalVolume: number;
    completionRate: number;
    mainLifts: Array<{
      nameEn: string;
      nameZh: string;
      topWeight: number;
      topReps: number;
      avgRpe: number;
      role?: string;
      workingSets?: number;
      plannedRpe?: number;
    }>;
  }>;
  bodyweightEntries: Array<{ date: string; bodyweight: number }>;
  nutritionEntries?: WeeklyReviewNutritionEntry[];
  nutritionTargets?: WeeklyReviewNutritionTargets;
  currentPhase?: string;
  weekNumber?: number;
  muscleGroupSets?: Array<{ muscle: string; sets: number }>;
  formAnalysisSummary?: PeriodicFormLiftTrend[];
  adaptiveTdeeSummary?: AdaptiveTdeeSummary;
}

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

// --- Plan Generation ---

export interface PlanGenerationResponse {
  success: boolean;
  data: {
    name: string;
    type: string;
    description: string;
    weeks: Array<{
      weekNumber: number;
      phase: string;
      focus: string;
      days: Array<{
        dayNumber: number;
        title: string;
        mainFocus: string;
        estimatedDuration: number;
        exercises: Array<{
          exerciseNameEn: string;
          exerciseNameZh?: string;
          category?: string;
          liftFamily?: string;
          equipment?: string;
          muscleGroups?: string[];
          role: string;
          variation?: string;
          targetSets: number;
          targetReps: number;
          targetRepRange?: string | null;
          targetRpe: number | null;
          targetPercent: number | null;
          targetLoad?: number | null;
          restSeconds?: number;
          notes: string;
          sets?: Array<{
            setNumber?: number;
            setLabel?: string;
            targetReps?: number;
            targetRepRange?: string | null;
            targetLoad?: number;
            targetRpe?: number;
            targetPercent?: number;
            restSeconds?: number;
            notes?: string;
          }>;
        }>;
      }>;
    }>;
  };
}

/**
 * Generate a complete training program via AI.
 */
export const requestPlanGeneration = (
  data: {
    goalType: 'hypertrophy' | 'strength' | 'maintenance' | 'powerbuilding';
    experienceLevel?: 'beginner' | 'intermediate' | 'advanced';
    trainingDaysPerWeek: number;
    maxSessionDuration: number;
    durationWeeks: number;
    includesDeload: boolean;
    squatMax?: number | null;
    benchMax?: number | null;
    deadliftMax?: number | null;
    unknownMaxes?: boolean;
    skipBigThree?: boolean;
    weakPoints?: string[];
    availableEquipment?: string[];
    limitations?: string[];
    volumeTolerance?: 'low' | 'medium' | 'high';
    intensityPreference?: 'conservative' | 'moderate' | 'aggressive';
    progressionStyle?: 'rpe' | 'percentage' | 'double_progression';
    currentBodyweight?: number;
    avoidExercises?: string[];
    includeExercises?: string[];
    locale?: 'zh-CN' | 'en';
  },
  options?: { onStreamProgress?: (progress: AIStreamProgress) => void; signal?: AbortSignal },
): Promise<PlanGenerationResponse> =>
  aiRequest('/generate-plan', data, {
    timeout: 125_000,
    onStreamProgress: options?.onStreamProgress,
    signal: options?.signal,
  });

export interface FatigueAdjustmentRequest {
  programId: string;
  templateKey?: string;
  strategy: string;
  adjustmentWindow: { startDate: string; endDate: string; startWeek: number; weeksToAdjust: number };
  userMaxes: { squat?: number; bench?: number; deadlift?: number };
  fatigueSignals?: {
    recentCompletionRate?: number;
    recentRpeDeviation?: number;
    lastDeloadWeeksAgo?: number;
    avgRpe?: number;
    painNotes?: string;
  };
  plannedSetsPreview: Array<{
    plannedSetId: string;
    weekNumber: number;
    weekPhase?: string;
    dayNumber: number;
    scheduledDate: string;
    exerciseName: string;
    liftFamily: string;
    role: string;
    setLabel: string;
    targetReps?: number;
    targetRepRange?: string;
    targetLoad?: number;
    targetRpe?: number;
    targetPercent?: number;
  }>;
}

export interface FatigueAdjustmentResponse {
  adjustments: Array<{
    plannedSetId: string;
    action: 'adjust_load' | 'adjust_rpe' | 'reduce_sets' | 'no_change';
    loadMultiplier?: number;
    newTargetLoad?: number;
    rpeDelta?: number;
    removeSet?: boolean;
    reason: string;
  }>;
  summary: {
    overallReadiness: 'normal' | 'fatigued' | 'fresh';
    mainReason: string;
    setsAdjusted: number;
    averageAdjustment: number;
  };
}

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
export const requestPlanParse = (data: {
  planText: string;
}): Promise<PlanGenerationResponse> =>
  aiRequest('/parse-plan', data, { timeout: 95_000 });

// --- Form Analysis (Vision) ---

export interface FormAnalysisKeyframePayload {
  tag: 'setup' | 'bottom' | 'sticking_point' | 'lockout';
  timestampMs: number;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  imageBase64: string;
}

export interface FormAnalysisRequest {
  exercise: {
    nameEn: string;
    nameZh: string;
    liftFamily: FormLiftFamily;
    weightKg?: number;
    plannedReps?: number;
    plannedRpe?: number;
  };
  report: {
    activeSide: 'left' | 'right';
    durationMs: number;
    fps: number;
    repCount: number;
    velocityLossPct: number | null;
    suggestedRpe: number | null;
    firstRepMcvMs: number | null;
    lastRepMcvMs: number | null;
    depthPassRate: number | null;
    avgTorsoLeanDeg: number | null;
    maxBarDriftNorm: number | null;
    flagSummary: Record<string, number>;
    avgConfidence: number;
    calibrated: boolean;
    reps: Array<Record<string, unknown>>;
    warnings: string[];
  };
  keyframes?: FormAnalysisKeyframePayload[];
  userNotes?: string;
  locale?: 'zh' | 'en';
}

export interface FormAnalysisResponse {
  success: boolean;
  data: FormAiFeedback;
  model?: string;
}

export const requestFormAnalysis = async (
  data: FormAnalysisRequest,
  options?: { onStreamProgress?: (progress: AIStreamProgress) => void },
): Promise<FormAnalysisResponse> =>
  aiRequest<FormAnalysisResponse>('/form-analysis', data, {
    timeout: 95_000,
    onStreamProgress: options?.onStreamProgress,
  });
