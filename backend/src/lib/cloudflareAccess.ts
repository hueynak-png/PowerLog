import { getCookie } from './webAuth';

export type CloudflareAccessFailureReason =
  | 'not_configured'
  | 'missing_token'
  | 'invalid_token'
  | 'expired_token'
  | 'forbidden_email'
  | 'jwks_unavailable';

export type CloudflareAccessResult =
  | { authenticated: true; email: string }
  | { authenticated: false; reason: CloudflareAccessFailureReason; email?: string };

export interface CloudflareAccessEnv {
  ENVIRONMENT?: string;
  LOCAL_DEV_EMAIL?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCESS_ALLOWED_EMAIL?: string;
}

export type CloudflareAccessJwk = JsonWebKey & { kid?: string };

export interface VerifyCloudflareAccessOptions {
  nowSeconds?: number;
  fetchJwks?: (certsUrl: string) => Promise<CloudflareAccessJwk[]>;
}

const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
const JWKS_FETCH_TIMEOUT_MS = 10_000;
const encoder = new TextEncoder();

interface JwksCacheEntry {
  keys: CloudflareAccessJwk[];
  expiresAtMs: number;
}

interface LoadedJwks {
  keys: CloudflareAccessJwk[];
  fromCache: boolean;
}

const jwksCache = new Map<string, JwksCacheEntry>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, '');

export const normalizeTeamDomain = (raw: string | undefined): string | null => {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const url = new URL(withProtocol);
    if (url.protocol !== 'https:' || !url.hostname) return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
};

export const parseAllowedEmails = (raw: string | undefined): string[] => {
  const trimmed = raw?.trim();
  if (!trimmed) return [];

  return trimmed
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
};

export const getAccessJwtFromRequest = (request: Request): string | undefined => {
  const headerToken = request.headers.get('cf-access-jwt-assertion')?.trim();
  if (headerToken) return headerToken;

  const cookieToken = getCookie(request.headers.get('cookie'), 'CF_Authorization')?.trim();
  return cookieToken || undefined;
};

export const fromBase64Url = (segment: string): Uint8Array => {
  const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (base64.length % 4)) % 4;
  const padded = base64.padEnd(base64.length + paddingLength, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
};

