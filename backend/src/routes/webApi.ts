import { Hono, type Context } from 'hono';
import type { Env } from '../index';
import {
  checkAndConsumeAiQuota,
  getAiQuotaStatus,
  getAiTierForEndpoint,
} from '../lib/aiQuota';
import {
  type CloudflareAccessFailureReason,
  verifyCloudflareAccessRequest,
} from '../lib/cloudflareAccess';
import {
  type AuthenticatedUser,
  resolveOrProvisionUser,
} from '../lib/userProvisioning';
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
import { pushRoutes } from './push';
import {
  downloadLatestSnapshotForKey,
  downloadSnapshotByIdForKey,
  getLatestSnapshotMetaForKey,
  getSyncStatusForKey,
  listSnapshotsForKey,
  MAX_DELTA_BODY_BYTES,
  MAX_SNAPSHOT_BYTES,
  pullDeltaOpsForKey,
  pushDeltaOpsForKey,
  uploadSnapshotForKey,
} from './sync';

type AppEnv = { Bindings: Env };

export const webApiRoutes = new Hono<AppEnv>();

const MAX_AI_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SHEETS_BACKUP_BYTES = 2 * 1024 * 1024;
const bodyDecoder = new TextDecoder();

const optionalExecutionCtx = (c: Context<AppEnv>): ExecutionContext | undefined => {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
};

const authErrorResponse = (reason: CloudflareAccessFailureReason): Response =>
  jsonResponse(
    { error: reason === 'forbidden_email' ? 'Forbidden' : 'Unauthorized', reason },
    reason === 'forbidden_email' ? 403 : 401,
  );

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

const requireSyncUser = async (
  c: Context<AppEnv>,
  allowedMethod: 'GET' | 'POST',
): Promise<AuthenticatedUser | Response> => {
  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return authErrorResponse(auth.reason);
  }
  if (c.req.method !== allowedMethod) return methodNotAllowed(allowedMethod);

  if (!c.env.SYNC_DB || !c.env.SYNC_SNAPSHOTS) {
    return jsonResponse({ error: 'Cloud backup service is temporarily unavailable' }, 503);
  }

  return resolveOrProvisionUser(c.env, auth.email);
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
    const user = await resolveOrProvisionUser(c.env, auth.email);
    return jsonResponse(
      {
        authenticated: true,
        userId: user.id,
        email: user.email,
        role: user.role,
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
    },
    200,
  );
});

webApiRoutes.all('/ai/status', async (c) => {
  if (c.req.method !== 'GET') return methodNotAllowed('GET');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return authErrorResponse(auth.reason);
  }

  const user = await resolveOrProvisionUser(c.env, auth.email);
  const quota = await getAiQuotaStatus(c.env, user.id);

  return jsonResponse(
    {
      configured: Boolean(c.env.GEMINI_API_KEY?.trim()),
      provider: 'google-ai-studio',
      proModel: c.env.GEMINI_PRO_MODEL ?? DEFAULT_GEMINI_PRO_MODEL,
      flashModel: c.env.GEMINI_FLASH_MODEL ?? DEFAULT_GEMINI_FLASH_MODEL,
      quota,
    },
    200,
  );
});

webApiRoutes.all('/ai/:endpoint', async (c) => {
  if (c.req.method !== 'POST') return methodNotAllowed('POST');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return authErrorResponse(auth.reason);
  }

  const endpoint = c.req.param('endpoint') ?? '';
  const tier = getAiTierForEndpoint(endpoint);
  if (!tier) {
    return jsonResponse({ error: 'Not found' }, 404);
  }

  const rawBody = await readBodyWithLimit(c.req.raw, MAX_AI_BODY_BYTES);
  if (!rawBody) {
    return jsonResponse({ error: 'Request is too large' }, 413);
  }

  // Validate JSON structure before resolving/provisioning user or consuming AI quota.
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(bodyDecoder.decode(rawBody));
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }
  if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
    return jsonResponse({ error: 'Invalid request' }, 400);
  }

  const user = await resolveOrProvisionUser(c.env, auth.email);
  const quotaCheck = await checkAndConsumeAiQuota(c.env, user.id, tier);
  if (!quotaCheck.allowed) {
    return jsonResponse(
      {
        error: quotaCheck.error,
        reason: quotaCheck.reason,
        retryAfterSeconds: quotaCheck.retryAfterSeconds,
      },
      429,
      { 'Retry-After': String(quotaCheck.retryAfterSeconds) },
    );
  }

  const requestSearch = new URL(c.req.url).search;
  const upstream = await aiRoutes.fetch(
    new Request(new URL(`/${endpoint}${requestSearch}`, c.req.url), {
      method: 'POST',
      headers: {
        Accept: c.req.header('accept') ?? 'application/json',
        'Content-Type': c.req.header('content-type') ?? 'application/json',
      },
      body: rawBody as BodyInit,
    }),
    c.env,
    optionalExecutionCtx(c),
  );

  const headers = new Headers(upstream.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(upstream.body, { status: upstream.status, headers });
});

