import { Hono } from 'hono';
import { cors } from 'hono/cors';

import type { RestTimerDurableNamespace } from './durable/restTimerAlarm';
import { checkAndConsumeAiQuota, getAiTierForEndpoint } from './lib/aiQuota';
import { jsonResponse } from './lib/webAuth';
import { authMiddleware } from './middleware/auth';
import { aiRoutes } from './routes/ai';
import { webApiRoutes } from './routes/webApi';
import { handleScheduledPush } from './services/pushScheduler';

export interface Env {
  GEMINI_API_KEY?: string;
  GEMINI_PRO_MODEL?: string;
  GEMINI_FLASH_MODEL?: string;
  GEMINI_API_BASE_URL?: string;
  AUTH_TOKEN?: string;
  ENVIRONMENT: string;
  LOCAL_DEV_EMAIL?: string;
  SYNC_DB: D1Database;
  SYNC_SNAPSHOTS: R2Bucket;
  ALLOWED_ORIGIN?: string;
  ASSETS?: Fetcher;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCESS_ALLOWED_EMAIL?: string;
  ADMIN_EMAIL?: string;
  AI_RATE_LIMIT_PER_MIN?: string;
  AI_DAILY_PRO_LIMIT?: string;
  AI_DAILY_FLASH_LIMIT?: string;
  IRONBASE_SYNC_RECOVERY_KEY?: string;
  GOOGLE_SHEETS_WEBHOOK_URL?: string;
  GOOGLE_SHEETS_WEBHOOK_TOKEN?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  REST_TIMER_DO?: RestTimerDurableNamespace;
}

const app = new Hono<{ Bindings: Env }>();

// CORS for frontend. Configure allowed browser origins via ALLOWED_ORIGIN
// (comma-separated). In production, only explicitly allowed origins are
// reflected; requests without an Origin header continue to work.
app.use('*', cors({
  origin: (origin, c) => {
    const allowedOrigins = (c.env.ALLOWED_ORIGIN ?? '')
      .split(',')
      .map((value: string) => value.trim())
      .filter(Boolean);

    if (c.env.ENVIRONMENT === 'production') {
      return allowedOrigins.includes(origin) ? origin : '';
    }

    if (allowedOrigins.length === 0) {
      return origin;
    }

    return allowedOrigins.includes(origin) ? origin : '';
  },
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: [
    'Content-Type',
    'Authorization',
    'X-PowerLog-App-Version',
    'X-PowerLog-Client-Id',
    'X-PowerLog-Platform',
    'X-PowerLog-Schema-Version',
    'X-PowerLog-Snapshot-Sha256',
    'X-PowerLog-Expected-Sha256',
  ],
  exposeHeaders: [
    'X-PowerLog-Created-At',
    'X-PowerLog-Schema-Version',
    'X-PowerLog-Snapshot-Id',
    'X-PowerLog-Snapshot-Sha256',
  ],
}));

// Auth middleware + quota enforcement & security headers for legacy /ai/* bearer routes
app.use('/ai/*', authMiddleware);
app.use('/ai/*', async (c, next) => {
  const endpoint = new URL(c.req.url).pathname.replace(/^\/ai\//, '').split('/')[0] ?? '';
  const tier = getAiTierForEndpoint(endpoint);
  if (tier && c.env.SYNC_DB) {
    const quotaCheck = await checkAndConsumeAiQuota(c.env, 'bearer-token-client', tier);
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
  }

  await next();
  c.res.headers.set('Cache-Control', 'no-store');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
});

// Mount AI routes
app.route('/ai', aiRoutes);

// Lightweight CSRF protection for state-changing /api/* requests.
// Safe (read-only) methods pass through untouched; browser state-changing
// requests are checked for cross-site / cross-origin markers and for
// cross-site simple form content types.
const CSRF_BLOCKED_CONTENT_TYPES = new Set<string>([
  'text/plain',
  'application/x-www-form-urlencoded',
  'multipart/form-data',
]);

app.use('/api/*', async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }

  const requestUrl = new URL(c.req.url);

  // 1) Browser-provided fetch metadata: reject cross-site state changes.
  if ((c.req.header('sec-fetch-site') ?? '').trim().toLowerCase() === 'cross-site') {
    return jsonResponse({ error: 'Cross-site request blocked' }, 403);
  }

  // 2) Origin allowlist check against same-origin + ALLOWED_ORIGIN.
  const originHeader = (c.req.header('origin') ?? '').trim();
  if (originHeader) {
    const allowedOrigins = (c.env.ALLOWED_ORIGIN ?? '')
      .split(',')
      .map((value: string) => value.trim())
      .filter(Boolean);

    const normalizedOrigin = originHeader.toLowerCase();
    const isSameOrigin = normalizedOrigin === requestUrl.origin.toLowerCase();
    const isAllowlisted = allowedOrigins.some(
      (allowed: string) => allowed.toLowerCase() === normalizedOrigin,
    );
    const enforceOriginCheck =
      c.env.ENVIRONMENT === 'production' || allowedOrigins.length > 0;

    if (enforceOriginCheck && !isSameOrigin && !isAllowlisted) {
      return jsonResponse({ error: 'Cross-origin request blocked' }, 403);
    }
  }

  // 3) Cross-site simple form content types are never used by this API.
  // The permanently disabled legacy password login endpoint (always 410) does
  // not mutate state, so it is exempt here to keep its canonical response.
  if (requestUrl.pathname !== '/api/auth/login') {
    const contentTypeHeader = c.req.header('content-type');
    if (contentTypeHeader !== undefined) {
      const contentType = contentTypeHeader.split(';')[0].trim().toLowerCase();
      if (CSRF_BLOCKED_CONTENT_TYPES.has(contentType)) {
        return jsonResponse(
          { error: 'Unsupported content type for state-changing request' },
          415,
        );
      }
    }
  }

  return next();
});

app.route('/api', webApiRoutes);

app.all('/api/*', () => jsonResponse({ error: 'Not found' }, 404));

// Health check / static asset entrypoint
app.get('/', (c) => {
  const assets = c.env.ASSETS;
  if (assets) {
    return assets.fetch(c.req.raw);
  }

  return c.json({ status: 'ok', service: 'powerlog-backend' });
});

// Non-API SPA fallback for Workers Static Assets.
app.get('*', async (c) => {
  const assets = c.env.ASSETS;
  if (!assets) {
    return c.notFound();
  }

  const assetResponse = await assets.fetch(c.req.raw);
  if (assetResponse.status !== 404) {
    return assetResponse;
  }

  const pathname = new URL(c.req.url).pathname;
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1);
  const looksLikeFileAsset = /\.[^./]+$/.test(lastSegment);

  if (!looksLikeFileAsset) {
    return assets.fetch(new Request(new URL('/index.html', c.req.url), {
      method: c.req.method,
      headers: c.req.raw.headers,
    }));
  }

  return assetResponse;
});

const worker = {
  fetch: app.fetch.bind(app),
  request: app.request.bind(app),
  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(handleScheduledPush(controller, env, ctx));
  },
};

export { RestTimerAlarmDO } from './durable/restTimerAlarm';
export { app };
export default worker;
