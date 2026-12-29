import type { Context } from 'hono';
import type { ZodType } from 'zod';

import type { Env } from '../index';
import type { AIProvider, ChatMessage } from '../services/gemini';

export class TruncatedAIResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TruncatedAIResponseError';
  }
}

export class AIValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AIValidationError';
  }
}

export interface AIHandlerConfig<T = any> {
  schema: ZodType<T>;
  createProvider: (apiKey: string, env: Env) => AIProvider;
  buildPrompt: (data: T) => ChatMessage[];
  chatOptions?: { temperature?: number; maxTokens?: number };
  transformResponse?: (content: any, requestData: T) => any;
  rejectTruncated?: boolean;
  envKey: 'GEMINI_API_KEY';
}

const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

// --- JSON Repair / Robust Parsing ---

const stripMarkdownFences = (raw: string): string => {
  const fenced = raw.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (fenced?.[1]) return fenced[1].trim();
  return raw.trim();
};

/**
 * Extract the first complete JSON object from potentially noisy text.
 * Finds the first '{' and its matching '}', handling nested braces.
 */
const extractJSONObject = (text: string): string | null => {
  const start = text.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (escape) {
      escape = false;
      continue;
    }

    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }

    if (ch === '"') {
      inString = !inString;
      continue;
    }

    if (inString) continue;

    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }

  return null;
};

/**
 * Attempt to salvage a truncated JSON object by closing open strings,
 * arrays, and braces.
 */
const salvageTruncatedJSON = (text: string): unknown | null => {
  let salvaged = text;

  let inString = false;
  let escape = false;
  for (let i = 0; i < salvaged.length; i++) {
    const ch = salvaged[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\') { escape = true; continue; }
    if (ch === '"') inString = !inString;
  }
  if (inString) salvaged += '"';

  const braceStack: string[] = [];
  inString = false;
  escape = false;
  for (const ch of salvaged) {
    if (escape) { escape = false; continue; }
    if (ch === '\\') { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') braceStack.push('}');
    else if (ch === '[') braceStack.push(']');
    else if (ch === '}' || ch === ']') {
      if (braceStack.length > 0 && braceStack[braceStack.length - 1] === ch) braceStack.pop();
    }
  }
  salvaged += braceStack.reverse().join('');

  salvaged = salvaged.replace(/,(\s*[}\]])/g, '$1');

  try {
    return JSON.parse(salvaged);
  } catch {
    return null;
  }
};

const parseAIResponse = (content: string, options?: { allowSalvage?: boolean }): unknown => {
  const allowSalvage = options?.allowSalvage ?? true;

  try {
    return JSON.parse(content);
  } catch { /* fall through */ }

  const stripped = stripMarkdownFences(content);
  try {
    return JSON.parse(stripped);
  } catch { /* fall through */ }

  const extracted = extractJSONObject(stripped);
  if (extracted) {
    try {
      return JSON.parse(extracted);
    } catch { /* fall through */ }

    if (allowSalvage) {
      const salvaged = salvageTruncatedJSON(extracted);
      if (salvaged !== null) return salvaged;
    }
  }

  if (allowSalvage) {
    const directSalvaged = salvageTruncatedJSON(stripped);
    if (directSalvaged !== null) return directSalvaged;
  }

  if (!allowSalvage) {
    throw new TruncatedAIResponseError('AI 生成内容不完整或被截断，请减少周数或点击重试。');
  }

  throw new SyntaxError(`Failed to parse AI response as JSON. Raw content (first 500 chars): ${content.slice(0, 500)}`);
};

const resolveStructuredResponse = <T,>(
  response: { content: string; finishReason?: string },
  config: AIHandlerConfig<T>,
  requestData: T,
): any => {
  if (config.rejectTruncated && response.finishReason === 'MAX_TOKENS') {
    throw new TruncatedAIResponseError(
      'AI 生成的计划因内容过长被截断，请减少训练周数或点击重试。',
    );
  }

  const content = parseAIResponse(response.content, { allowSalvage: !config.rejectTruncated });

  return config.transformResponse ? config.transformResponse(content, requestData) : content;
};

/**
 * Factory that creates a Hono route handler for AI endpoints.
 * Eliminates the repeated pattern of:
 *   body parse → schema validate → provider create → prompt build → AI call → JSON parse → respond.
 */
