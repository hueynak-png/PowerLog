import type { AIProvider, ChatMessage, AIResponse } from './deepseek';

/**
 * GPT provider (via relay API) - for advanced coaching tasks:
 * cycle plan generation, weekly reviews, main lift adjustments, deload decisions
 */
export const createGPTProvider = (
  apiKey: string,
  config?: { baseUrl?: string; model?: string; timeoutMs?: number }
): AIProvider => {
  const baseUrl = config?.baseUrl ?? 'https://api.kaopuapi.xyz/v1/chat/completions';
  const model = config?.model ?? 'gpt-5.5';
  const timeoutMs = config?.timeoutMs ?? 60_000;

  return {
    async chat(messages: ChatMessage[], options = {}): Promise<AIResponse> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await fetch(baseUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: options.temperature ?? 0.7,
            max_tokens: options.maxTokens ?? 4000,
            response_format: { type: 'json_object' },
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const error = (await response.text()).slice(0, 300);
          throw new Error(`GPT API error (${response.status}): ${error}`);
        }

        const data = await response.json() as {
          choices?: Array<{ message?: { content?: unknown } }>;
          model?: string;
          usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
        };

        const content = data.choices?.[0]?.message?.content;

        if (typeof content !== 'string' || content.length === 0) {
          throw new Error('GPT API returned empty content');
        }

        const result: AIResponse = {
          content,
          model: data.model ?? model,
        };

        if (data.usage) {
          result.usage = {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          };
        }

        return result;
      } finally {
        clearTimeout(timer);
      }
    },
  };
};
