export interface InlineImagePart {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  data: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  inlineImages?: InlineImagePart[];
}

export interface AIResponse {
  content: string;
  finishReason?: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export interface AIStreamChunk {
  delta: string;
  accumulatedChars: number;
  model: string;
}

export interface AIProvider {
  chat(
    messages: ChatMessage[],
    options?: { temperature?: number; maxTokens?: number },
  ): Promise<AIResponse>;
  chatStream?(
    messages: ChatMessage[],
    options?: {
      temperature?: number;
      maxTokens?: number;
      onChunk?: (chunk: AIStreamChunk) => void;
    },
  ): Promise<AIResponse>;
}

export const DEFAULT_GEMINI_PRO_MODEL = 'gemini-helium';
export const DEFAULT_GEMINI_FLASH_MODEL = 'gemini-4-hydrogen';
const DEFAULT_GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface GeminiProviderConfig {
  baseUrl?: string;
  model?: string;
  fallbackModel?: string;
  fallbackModels?: string[];
  tier?: 'pro' | 'flash';
  timeoutMs?: number;
  totalTimeoutMs?: number;
}

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string; thought?: boolean }>;
    };
    finishReason?: string;
  }>;
  modelVersion?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

const FALLBACK_STATUSES = new Set([404, 408, 429, 500, 502, 503, 504]);
const DISCOVERED_MODELS_TTL_MS = 10 * 60 * 1000;
const discoveredModelsCache = new Map<string, { models: string[]; expiresAtMs: number }>();
const EXCLUDED_DISCOVERED_MODEL =
  /(embedding|tts|image|audio|veo|imagen|aqa|robotics|computer-use|vision|exp-0827|1\.0|1\.5)/i;

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };

const buildGeminiRequestBody = (
  messages: ChatMessage[],
  options: { temperature?: number; maxTokens?: number },
) => {
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

  for (const msg of messages) {
    const trimmed = msg.content.trim();
    if (msg.role === 'system') {
      if (trimmed) {
        systemParts.push({ text: trimmed });
      }
      continue;
    }

    const parts: GeminiPart[] = [];
    if (trimmed) {
      parts.push({ text: trimmed });
    }
    if (msg.inlineImages?.length) {
      for (const img of msg.inlineImages) {
        if (img.data.trim().length > 0) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.data.trim(),
            },
          });
        }
      }
    }

    if (parts.length > 0) {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts,
      });
    }
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Respond in JSON.' }] });
  }

  return {
    ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
    contents,
    generationConfig: {
      temperature: options.temperature ?? 0.6,
      maxOutputTokens: options.maxTokens ?? 4096,
      responseMimeType: 'application/json',
    },
  };
};

const extractValidJsonFromThought = (raw: string): string => {
  const trimmed = raw.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end <= start) return '';
  const candidate = trimmed.slice(start, end + 1);
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object') {
      return candidate;
    }
  } catch {
    // Ignore non-JSON reasoning prose in thought parts
  }
  return '';
};

