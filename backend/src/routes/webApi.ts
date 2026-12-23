import { Hono, type Context } from 'hono';
import type { Env } from '../index';
import {
  parseAllowedEmails,
  verifyCloudflareAccessRequest,
} from '../lib/cloudflareAccess';
import {
  clearedSessionCookie,
  jsonResponse,
  methodNotAllowed,
} from '../lib/webAuth';
import {
  DEFAULT_GEMINI_FLASH_MODEL,
  DEFAULT_GEMINI_PRO_MODEL,
} from '../services/gemini';
import { aiRoutes } from './ai';
import { syncRoutes } from './sync';

type AppEnv = { Bindings: Env };

export const webApiRoutes = new Hono<AppEnv>();

const MAX_AI_BODY_BYTES = 512 * 1024;
const MAX_SHEETS_BACKUP_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024;

const AI_ENDPOINTS: readonly string[] = [
  'session-summary',
  'daily-strength-analysis',
  'workout-suggestion',
  'nutrition-tags',
  'weekly-review',
  'generate-plan',
  'parse-plan',
];

const POWERLOG_REQUEST_HEADERS = [
  'app-version',
  'client-id',
  'platform',
  'schema-version',
  'snapshot-sha256',
  'expected-sha256',
] as const;

const POWERLOG_RESPONSE_HEADERS = [
  'snapshot-id',
  'created-at',
  'schema-version',
  'snapshot-sha256',
] as const;

const optionalExecutionCtx = (c: Context<AppEnv>): ExecutionContext | undefined => {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
};

const readBodyWithLimit = async (
  request: Request,
  limit: number,
): Promise<Uint8Array | null> => {
  const contentLength = request.headers.get('content-length');
  if (contentLength) {
    const parsed = Number(contentLength);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > limit) return null;
  }
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > limit) {
      try {
        await reader.cancel();
      } catch {
        // ignore cancellation failures
      }
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};

const dispatchSync = async (
  c: Context<AppEnv>,
  allowedMethod: 'GET' | 'POST',
  internalPath: string,
): Promise<Response> => {
  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return jsonResponse(
      { error: auth.reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason: auth.reason },
      auth.reason === 'forbidden_email' ? 403 : 401,
    );
  }
  if (c.req.method !== allowedMethod) return methodNotAllowed(allowedMethod);

  const recoveryKey = c.env.IRONBASE_SYNC_RECOVERY_KEY;
  if (!recoveryKey) {
    return jsonResponse({ error: 'Cloud backup service is temporarily unavailable' }, 503);
  }

  const headers = new Headers();
  headers.set('Authorization', `Bearer ${recoveryKey}`);
  const accept = c.req.header('accept');
  if (accept) headers.set('Accept', accept);
  const contentType = c.req.header('content-type');
  if (contentType) headers.set('Content-Type', contentType);
  for (const name of POWERLOG_REQUEST_HEADERS) {
    const value = c.req.header(`x-powerlog-${name}`);
    if (value) headers.set(`x-powerlog-${name}`, value);
  }

  let body: ArrayBuffer | undefined;
  if (allowedMethod === 'POST') {
    const parsed = await readBodyWithLimit(c.req.raw, MAX_SNAPSHOT_BYTES);
    if (!parsed) return jsonResponse({ error: 'Snapshot is too large' }, 413);
    body = parsed.buffer.slice(parsed.byteOffset, parsed.byteOffset + parsed.byteLength) as ArrayBuffer;
  }

  const upstream = await syncRoutes.fetch(
    new Request(new URL(internalPath, c.req.url), {
      method: allowedMethod,
      headers,
      ...(body ? { body } : {}),
    }),
    c.env,
    optionalExecutionCtx(c),
  );

  const responseHeaders = new Headers();
  responseHeaders.set('Cache-Control', 'no-store');
  responseHeaders.set('X-Content-Type-Options', 'nosniff');
  for (const name of ['content-type', 'content-length'] as const) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  for (const name of POWERLOG_RESPONSE_HEADERS) {
    const value = upstream.headers.get(`x-powerlog-${name}`);
    if (value) responseHeaders.set(`x-powerlog-${name}`, value);
  }

  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
};

webApiRoutes.get('/health', () =>
  jsonResponse({ status: 'ok', service: 'powerlog-backend' }, 200),
);

webApiRoutes.all('/auth/login', () =>
  jsonResponse(
    {
      error: 'Password login has been replaced by Cloudflare Access',
      authMode: 'cloudflare-access',
    },
    410,
  ),
);

webApiRoutes.all('/auth/logout', (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');
  return jsonResponse(
    {
      authenticated: false,
      authMode: 'cloudflare-access',
      logoutUrl: '/cdn-cgi/access/logout',
    },
    200,
    {
      'Set-Cookie': clearedSessionCookie(),
    },
  );
});

webApiRoutes.all('/auth/session', async (c) => {
  if (c.req.method !== 'GET') return methodNotAllowed('GET');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (auth.authenticated) {
    return jsonResponse(
      {
        authenticated: true,
        email: auth.email,
        authMode: 'cloudflare-access',
      },
      200,
    );
  }

  return jsonResponse(
    {
      authenticated: false,
      authMode: 'cloudflare-access',
      reason: auth.reason,
      allowedEmail: parseAllowedEmails(c.env.CF_ACCESS_ALLOWED_EMAIL)[0],
    },
    200,
  );
});

