import { Hono } from 'hono';
import { cors } from 'hono/cors';

import { jsonResponse } from './lib/webAuth';
import { authMiddleware } from './middleware/auth';
import { aiRoutes } from './routes/ai';
import { chatgptActionRoutes } from './routes/chatgptAction';
import { chatgptPlanInboxRoutes } from './routes/chatgptPlanInbox';
import { syncRoutes } from './routes/sync';
import { webApiRoutes } from './routes/webApi';

export interface Env {
  DEEPSEEK_API_KEY: string;
  AUTH_TOKEN?: string;
  CHATGPT_SYNC_WRITE_SECRET?: string;
  CHATGPT_SYNC_INTERNAL_SECRET?: string;
  ENVIRONMENT: string;
  SYNC_DB: D1Database;
  SYNC_SNAPSHOTS: R2Bucket;
  ALLOWED_ORIGIN?: string;
  DEEPSEEK_BASE_URL?: string;
  DEEPSEEK_MODEL?: string;
  ASSETS?: Fetcher;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCESS_ALLOWED_EMAIL?: string;
  IRONBASE_SYNC_RECOVERY_KEY?: string;
  IRONBASE_PERSONAL_SYNC_CODE?: string;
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
  allowMethods: ['GET', 'POST', 'PUT', 'OPTIONS'],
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

// Auth middleware for all /ai routes
app.use('/ai/*', authMiddleware);

// Mount AI routes
app.route('/ai', aiRoutes);

app.route('/sync', syncRoutes);
app.route('/sync/chatgpt/plans', chatgptPlanInboxRoutes);
app.route('/api/actions', chatgptActionRoutes);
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

export default app;
