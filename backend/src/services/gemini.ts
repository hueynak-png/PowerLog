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

export const DEFAULT_GEMINI_PRO_MODEL = 'gemini-2.5-pro';
export const DEFAULT_GEMINI_FLASH_MODEL = 'gemini-2.5-flash';
const DEFAULT_GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export interface GeminiProviderConfig {
  baseUrl?: string;
  model?: string;
  fallbackModel?: string;
  timeoutMs?: number;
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

const FALLBACK_STATUSES = new Set([404, 429, 500, 503]);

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

/**
 * Native Google AI Studio (Gemini API) provider.
 * Uses `x-goog-api-key` header and structured JSON `responseMimeType`,
 * with automatic fallback from Pro to Flash if quota/availability limits occur.
 */
export const createGeminiProvider = (
  apiKey: string,
  config: GeminiProviderConfig = {},
): AIProvider => {
  const baseUrl = (config.baseUrl ?? DEFAULT_GEMINI_API_BASE).replace(/\/+$/, '');
  const primaryModel = config.model?.trim() || DEFAULT_GEMINI_FLASH_MODEL;
  const fallbackModel =
    config.fallbackModel?.trim() && config.fallbackModel.trim() !== primaryModel
      ? config.fallbackModel.trim()
      : undefined;
  const timeoutMs = config.timeoutMs ?? 60_000;

  const callModel = async (
    model: string,
    payload: ReturnType<typeof buildGeminiRequestBody>,
  ): Promise<{ ok: true; response: AIResponse } | { ok: false; status: number; errorText: string }> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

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
      const primary = await callModel(primaryModel, payload);
      if (primary.ok) {
        return primary.response;
      }

      if (fallbackModel && FALLBACK_STATUSES.has(primary.status)) {
        const fallback = await callModel(fallbackModel, payload);
        if (fallback.ok) {
          return fallback.response;
        }
        throw new Error(
          `Gemini API error (${primaryModel} -> ${primary.status}; fallback ${fallbackModel} -> ${fallback.status}): ${fallback.errorText}`,
        );
      }

      throw new Error(`Gemini API error (${primaryModel} -> ${primary.status}): ${primary.errorText}`);
    },
  };
};
