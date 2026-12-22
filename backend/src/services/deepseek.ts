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
  chat(messages: ChatMessage[], options?: { temperature?: number; maxTokens?: number }): Promise<AIResponse>;
}

/**
 * DeepSeek provider - for daily analysis tasks:
 * session summaries, weekly summaries, nutrition tags, in-workout suggestions
 */
export const createDeepSeekProvider = (
  apiKey: string,
  config: { baseUrl?: string; model?: string; timeoutMs?: number } = {},
): AIProvider => {
  const baseUrl = config.baseUrl ?? 'https://api.deepseek.com/chat/completions';
  const model = config.model ?? 'deepseek-v4-flash';
  const timeoutMs = config.timeoutMs ?? 45_000;

  return {
    async chat(messages, options = {}) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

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
            max_tokens: options.maxTokens ?? 2000,
            response_format: { type: 'json_object' },
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          const error = (await response.text()).slice(0, 300);
          throw new Error(`DeepSeek API error (${response.status}): ${error}`);
        }

        const data = await response.json() as {
          choices?: Array<{ message?: { content?: string } }>;
          model: string;
          usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
        };

        const content = data.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || content.length === 0) {
          throw new Error('DeepSeek API returned empty content');
        }

        return {
          content,
          model: data.model,
          ...(data.usage
            ? {
                usage: {
                  promptTokens: data.usage.prompt_tokens,
                  completionTokens: data.usage.completion_tokens,
                  totalTokens: data.usage.total_tokens,
                },
              }
            : {}),
        };
      } finally {
        clearTimeout(timeoutId);
      }
    },
  };
};