webApiRoutes.all('/ai/status', async (c) => {
  if (c.req.method !== 'GET') return methodNotAllowed('GET');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return jsonResponse(
      { error: auth.reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason: auth.reason },
      auth.reason === 'forbidden_email' ? 403 : 401,
    );
  }

  return jsonResponse(
    {
      configured: Boolean(c.env.GEMINI_API_KEY?.trim()),
      provider: 'google-ai-studio',
      proModel: c.env.GEMINI_PRO_MODEL ?? DEFAULT_GEMINI_PRO_MODEL,
      flashModel: c.env.GEMINI_FLASH_MODEL ?? DEFAULT_GEMINI_FLASH_MODEL,
    },
    200,
  );
});

webApiRoutes.all('/ai/:endpoint', async (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return jsonResponse(
      { error: auth.reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason: auth.reason },
      auth.reason === 'forbidden_email' ? 403 : 401,
    );
  }

  const endpoint = c.req.param('endpoint') ?? '';
  if (!AI_ENDPOINTS.includes(endpoint)) return jsonResponse({ error: 'Not found' }, 404);

  const rawBody = await c.req.arrayBuffer();
  if (rawBody.byteLength > MAX_AI_BODY_BYTES) {
    return jsonResponse({ error: 'Request is too large' }, 413);
  }

  const upstream = await aiRoutes.fetch(
    new Request(new URL(`/${endpoint}`, c.req.url), {
      method: 'POST',
      headers: {
        Accept: c.req.header('accept') ?? 'application/json',
        'Content-Type': c.req.header('content-type') ?? 'application/json',
      },
      body: rawBody,
    }),
    c.env,
    optionalExecutionCtx(c),
  );

  const headers = new Headers(upstream.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(upstream.body, { status: upstream.status, headers });
});

webApiRoutes.all('/sync/status', (c) => dispatchSync(c, 'GET', '/status'));
webApiRoutes.all('/sync/snapshots', (c) => dispatchSync(c, 'GET', '/snapshots'));
webApiRoutes.all('/sync/snapshots/:snapshotId/download', (c) =>
  dispatchSync(c, 'GET', `/snapshots/${encodeURIComponent(c.req.param('snapshotId'))}/download`),
);
webApiRoutes.all('/sync/snapshot/latest', (c) => dispatchSync(c, 'POST', '/snapshot/latest'));
webApiRoutes.all('/sync/snapshot/latest/meta', (c) =>
  dispatchSync(c, 'GET', '/snapshot/latest/meta'),
);
webApiRoutes.all('/sync/snapshot/latest/download', (c) =>
  dispatchSync(c, 'GET', '/snapshot/latest/download'),
);

webApiRoutes.all('/backup/sheets/status', async (c) => {
  if (c.req.method !== 'GET') return methodNotAllowed('GET');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return jsonResponse(
      { error: auth.reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason: auth.reason },
      auth.reason === 'forbidden_email' ? 403 : 401,
    );
  }

  return jsonResponse(
    {
      configured: Boolean(c.env.GOOGLE_SHEETS_WEBHOOK_URL?.trim()),
    },
    200,
  );
});

webApiRoutes.all('/backup/sheets', async (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return jsonResponse(
      { error: auth.reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason: auth.reason },
      auth.reason === 'forbidden_email' ? 403 : 401,
    );
  }

  const webhookUrl = c.env.GOOGLE_SHEETS_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    return jsonResponse(
      { error: 'Google Sheets backup webhook is not configured yet (set GOOGLE_SHEETS_WEBHOOK_URL)' },
      503,
    );
  }

  const rawBytes = await readBodyWithLimit(c.req.raw, MAX_SHEETS_BACKUP_BYTES);
  if (!rawBytes) {
    return jsonResponse({ error: 'Backup payload is too large' }, 413);
  }

  let parsedPayload: Record<string, unknown>;
  try {
    const decoded = new TextDecoder().decode(rawBytes);
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'Invalid backup payload' }, 400);
    }
    parsedPayload = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const outboundBody = JSON.stringify({
    ...parsedPayload,
    ...(c.env.GOOGLE_SHEETS_WEBHOOK_TOKEN?.trim()
      ? { token: c.env.GOOGLE_SHEETS_WEBHOOK_TOKEN.trim() }
      : {}),
  });

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: outboundBody,
      redirect: 'follow',
      signal: controller.signal,
    });

    const text = await response.text();
    let result: Record<string, unknown> | null = null;
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        result = json as Record<string, unknown>;
      }
    } catch {
      result = null;
    }

    if (!result) {
      const looksLikeHtmlAuth =
        /<html|<!doctype|accounts\.google\.com|ServiceLogin/i.test(text) ||
        response.url.includes('accounts.google.com');
      const errorMessage = looksLikeHtmlAuth
        ? 'Google Apps Script 要求登录（请将 Web 应用「谁可以访问」设为「所有人」并重新部署）'
        : `Google Sheets webhook returned non-JSON response (${response.status})`;
      return jsonResponse({ error: errorMessage }, 502);
    }

    if (!response.ok || result.ok !== true) {
      const errorMessage =
        typeof result.error === 'string' && result.error
          ? result.error
          : `Google Sheets webhook failed (${response.status})`;
      return jsonResponse({ error: errorMessage }, 502);
    }

    return jsonResponse(
      {
        success: true,
        syncedAt: new Date().toISOString(),
        ...result,
      },
      200,
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return jsonResponse({ error: 'Google Sheets backup timed out' }, 504);
    }
    return jsonResponse(
      { error: error instanceof Error ? error.message : 'Google Sheets backup failed' },
      502,
    );
  } finally {
    clearTimeout(timeoutId);
  }
});