const defaultFetchJwks = async (certsUrl: string): Promise<CloudflareAccessJwk[]> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), JWKS_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(certsUrl, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Cloudflare Access JWKS request failed with status ${response.status}`);
    }

    const data: unknown = await response.json();
    if (!isRecord(data) || !Array.isArray(data.keys)) return [];

    return data.keys as CloudflareAccessJwk[];
  } finally {
    clearTimeout(timeoutId);
  }
};

const loadJwks = async (
  certsUrl: string,
  fetchJwks: (certsUrl: string) => Promise<CloudflareAccessJwk[]>,
  forceRefresh: boolean,
): Promise<LoadedJwks | null> => {
  if (!forceRefresh) {
    const cached = jwksCache.get(certsUrl);
    if (cached && cached.expiresAtMs > Date.now()) {
      return { keys: cached.keys, fromCache: true };
    }
  }

  try {
    const keys = await fetchJwks(certsUrl);
    jwksCache.set(certsUrl, {
      keys,
      expiresAtMs: Date.now() + JWKS_CACHE_TTL_MS,
    });

    return { keys, fromCache: false };
  } catch {
    return null;
  }
};

export const clearCloudflareAccessJwksCache = (): void => {
  jwksCache.clear();
};

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const resolveLocalDevAuth = (
  request: Request,
  env: CloudflareAccessEnv,
): CloudflareAccessResult | null => {
  if (env.ENVIRONMENT !== 'development') return null;

  const devEmail = env.LOCAL_DEV_EMAIL?.trim();
  if (!devEmail) return null;

  // Never allow local dev bypass on requests proxied through Cloudflare edge.
  if (request.headers.get('cf-ray')) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== 'http:' || !LOCALHOST_HOSTNAMES.has(parsedUrl.hostname)) {
    return null;
  }

  if (!devEmail.includes('@')) {
    return { authenticated: false, reason: 'forbidden_email', email: devEmail };
  }

  const allowedEmails = parseAllowedEmails(env.CF_ACCESS_ALLOWED_EMAIL);
  const allowAnyLocalDevEmail = allowedEmails.includes('*');
  if (!allowAnyLocalDevEmail && !allowedEmails.includes(devEmail.toLowerCase())) {
    return { authenticated: false, reason: 'forbidden_email', email: devEmail };
  }

  return { authenticated: true, email: devEmail };
};

export const verifyCloudflareAccessRequest = async (
  request: Request,
  env: CloudflareAccessEnv,
  options: VerifyCloudflareAccessOptions = {},
): Promise<CloudflareAccessResult> => {
  const localDevAuth = resolveLocalDevAuth(request, env);
  if (localDevAuth) {
    return localDevAuth;
  }

  const teamDomain = normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN);
  const expectedAud = env.CF_ACCESS_AUD?.trim();
  const allowedEmails = parseAllowedEmails(env.CF_ACCESS_ALLOWED_EMAIL);

  if (!teamDomain || !expectedAud || allowedEmails.length === 0) {
    return { authenticated: false, reason: 'not_configured' };
  }

  const token = getAccessJwtFromRequest(request);
  if (!token) {
    return { authenticated: false, reason: 'missing_token' };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  if (!headerB64 || !payloadB64 || !signatureB64) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  let header: unknown;
  let payload: unknown;

  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(headerB64)));
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadB64)));
  } catch {
    return { authenticated: false, reason: 'invalid_token' };
  }

  if (!isRecord(header) || !isRecord(payload)) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  const headerAlg = header.alg;
  const headerKid = header.kid;

  if (headerAlg !== 'RS256' || typeof headerKid !== 'string' || headerKid.trim().length === 0) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  const issuer = payload.iss;
  if (typeof issuer !== 'string' || stripTrailingSlashes(issuer) !== teamDomain) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  const audience = payload.aud;
  if (typeof audience === 'string') {
    if (audience !== expectedAud) {
      return { authenticated: false, reason: 'invalid_token' };
    }
  } else if (Array.isArray(audience)) {
    if (!audience.some((audienceEntry) => audienceEntry === expectedAud)) {
      return { authenticated: false, reason: 'invalid_token' };
    }
  } else {
    return { authenticated: false, reason: 'invalid_token' };
  }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expiresAt = payload.exp;

  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  if (!(nowSeconds < expiresAt)) {
    return { authenticated: false, reason: 'expired_token' };
  }

  const notBefore = payload.nbf;
  if (notBefore !== undefined) {
    if (
      typeof notBefore !== 'number' ||
      !Number.isFinite(notBefore) ||
      nowSeconds + 60 < notBefore
    ) {
      return { authenticated: false, reason: 'invalid_token' };
    }
  }

  const certsUrl = `${teamDomain}/cdn-cgi/access/certs`;
  const fetchJwks = options.fetchJwks ?? defaultFetchJwks;

  const loadedJwks = await loadJwks(certsUrl, fetchJwks, false);
  if (!loadedJwks) {
    return { authenticated: false, reason: 'jwks_unavailable' };
  }

  let matchingKey = loadedJwks.keys.find((key) => key.kid === headerKid);

  if (!matchingKey && loadedJwks.fromCache) {
    const refreshedJwks = await loadJwks(certsUrl, fetchJwks, true);
    if (!refreshedJwks) {
      return { authenticated: false, reason: 'jwks_unavailable' };
    }

    matchingKey = refreshedJwks.keys.find((key) => key.kid === headerKid);
  }

  if (!matchingKey) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  let verified = false;

  try {
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      matchingKey,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );

    const signatureBytes = fromBase64Url(signatureB64);
    const signedData = encoder.encode(`${headerB64}.${payloadB64}`);

    verified = await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      publicKey,
      signatureBytes as BufferSource,
      signedData as BufferSource,
    );
  } catch {
    return { authenticated: false, reason: 'invalid_token' };
  }

  if (!verified) {
    return { authenticated: false, reason: 'invalid_token' };
  }

  const rawEmail = payload.email;

  if (typeof rawEmail !== 'string' || rawEmail.trim().length === 0) {
    return { authenticated: false, reason: 'forbidden_email' };
  }

  const email = rawEmail.trim();
  if (!email.includes('@')) {
    return { authenticated: false, reason: 'forbidden_email', email };
  }

  const allowAnyVerifiedAccessEmail = allowedEmails.includes('*');

  if (!allowAnyVerifiedAccessEmail && !allowedEmails.includes(email.toLowerCase())) {
    return { authenticated: false, reason: 'forbidden_email', email };
  }

  return { authenticated: true, email };
};