const extractCandidateText = (data: GeminiGenerateContentResponse): string => {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  // Prefer non-thought output parts when Gemini reasoning models return thought segments.
  const outputParts = parts.filter((part) => !part.thought && typeof part.text === 'string');
  if (outputParts.length > 0) {
    return outputParts
      .map((part) => (typeof part.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }

  // Fallback to thought parts ONLY if a complete, parseable JSON object can be extracted;
  // prevents raw reasoning prose from reaching downstream JSON parsers.
  const fallbackText = parts
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('');
  return extractValidJsonFromThought(fallbackText);
};

const parseModelVersion = (id: string): number => {
  const match = /^gemini-(\d+)(?:\.(\d+))?/i.exec(id);
  if (!match) return 0;
  const major = Number.parseInt(match[1] ?? '0', 10);
  const minor = match[2] ? Number.parseInt(match[2], 10) : 0;
  return major * 1000 + minor;
};

const getTierScore = (id: string, tier: 'pro' | 'flash'): number => {
  const lower = id.toLowerCase();
  const isPro = lower.includes('pro');
  const isFlash = lower.includes('flash');
  const isLite = lower.includes('lite');

  if (tier === 'pro') {
    if (isPro) return isLite ? 90 : 100;
    if (isFlash) return isLite ? 40 : 50;
    return 0;
  }

  if (isFlash) return isLite ? 90 : 100;
  if (isPro) return isLite ? 30 : 40;
  return 0;
};

const discoverLiveModels = async (
  baseUrl: string,
  apiKey: string,
  tier: 'pro' | 'flash',
  alreadyTried: Set<string>,
  timeoutBudgetMs = 10_000,
): Promise<string[]> => {
  const cacheKey = `${baseUrl}|${tier}`;
  const cached = discoveredModelsCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.models.filter((id) => !alreadyTried.has(id)).slice(0, 2);
  }

  const controller = new AbortController();
  const discoveryTimeoutMs = Math.max(1, Math.min(10_000, timeoutBudgetMs));
  const timeoutId = setTimeout(() => controller.abort(), discoveryTimeoutMs);

  try {
    const response = await fetch(baseUrl, {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });

    if (!response.ok) return [];

    const data = (await response.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };

    const models = data.models ?? [];
    const discoveredIds: string[] = [];
    const seenIds = new Set<string>();

    for (const model of models) {
      const rawName = model.name;
      if (!rawName) continue;

      const id = rawName.replace(/^models\//, '');
      if (!id.startsWith('gemini-')) continue;
      if (!model.supportedGenerationMethods?.includes('generateContent')) continue;
      if (EXCLUDED_DISCOVERED_MODEL.test(id)) continue;
      if (seenIds.has(id)) continue;

      seenIds.add(id);
      discoveredIds.push(id);
    }

    const ranked = discoveredIds
      .map((id) => ({
        id,
        tierScore: getTierScore(id, tier),
        version: parseModelVersion(id),
        latest: /-latest\b/i.test(id) ? 1 : 0,
        exp: /(?:^|[-_])(exp|experimental)(?:[-_]|$)/i.test(id) ? 1 : 0,
      }))
      .sort((a, b) => {
        if (b.tierScore !== a.tierScore) return b.tierScore - a.tierScore;
        if (b.version !== a.version) return b.version - a.version;
        if (b.latest !== a.latest) return b.latest - a.latest;
        if (b.exp !== a.exp) return a.exp - b.exp;
        return a.id.localeCompare(b.id);
      });

    const rankedIds = ranked.map((entry) => entry.id);
    if (discoveredModelsCache.size >= 16) {
      discoveredModelsCache.clear();
    }
    discoveredModelsCache.set(cacheKey, {
      models: rankedIds,
      expiresAtMs: Date.now() + DISCOVERED_MODELS_TTL_MS,
    });

    return rankedIds.filter((id) => !alreadyTried.has(id)).slice(0, 2);
  } catch {
    return [];
  } finally {
    clearTimeout(timeoutId);
  }
};

/**
 * Native Google AI Studio (Gemini API) provider.
 * Uses `x-goog-api-key` header and structured JSON `responseMimeType`,
 * with multi-model fallback and live model discovery if configured models return 404.
 */
export const createGeminiProvider = (
  apiKey: string,
  config: GeminiProviderConfig = {},
): AIProvider => {
  const baseUrl = (config.baseUrl ?? DEFAULT_GEMINI_API_BASE).replace(/\/+$/, '');
  const primaryModel = config.model?.trim() || DEFAULT_GEMINI_FLASH_MODEL;
  const timeoutMs = config.timeoutMs ?? 60_000;
  const totalTimeoutMs = config.totalTimeoutMs ?? (config.tier === 'pro' ? 85_000 : 55_000);

  const rawCandidates: string[] = [
    primaryModel,
    ...(config.fallbackModel ? [config.fallbackModel] : []),
    ...(config.fallbackModels ?? []),
  ];

  const candidates: string[] = [];
  const seenCandidates = new Set<string>();
  for (const raw of rawCandidates) {
    const trimmed = raw?.trim();
    if (!trimmed || seenCandidates.has(trimmed)) continue;
    seenCandidates.add(trimmed);
    candidates.push(trimmed);
  }

  const callModel = async (
    model: string,
    payload: ReturnType<typeof buildGeminiRequestBody>,
    attemptTimeoutMs: number,
  ): Promise<
    | { ok: true; response: AIResponse }
    | { ok: false; status: number; errorText: string; timedOut?: boolean }
  > => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), attemptTimeoutMs);

    try {
      const endpoint = `${baseUrl}/${encodeURIComponent(model)}:generateContent`;
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = (await response.text()).slice(0, 300);
        return { ok: false, status: response.status, errorText };
      }

      const data = (await response.json()) as GeminiGenerateContentResponse;
      const finishReason = data.candidates?.[0]?.finishReason;
      if (finishReason === 'MAX_TOKENS') {
        console.warn('gemini_response_max_tokens', {
          model: data.modelVersion ?? model,
          tier: config.tier ?? 'flash',
        });
      }

      const content = extractCandidateText(data);
      if (!content) {
        return {
          ok: false,
          status: 502,
          errorText: `Gemini API returned empty content (finishReason=${finishReason ?? 'unknown'})`,
        };
      }

      const usage = data.usageMetadata
        ? {
            promptTokens: data.usageMetadata.promptTokenCount ?? 0,
            completionTokens: data.usageMetadata.candidatesTokenCount ?? 0,
            totalTokens: data.usageMetadata.totalTokenCount ?? 0,
          }
        : undefined;

      return {
        ok: true,
        response: {
          content,
          model: data.modelVersion ?? model,
          ...(usage ? { usage } : {}),
          ...(finishReason ? { finishReason } : {}),
        },
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return {
          ok: false,
          status: 504,
          errorText: `Gemini model ${model} timed out after ${attemptTimeoutMs}ms`,
          timedOut: true,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        status: 503,
        errorText: `Gemini network error: ${message.slice(0, 200)}`,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  const callModelStream = async (
    model: string,
    payload: ReturnType<typeof buildGeminiRequestBody>,
    attemptTimeoutMs: number,
    onChunk?: (chunk: AIStreamChunk) => void,
  ): Promise<
    | { ok: true; response: AIResponse }
    | { ok: false; status: number; errorText: string; timedOut?: boolean; emittedOutput?: boolean }
  > => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), attemptTimeoutMs);
    let emittedOutput = false;

    try {
      const endpoint = `${baseUrl}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = (await response.text()).slice(0, 300);
        return { ok: false, status: response.status, errorText };
      }

      if (!response.body || typeof response.body.getReader !== 'function') {
        const data = (await response.json()) as GeminiGenerateContentResponse;
        const finishReason = data.candidates?.[0]?.finishReason;
        const content = extractCandidateText(data);
        if (!content) {
          return { ok: false, status: 502, errorText: 'Gemini stream returned empty content' };
        }
        onChunk?.({ delta: content, accumulatedChars: content.length, model: data.modelVersion ?? model });
        return {
          ok: true,
          response: {
            content,
            model: data.modelVersion ?? model,
            ...(data.usageMetadata
              ? {
                  usage: {
                    promptTokens: data.usageMetadata.promptTokenCount ?? 0,
                    completionTokens: data.usageMetadata.candidatesTokenCount ?? 0,
                    totalTokens: data.usageMetadata.totalTokenCount ?? 0,
                  },
                }
              : {}),
            ...(finishReason ? { finishReason } : {}),
          },
        };
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';
      let outputText = '';
      let thoughtText = '';
      let resolvedModel = model;
      let finishReason: string | undefined;
      let usage: AIResponse['usage'];

      const processSseFrame = (rawFrame: string) => {
        const dataLines: string[] = [];
        for (const rawLine of rawFrame.split(/\r?\n/)) {
          const line = rawLine.trimEnd();
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
        if (dataLines.length === 0) return;
        const joined = dataLines.join('\n').trim();
        if (!joined || joined === '[DONE]') return;

        let parsed: GeminiGenerateContentResponse;
        try {
          parsed = JSON.parse(joined) as GeminiGenerateContentResponse;
        } catch {
          return;
        }

        if (parsed.modelVersion) {
          resolvedModel = parsed.modelVersion;
        }
        if (parsed.candidates?.[0]?.finishReason) {
          finishReason = parsed.candidates[0].finishReason;
        }
        if (parsed.usageMetadata) {
          usage = {
            promptTokens: parsed.usageMetadata.promptTokenCount ?? 0,
            completionTokens: parsed.usageMetadata.candidatesTokenCount ?? 0,
            totalTokens: parsed.usageMetadata.totalTokenCount ?? 0,
          };
        }

        const parts = parsed.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (typeof part.text !== 'string' || part.text.length === 0) continue;
          if (part.thought) {
            thoughtText += part.text;
          } else {
            outputText += part.text;
            emittedOutput = true;
            onChunk?.({
              delta: part.text,
              accumulatedChars: outputText.length,
              model: resolvedModel,
            });
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (value) {
          sseBuffer += decoder.decode(value, { stream: !done });
        }
        if (done) {
          sseBuffer += decoder.decode();
        }

        const frames = sseBuffer.split(/\r?\n\r?\n/);
        sseBuffer = frames.pop() ?? '';
        for (const frame of frames) {
          processSseFrame(frame);
        }

        if (done) {
          if (sseBuffer.trim().length > 0) {
            processSseFrame(sseBuffer);
          }
          break;
        }
      }

      if (finishReason === 'MAX_TOKENS') {
        console.warn('gemini_stream_max_tokens', {
          model: resolvedModel,
          tier: config.tier ?? 'flash',
        });
      }

      const finalContent =
        outputText.trim() || extractValidJsonFromThought(thoughtText);
      if (!finalContent) {
        return {
          ok: false,
          status: 502,
          errorText: `Gemini stream returned empty content (finishReason=${finishReason ?? 'unknown'})`,
        };
      }

      return {
        ok: true,
        response: {
          content: finalContent,
          model: resolvedModel,
          ...(usage ? { usage } : {}),
          ...(finishReason ? { finishReason } : {}),
        },
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return {
          ok: false,
          status: 504,
          errorText: `Gemini stream model ${model} timed out after ${attemptTimeoutMs}ms`,
          timedOut: true,
          emittedOutput,
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        status: 503,
        errorText: `Gemini stream network error: ${message.slice(0, 200)}`,
        emittedOutput,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  return {
    async chat(messages, options = {}) {
      const payload = buildGeminiRequestBody(messages, options);
      const deadlineMs = Date.now() + totalTimeoutMs;
      const tried = new Set<string>();
      const errors: string[] = [];
      let lastErrorText = '';
      let saw404 = false;
      let sawTimeout = false;
      let stoppedEarly = false;

      for (const model of candidates) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs < 3_000) {
          if (errors.length === 0 || sawTimeout) {
            const timeoutError = new Error('Gemini API request timed out');
            timeoutError.name = 'AbortError';
            throw timeoutError;
          }
          stoppedEarly = true;
          break;
        }

        const res = await callModel(model, payload, Math.min(timeoutMs, remainingMs));
        if (res.ok) {
          return res.response;
        }

        tried.add(model);
        errors.push(`${model} -> ${res.status}`);
        lastErrorText = res.errorText;
        if (res.status === 404) {
          saw404 = true;
        }
        if (res.timedOut || res.status === 504 || res.status === 408) {
          sawTimeout = true;
        }
        if (!FALLBACK_STATUSES.has(res.status)) {
          stoppedEarly = true;
          break;
        }
      }

      const remainingBeforeDiscovery = deadlineMs - Date.now();
      if (
        !stoppedEarly &&
        saw404 &&
        errors.length === candidates.length &&
        remainingBeforeDiscovery >= 3_000
      ) {
        const discovered = await discoverLiveModels(
          baseUrl,
          apiKey,
          config.tier ?? 'flash',
          tried,
          remainingBeforeDiscovery,
        );

        for (const model of discovered) {
          const remainingMs = deadlineMs - Date.now();
          if (remainingMs < 3_000) {
            break;
          }
          tried.add(model);
          const res = await callModel(model, payload, Math.min(timeoutMs, remainingMs));
          if (res.ok) {
            return res.response;
          }
          errors.push(`${model} -> ${res.status}`);
          lastErrorText = res.errorText;
          if (res.timedOut || res.status === 504 || res.status === 408) {
            sawTimeout = true;
          }
          if (!FALLBACK_STATUSES.has(res.status)) {
            break;
          }
        }
      }

      if (sawTimeout && errors.every((entry) => entry.endsWith('-> 504') || entry.endsWith('-> 408'))) {
        const timeoutError = new Error(`Gemini API timed out (${errors.join('; ')}): ${lastErrorText}`);
        timeoutError.name = 'AbortError';
        throw timeoutError;
      }

      throw new Error(`Gemini API error (${errors.join('; ')}): ${lastErrorText}`);
    },

    async chatStream(messages, options = {}) {
      const payload = buildGeminiRequestBody(messages, options);
      const deadlineMs = Date.now() + totalTimeoutMs;
      const tried = new Set<string>();
      const errors: string[] = [];
      let lastErrorText = '';
      let saw404 = false;
      let sawTimeout = false;
      let stoppedEarly = false;

      for (const model of candidates) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs < 3_000) {
          if (errors.length === 0 || sawTimeout) {
            const timeoutError = new Error('Gemini API request timed out');
            timeoutError.name = 'AbortError';
            throw timeoutError;
          }
          stoppedEarly = true;
          break;
        }

        const res = await callModelStream(
          model,
          payload,
          Math.min(timeoutMs, remainingMs),
          options.onChunk,
        );
        if (res.ok) {
          return res.response;
        }

        tried.add(model);
        errors.push(`${model} -> ${res.status}`);
        lastErrorText = res.errorText;
        if (res.status === 404) {
          saw404 = true;
        }
        if (res.timedOut || res.status === 504 || res.status === 408) {
          sawTimeout = true;
        }
        if (res.emittedOutput || !FALLBACK_STATUSES.has(res.status)) {
          stoppedEarly = true;
          break;
        }
      }

      const remainingBeforeDiscovery = deadlineMs - Date.now();
      if (
        !stoppedEarly &&
        saw404 &&
        errors.length === candidates.length &&
        remainingBeforeDiscovery >= 3_000
      ) {
        const discovered = await discoverLiveModels(
          baseUrl,
          apiKey,
          config.tier ?? 'flash',
          tried,
          remainingBeforeDiscovery,
        );

        for (const model of discovered) {
          const remainingMs = deadlineMs - Date.now();
          if (remainingMs < 3_000) {
            break;
          }
          tried.add(model);
          const res = await callModelStream(
            model,
            payload,
            Math.min(timeoutMs, remainingMs),
            options.onChunk,
          );
          if (res.ok) {
            return res.response;
          }
          errors.push(`${model} -> ${res.status}`);
          lastErrorText = res.errorText;
          if (res.timedOut || res.status === 504 || res.status === 408) {
            sawTimeout = true;
          }
          if (res.emittedOutput || !FALLBACK_STATUSES.has(res.status)) {
            break;
          }
        }
      }

      if (sawTimeout && errors.every((entry) => entry.endsWith('-> 504') || entry.endsWith('-> 408'))) {
        const timeoutError = new Error(`Gemini API timed out (${errors.join('; ')}): ${lastErrorText}`);
        timeoutError.name = 'AbortError';
        throw timeoutError;
      }

      throw new Error(`Gemini API error (${errors.join('; ')}): ${lastErrorText}`);
    },
  };
};
