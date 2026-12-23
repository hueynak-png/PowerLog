/** @jest-environment node */

import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

import app, { type Env } from '../../backend/src/index';
import { clearCloudflareAccessJwksCache } from '../../backend/src/lib/cloudflareAccess';
import { SESSION_COOKIE_NAME } from '../../backend/src/lib/webAuth';

const TEAM_DOMAIN = 'https://ironbase-team.cloudflareaccess.com';
const AUD_TAG = 'test-aud-tag-1234567890abcdef';
const ALLOWED_EMAIL = 'hueynak@gmail.com';
const KEY_ID = 'cf-access-key-1';

const encoder = new TextEncoder();

const toBase64Url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const encodeJsonSegment = (value: unknown): string =>
  toBase64Url(encoder.encode(JSON.stringify(value)));

let rsaKeyPair: CryptoKeyPair;
let publicJwk: JsonWebKey & { kid: string };

const signAccessJwt = async (payloadOverrides: Record<string, unknown> = {}): Promise<string> => {
  const now = Math.floor(Date.now() / 1000);
  const headerB64 = encodeJsonSegment({ alg: 'RS256', typ: 'JWT', kid: KEY_ID });
  const payloadB64 = encodeJsonSegment({
    iss: TEAM_DOMAIN,
    aud: [AUD_TAG],
    email: ALLOWED_EMAIL,
    iat: now - 10,
    exp: now + 3600,
    ...payloadOverrides,
  });

  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    rsaKeyPair.privateKey,
    encoder.encode(`${headerB64}.${payloadB64}`),
  );

  return `${headerB64}.${payloadB64}.${toBase64Url(new Uint8Array(signature))}`;
};

const createMockAssets = (): Fetcher => ({
  async fetch(input: RequestInfo | URL): Promise<Response> {
    const url = typeof input === 'string' ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response('<!doctype html><html><body>IronBase SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname === '/_expo/static/app.js') {
      return new Response('console.log("app");', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      });
    }
    return new Response('Not found', { status: 404 });
  },
});

const baseEnv = (extra: Partial<Env> = {}): Env =>
  ({
    ENVIRONMENT: 'production',
    GEMINI_API_KEY: 'gem-key',
    GEMINI_PRO_MODEL: 'gemini-2.5-pro',
    GEMINI_FLASH_MODEL: 'gemini-2.5-flash',
    CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    CF_ACCESS_AUD: AUD_TAG,
    CF_ACCESS_ALLOWED_EMAIL: ALLOWED_EMAIL,
    ASSETS: createMockAssets(),
    ...extra,
  }) as unknown as Env;