webApiRoutes.all('/sync/status', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'GET');
  if (userOrResponse instanceof Response) return userOrResponse;
  return getSyncStatusForKey(c.env, userOrResponse.syncKeyId);
});

webApiRoutes.all('/sync/snapshots', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'GET');
  if (userOrResponse instanceof Response) return userOrResponse;
  return listSnapshotsForKey(c.env, userOrResponse.syncKeyId);
});

webApiRoutes.all('/sync/snapshots/:snapshotId/download', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'GET');
  if (userOrResponse instanceof Response) return userOrResponse;
  return downloadSnapshotByIdForKey(c.env, userOrResponse.syncKeyId, c.req.param('snapshotId') ?? '');
});

webApiRoutes.all('/sync/snapshot/latest', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'POST');
  if (userOrResponse instanceof Response) return userOrResponse;

  const snapshot = await readBodyWithLimit(c.req.raw, MAX_SNAPSHOT_BYTES);
  if (!snapshot) {
    return jsonResponse({ error: 'Snapshot is too large' }, 413);
  }

  return uploadSnapshotForKey(
    c.env,
    userOrResponse.syncKeyId,
    snapshot,
    {
      schemaVersion: c.req.header('X-PowerLog-Schema-Version'),
      sha256: c.req.header('X-PowerLog-Snapshot-Sha256'),
      expectedSha256: c.req.header('X-PowerLog-Expected-Sha256'),
      deltaSeq: c.req.header('X-PowerLog-Delta-Seq'),
      appVersion: c.req.header('X-PowerLog-App-Version'),
      platform: c.req.header('X-PowerLog-Platform'),
      clientId: c.req.header('X-PowerLog-Client-Id'),
    },
    optionalExecutionCtx(c),
  );
});

webApiRoutes.all('/sync/snapshot/latest/meta', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'GET');
  if (userOrResponse instanceof Response) return userOrResponse;
  return getLatestSnapshotMetaForKey(c.env, userOrResponse.syncKeyId);
});

webApiRoutes.all('/sync/snapshot/latest/download', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'GET');
  if (userOrResponse instanceof Response) return userOrResponse;
  return downloadLatestSnapshotForKey(c.env, userOrResponse.syncKeyId);
});

webApiRoutes.all('/sync/delta/push', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'POST');
  if (userOrResponse instanceof Response) return userOrResponse;

  const rawBytes = await readBodyWithLimit(c.req.raw, MAX_DELTA_BODY_BYTES);
  if (!rawBytes) {
    return jsonResponse({ error: 'Delta payload is too large' }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  return pushDeltaOpsForKey(
    c.env,
    userOrResponse.syncKeyId,
    body,
    c.req.header('X-PowerLog-Client-Id'),
    optionalExecutionCtx(c),
  );
});

webApiRoutes.all('/sync/delta/pull', async (c) => {
  const userOrResponse = await requireSyncUser(c, 'GET');
  if (userOrResponse instanceof Response) return userOrResponse;

  const url = new URL(c.req.url);
  return pullDeltaOpsForKey(
    c.env,
    userOrResponse.syncKeyId,
    url.searchParams.get('sinceSeq') ?? undefined,
    url.searchParams.get('limit') ?? undefined,
  );
});

webApiRoutes.all('/backup/sheets/status', async (c) => {
  if (c.req.method !== 'GET') return methodNotAllowed('GET');

  const auth = await verifyCloudflareAccessRequest(c.req.raw, c.env);
  if (!auth.authenticated) {
    return authErrorResponse(auth.reason);
  }

  const user = await resolveOrProvisionUser(c.env, auth.email);
  if (user.role !== 'owner') {
    return jsonResponse({ configured: false, ownerOnly: true }, 200);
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
    return authErrorResponse(auth.reason);
  }

  const user = await resolveOrProvisionUser(c.env, auth.email);
  if (user.role !== 'owner') {
    return jsonResponse(
      { error: 'Google Sheets backup is restricted to the workspace owner' },
      403,
    );
  }

  const webhookUrl = c.env.GOOGLE_SHEETS_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    return jsonResponse(
      { error: 'Google Sheets backup webhook is not configured yet (set GOOGLE_SHEETS_WEBHOOK_URL)' },
      503,
    );
  }

  let parsedWebhookUrl: URL;
  try {
    parsedWebhookUrl = new URL(webhookUrl);
  } catch {
    return jsonResponse({ error: 'Google Sheets backup webhook URL is invalid' }, 500);
  }
  if (parsedWebhookUrl.protocol !== 'https:') {
    return jsonResponse({ error: 'Google Sheets backup webhook must use HTTPS' }, 500);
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

webApiRoutes.route('/push', pushRoutes);
