import type { Env } from '../index';
import { parseAllowedEmails } from './cloudflareAccess';

export type UserRole = 'owner' | 'member';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  syncKeyId: string;
}

interface UserRow {
  id: string;
  email: string;
  role: string;
  sync_key_id: string;
}

const textEncoder = new TextEncoder();

const sha256Hex = async (input: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(input));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
};

export const resolveUserRole = (env: Env, rawEmail: string): UserRole => {
  const normalizedEmail = rawEmail.trim().toLowerCase();
  const configuredAdmin = env.ADMIN_EMAIL?.trim().toLowerCase();
  const firstAllowed = parseAllowedEmails(env.CF_ACCESS_ALLOWED_EMAIL).find((entry) => entry !== '*');
  const ownerEmail = configuredAdmin || firstAllowed;

  return normalizedEmail.length > 0 && Boolean(ownerEmail?.includes('@')) && ownerEmail === normalizedEmail
    ? 'owner'
    : 'member';
};

export const resolveOrProvisionUser = async (
  env: Env,
  rawEmail: string,
): Promise<AuthenticatedUser> => {
  const email = rawEmail.trim().toLowerCase();
  const role = resolveUserRole(env, email);

  if (!env.SYNC_DB) {
    const emailHash = await sha256Hex(email);
    return {
      id: `ephemeral-${emailHash.slice(0, 16)}`,
      email,
      role,
      syncKeyId: '',
    };
  }

  const existing = await env.SYNC_DB.prepare(
    'SELECT id, email, role, sync_key_id FROM users WHERE email = ? LIMIT 1',
  ).bind(email).first<UserRow>();

  if (existing) {
    if (existing.role !== role) {
      await env.SYNC_DB.prepare('UPDATE users SET role = ? WHERE id = ?')
        .bind(role, existing.id)
        .run();
    }

    return {
      id: existing.id,
      email: existing.email,
      role,
      syncKeyId: existing.sync_key_id,
    };
  }

  const now = new Date().toISOString();
  let syncKeyId: string | null = null;
  let insertedFreshSyncKeyId: string | null = null;

  const trimmedRecoveryKey = env.IRONBASE_SYNC_RECOVERY_KEY?.trim();
  if (role === 'owner' && trimmedRecoveryKey) {
    const exactHash = await sha256Hex(trimmedRecoveryKey);
    const legacyRow = await env.SYNC_DB.prepare(
      'SELECT id FROM sync_keys WHERE key_hash = ? AND revoked_at IS NULL LIMIT 1',
    ).bind(exactHash).first<{ id: string }>();

    if (legacyRow) {
      syncKeyId = legacyRow.id;
    } else if (trimmedRecoveryKey.toUpperCase() !== trimmedRecoveryKey) {
      const upperHash = await sha256Hex(trimmedRecoveryKey.toUpperCase());
      const upperLegacyRow = await env.SYNC_DB.prepare(
        'SELECT id FROM sync_keys WHERE key_hash = ? AND revoked_at IS NULL LIMIT 1',
      ).bind(upperHash).first<{ id: string }>();
      if (upperLegacyRow) {
        syncKeyId = upperLegacyRow.id;
      }
    }
  }

  if (!syncKeyId) {
    const freshSyncKeyId = crypto.randomUUID();
    const freshKeyHash = await sha256Hex(`${crypto.randomUUID()}:${crypto.randomUUID()}`);
    await env.SYNC_DB.prepare(
      'INSERT INTO sync_keys (id, key_hash, created_at) VALUES (?, ?, ?)',
    ).bind(freshSyncKeyId, freshKeyHash, now).run();
    syncKeyId = freshSyncKeyId;
    insertedFreshSyncKeyId = freshSyncKeyId;
  }

  const newUserId = crypto.randomUUID();
  await env.SYNC_DB.prepare(
    'INSERT OR IGNORE INTO users (id, email, role, sync_key_id, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(newUserId, email, role, syncKeyId, now, now).run();

  const resolved = await env.SYNC_DB.prepare(
    'SELECT id, email, role, sync_key_id FROM users WHERE email = ? LIMIT 1',
  ).bind(email).first<UserRow>();

  if (!resolved) {
    if (insertedFreshSyncKeyId) {
      await env.SYNC_DB.prepare('DELETE FROM sync_keys WHERE id = ?')
        .bind(insertedFreshSyncKeyId)
        .run()
        .catch(() => undefined);
    }
    throw new Error('Failed to resolve provisioned user');
  }

  if (insertedFreshSyncKeyId && resolved.sync_key_id !== insertedFreshSyncKeyId) {
    await env.SYNC_DB.prepare('DELETE FROM sync_keys WHERE id = ?')
      .bind(insertedFreshSyncKeyId)
      .run()
      .catch(() => undefined);
  }

  return {
    id: resolved.id,
    email: resolved.email,
    role: resolved.role === 'owner' ? 'owner' : 'member',
    syncKeyId: resolved.sync_key_id,
  };
};