describe('unified Cloudflare Worker with Cloudflare Access, Google AI Studio & Sheets Backup', () => {
  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    rsaKeyPair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    );
    const exported = await crypto.subtle.exportKey('jwk', rsaKeyPair.publicKey);
    publicJwk = { ...exported, kid: KEY_ID };
  });

  beforeEach(() => {
    clearCloudflareAccessJwksCache();
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch in test: ${url}`);
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('verifies Cloudflare Access RS256 JWT (header & cookie) for hueynak@gmail.com and disables password login', async () => {
    const env = baseEnv();

    const login = await app.request('/api/auth/login', { method: 'POST', body: '{}' }, env);
    expect(login.status).toBe(410);

    const anon = await app.request('/api/auth/session', {}, env);
    expect(anon.status).toBe(200);
    await expect(anon.json()).resolves.toMatchObject({
      authenticated: false,
      authMode: 'cloudflare-access',
      reason: 'missing_token',
      allowedEmail: ALLOWED_EMAIL,
    });

    const validJwt = await signAccessJwt();

    const viaHeader = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(viaHeader.status).toBe(200);
    await expect(viaHeader.json()).resolves.toEqual({
      authenticated: true,
      email: ALLOWED_EMAIL,
      authMode: 'cloudflare-access',
    });

    const viaCookie = await app.request(
      '/api/auth/session',
      { headers: { Cookie: `CF_Authorization=${validJwt}` } },
      env,
    );
    expect(viaCookie.status).toBe(200);
    await expect(viaCookie.json()).resolves.toEqual({
      authenticated: true,
      email: ALLOWED_EMAIL,
      authMode: 'cloudflare-access',
    });

    const logout = await app.request('/api/auth/logout', { method: 'POST' }, env);
    expect(logout.status).toBe(200);
    await expect(logout.json()).resolves.toEqual({
      authenticated: false,
      authMode: 'cloudflare-access',
      logoutUrl: '/cdn-cgi/access/logout',
    });
    expect(logout.headers.get('set-cookie')).toContain(`${SESSION_COOKIE_NAME}=; Max-Age=0`);
  });

  it('rejects unauthorized emails, tampered JWTs, expired JWTs, and unconfigured Access fail-closed', async () => {
    const env = baseEnv();

    const wrongEmailJwt = await signAccessJwt({ email: 'stranger@gmail.com' });
    const forbiddenSession = await app.request(
      '/api/auth/session',
      { headers: { 'Cf-Access-Jwt-Assertion': wrongEmailJwt } },
      env,
    );
    await expect(forbiddenSession.json()).resolves.toMatchObject({
      authenticated: false,
      reason: 'forbidden_email',
    });

    const forbiddenApi = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': wrongEmailJwt } },
      env,
    );
    expect(forbiddenApi.status).toBe(403);

    const validJwt = await signAccessJwt();
    const tamperedJwt = `${validJwt.slice(0, -4)}AAAA`;
    const tampered = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': tamperedJwt } },
      env,
    );
    expect(tampered.status).toBe(401);

    const expiredJwt = await signAccessJwt({ exp: Math.floor(Date.now() / 1000) - 60 });
    const expired = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': expiredJwt } },
      env,
    );
    expect(expired.status).toBe(401);

    const unconfiguredEnv = baseEnv({ CF_ACCESS_AUD: undefined });
    const unconfigured = await app.request(
      '/api/sync/status',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      unconfiguredEnv,
    );
    expect(unconfigured.status).toBe(401);
  });

  it('exposes /api/ai/status and /api/backup/sheets/status behind Cloudflare Access and removes ChatGPT routes', async () => {
    const env = baseEnv();

    const unauthStatus = await app.request('/api/ai/status', {}, env);
    expect(unauthStatus.status).toBe(401);

    const validJwt = await signAccessJwt();

    const aiStatus = await app.request(
      '/api/ai/status',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(aiStatus.status).toBe(200);
    await expect(aiStatus.json()).resolves.toEqual({
      configured: true,
      provider: 'google-ai-studio',
      proModel: 'gemini-2.5-pro',
      flashModel: 'gemini-2.5-flash',
    });

    const sheetsStatus = await app.request(
      '/api/backup/sheets/status',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(sheetsStatus.status).toBe(200);
    await expect(sheetsStatus.json()).resolves.toEqual({ configured: false });

    const removedChatgpt = await app.request(
      '/api/sync/chatgpt/plans/pending',
      { headers: { 'Cf-Access-Jwt-Assertion': validJwt } },
      env,
    );
    expect(removedChatgpt.status).toBe(404);
  });

  it('routes weekly-review and generate-plan through GEMINI_API_KEY (Pro -> Flash fallback) and proxies Google Sheets webhook', async () => {
    const jwt = await signAccessJwt();
    const envNoKey = baseEnv({ GEMINI_API_KEY: '' });

    const weekly = await app.request(
      '/api/ai/weekly-review',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessions: [],
          bodyweightEntries: [],
        }),
      },
      envNoKey,
    );
    expect(weekly.status).toBe(503);
    await expect(weekly.json()).resolves.toEqual({
      error: 'Google AI Studio (GEMINI_API_KEY) is not configured',
    });

    // Verify Pro -> Flash automatic fallback on 429
    const geminiCalls: string[] = [];
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        geminiCalls.push(url);
        expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('gem-key');
        if (url.includes('gemini-2.5-pro')) {
          return new Response('rate limited', { status: 429 });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 'ok', highlights: [], suggestions: [] }) }] } }],
            modelVersion: 'gemini-2.5-flash',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://script.google.com/macros/s/test-deploy/exec') {
        const body = JSON.parse(String(init?.body ?? '{}'));
        expect(body.token).toBe('sheet-secret');
        return new Response(JSON.stringify({ ok: true, rowsWritten: 12 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch in test: ${url}`);
    }) as unknown as typeof fetch;

    const fallbackWeekly = await app.request(
      '/api/ai/weekly-review',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessions: [], bodyweightEntries: [] }),
      },
      baseEnv(),
    );
    expect(fallbackWeekly.status).toBe(200);
    await expect(fallbackWeekly.json()).resolves.toMatchObject({
      success: true,
      model: 'gemini-2.5-flash',
    });
    expect(geminiCalls).toHaveLength(2);
    expect(geminiCalls[0]).toContain('gemini-2.5-pro:generateContent');
    expect(geminiCalls[1]).toContain('gemini-2.5-flash:generateContent');

    const sheetsSync = await app.request(
      '/api/backup/sheets',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ exportedAt: '2026-12-22T00:00:00Z', config: {}, workoutRows: [] }),
      },
      baseEnv({
        GOOGLE_SHEETS_WEBHOOK_URL: 'https://script.google.com/macros/s/test-deploy/exec',
        GOOGLE_SHEETS_WEBHOOK_TOKEN: 'sheet-secret',
      }),
    );
    expect(sheetsSync.status).toBe(200);
    await expect(sheetsSync.json()).resolves.toMatchObject({
      success: true,
      rowsWritten: 12,
    });

    // Reject HTML login page returned with HTTP 200 instead of falsely reporting success
    globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('<!DOCTYPE html><html><title>Google Accounts</title></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }) as unknown as typeof fetch;

    const htmlRejected = await app.request(
      '/api/backup/sheets',
      {
        method: 'POST',
        headers: {
          'Cf-Access-Jwt-Assertion': jwt,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ exportedAt: '2026-12-22T00:00:00Z', config: {}, workoutRows: [] }),
      },
      baseEnv({
        GOOGLE_SHEETS_WEBHOOK_URL: 'https://script.google.com/macros/s/test-deploy/exec',
        GOOGLE_SHEETS_WEBHOOK_TOKEN: 'sheet-secret',
      }),
    );
    expect(htmlRejected.status).toBe(502);
    await expect(htmlRejected.json()).resolves.toMatchObject({
      error: expect.stringContaining('所有人'),
    });
  });

  it('serves static assets, SPA fallback for dynamic routes, and 404 JSON for unknown /api/*', async () => {
    const env = baseEnv();

    const root = await app.request('/', {}, env);
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('IronBase SPA');

    const health = await app.request('/api/health', {}, env);
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ status: 'ok', service: 'powerlog-backend' });

    const unknownApi = await app.request('/api/does-not-exist', {}, env);
    expect(unknownApi.status).toBe(404);
    await expect(unknownApi.json()).resolves.toEqual({ error: 'Not found' });

    const dynamicRoute = await app.request('/workout/session-123/summary', {}, env);
    expect(dynamicRoute.status).toBe(200);
    expect(await dynamicRoute.text()).toContain('IronBase SPA');

    const missingAsset = await app.request('/_expo/static/missing-chunk.js', {}, env);
    expect(missingAsset.status).toBe(404);
  });
});