export const createAIHandler = <T = any>(config: AIHandlerConfig<T>) => {
  return async (c: Context<{ Bindings: Env }>) => {
    const contentLength = Number(c.req.header('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
      return c.json({ error: 'Request body too large' }, 413);
    }

    const rawBody = await c.req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BODY_BYTES) {
      return c.json({ error: 'Request body too large' }, 413);
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }

    const parsed = config.schema.safeParse(body);

    if (!parsed.success) {
      return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400);
    }

    const apiKey = c.env[config.envKey];
    if (!apiKey || apiKey.trim().length === 0) {
      return c.json({ error: 'Google AI Studio (GEMINI_API_KEY) is not configured' }, 503);
    }

    const provider = config.createProvider(apiKey.trim(), c.env);
    const requestData = parsed.data as T;
    const messages = config.buildPrompt(requestData);
    const athleteContext =
      typeof (parsed.data as Record<string, unknown>)?.athleteContext === 'string'
        ? ((parsed.data as Record<string, unknown>).athleteContext as string).trim()
        : '';
    if (athleteContext) {
      const guardrailBlock = [
        '\n\n--- ATHLETE SSOT & SAFETY REDLINES (MANDATORY) ---',
        'You MUST strictly follow these athlete-specific constraints, injury blacklists, approved whitelist substitutions, volume limits, and reactive deload rules in every exercise choice, prescription, and coaching recommendation:',
        athleteContext,
      ].join('\n');
      const systemMsg = messages.find((m) => m.role === 'system');
      if (systemMsg) {
        systemMsg.content += guardrailBlock;
      } else {
        messages.unshift({ role: 'system', content: guardrailBlock });
      }
    }

    const wantsStream =
      new URL(c.req.url).searchParams.get('stream') === '1' ||
      (c.req.header('accept') ?? '').toLowerCase().includes('text/event-stream');

    if (wantsStream && typeof provider.chatStream === 'function') {
      const textEncoder = new TextEncoder();
      const formatSse = (event: string, payload: unknown) =>
        textEncoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);

      let closed = false;

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const safeEnqueue = (chunk: Uint8Array) => {
            if (closed) return;
            try {
              controller.enqueue(chunk);
            } catch {
              closed = true;
            }
          };

          const safeClose = () => {
            if (closed) return;
            closed = true;
            try {
              controller.close();
            } catch { /* already closed */ }
          };

          try {
            safeEnqueue(formatSse('status', { phase: 'streaming' }));
            const response = await provider.chatStream!(messages, {
              ...(config.chatOptions ?? {}),
              onChunk: (chunk) => {
                safeEnqueue(
                  formatSse('chunk', {
                    delta: chunk.delta,
                    chars: chunk.accumulatedChars,
                    model: chunk.model,
                  }),
                );
              },
            });

            const data = resolveStructuredResponse(response, config, requestData);
            safeEnqueue(
              formatSse('result', {
                success: true,
                data,
                model: response.model,
                usage: response.usage,
              }),
            );
          } catch (error) {
            console.error('ai_stream_request_failed', {
              envKey: config.envKey,
              error: error instanceof Error ? error.message : String(error),
            });

            let errorCode = 'AI request failed';
            let message = 'Upstream AI service error';
            if (error instanceof TruncatedAIResponseError || error instanceof AIValidationError) {
              errorCode = 'AI response incomplete';
              message = error.message;
            } else if (error instanceof Error && error.name === 'AbortError') {
              errorCode = 'AI request timed out';
              message = 'Upstream AI request timed out';
            } else if (error instanceof SyntaxError) {
              errorCode = 'AI response invalid';
              message = 'Failed to parse structured AI response';
            } else {
              const rawMessage = error instanceof Error ? error.message : String(error);
              const safeDetail = rawMessage
                .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')
                .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
                .slice(0, 180);
              if (safeDetail) message = `Upstream AI service error: ${safeDetail}`;
            }

            safeEnqueue(formatSse('error', { error: errorCode, message }));
          } finally {
            safeClose();
          }
        },
        cancel() {
          closed = true;
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Accel-Buffering': 'no',
        },
      });
    }

    try {
      const response = await provider.chat(messages, config.chatOptions ?? {});
      const data = resolveStructuredResponse(response, config, requestData);
      return c.json({ success: true, data, model: response.model, usage: response.usage });
    } catch (error) {
      console.error('ai_request_failed', {
        envKey: config.envKey,
        error: error instanceof Error ? error.message : String(error),
      });

      if (error instanceof TruncatedAIResponseError || error instanceof AIValidationError) {
        return c.json({ error: 'AI response incomplete', message: error.message }, 502);
      }

      if (error instanceof Error && error.name === 'AbortError') {
        return c.json({ error: 'AI request timed out', message: 'Upstream AI request timed out' }, 504);
      }

      if (error instanceof SyntaxError) {
        return c.json({ error: 'AI response invalid', message: 'Failed to parse structured AI response' }, 502);
      }

      const rawMessage = error instanceof Error ? error.message : String(error);
      const safeDetail = rawMessage
        .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]')
        .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
        .slice(0, 180);

      return c.json(
        {
          error: 'AI request failed',
          message: safeDetail ? `Upstream AI service error: ${safeDetail}` : 'Upstream AI service error',
        },
        502,
      );
    }
  };
};
