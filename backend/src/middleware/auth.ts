import type { Context, Next } from 'hono';

import type { Env } from '../index';

/**
 * Simple bearer token auth for personal use.
 * Token is stored as a Cloudflare secret (AUTH_TOKEN).
 */
export const authMiddleware = async (c: Context<{ Bindings: Env }>, next: Next) => {
  if (!c.env.AUTH_TOKEN || c.env.AUTH_TOKEN.trim().length === 0) {
    return c.json({ error: 'Authentication is not configured' }, 503);
  }

  const authHeader = c.req.header('Authorization');

  if (!authHeader?.startsWith('Bearer ')) {
    return c.json({ error: 'Missing authorization header' }, 401);
  }

  const token = authHeader.slice(7);
  if (!token) {
    return c.json({ error: 'Invalid token' }, 401);
  }

  const encoder = new TextEncoder();
  const tokenHash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token)));
  const expectedHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', encoder.encode(c.env.AUTH_TOKEN))
  );

  let diff = token.length ^ c.env.AUTH_TOKEN.length;
  for (let i = 0; i < 32; i++) {
    diff |= tokenHash[i] ^ expectedHash[i];
  }

  if (diff !== 0) {
    return c.json({ error: 'Invalid token' }, 401);
  }

  await next();
};
