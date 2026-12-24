export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AIResponse {
  content: string;
  model: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

export interface AIProvider {
  chat(
    messages: ChatMessage[],
    options?: { temperature?: number; maxTokens?: number },
  ): Promise<AIResponse>;
}

export const DEFAULT_GEMINI_PRO_MODEL = 'gemini-helium';
export const DEFAULT_GEMINI_FLASH_MODEL = 'gemini-helium';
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

const FALLBACK_STATUSES = new Set([404, 429, 500, 502, 503]);
const EXCLUDED_DISCOVERED_MODEL =
  /(embedding|tts|image|audio|veo|imagen|aqa|robotics|computer-use|vision|exp-0827|1\.0|1\.5)/i;

const buildGeminiRequestBody = (
  messages: ChatMessage[],
  options: { temperature?: number; maxTokens?: number },
) => {
  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const msg of messages) {
    const trimmed = msg.content.trim();
    if (!trimmed) continue;
    if (msg.role === 'system') {
      systemParts.push({ text: trimmed });
    } else {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: trimmed }],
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

const extractCandidateText = (data: GeminiGenerateContentResponse): string => {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  // Prefer non-thought output parts when Gemini reasoning models return thought segments.
  const outputParts = parts.filter((part) => !part.thought && typeof part.text === 'string');
  const selected = outputParts.length > 0 ? outputParts : parts;
  return selected
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim();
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
      if (alreadyTried.has(id) || seenIds.has(id)) continue;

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

    return ranked.slice(0, 2).map((entry) => entry.id);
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
  ): Promise<{ ok: true; response: AIResponse } | { ok: false; status: number; errorText: string }> => {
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
      const content = extractCandidateText(data);
      if (!content) {
        return {
          ok: false,
          status: 502,
          errorText: `Gemini API returned empty content (finishReason=${data.candidates?.[0]?.finishReason ?? 'unknown'})`,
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
        },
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
      let stoppedEarly = false;

      for (const model of candidates) {
        const remainingMs = deadlineMs - Date.now();
        if (remainingMs < 3_000) {
          if (errors.length === 0) {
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
          if (!FALLBACK_STATUSES.has(res.status)) {
            break;
          }
        }
      }

      throw new Error(`Gemini API error (${errors.join('; ')}): ${lastErrorText}`);
    },
  };
};
