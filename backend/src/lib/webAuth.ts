export const SESSION_COOKIE_NAME = '__Host-ironbase_session';
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

const COOKIE_ATTRIBUTES = 'HttpOnly; Secure; SameSite=Lax; Path=/';
const encoder = new TextEncoder();

export const sha256Bytes = async (value: string): Promise<Uint8Array> => {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return new Uint8Array(digest);
};

export const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const hmacSha256Base64Url = async (
  secret: string,
  payload: string,
): Promise<string> => {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));

  return toBase64Url(new Uint8Array(signature));
};

export const secretsMatch = async (
  received: string,
  expected: string,
): Promise<boolean> => {
  if (!received || !expected) return false;

  const [receivedHash, expectedHash] = await Promise.all([
    sha256Bytes(received),
    sha256Bytes(expected),
  ]);

  let difference = received.length ^ expected.length;
  for (let index = 0; index < receivedHash.length; index += 1) {
    difference |= (receivedHash[index] ?? 0) ^ (expectedHash[index] ?? 0);
  }

  return difference === 0;
};

export const passwordsMatch = secretsMatch;

export const createSessionToken = async (
  sessionSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> => {
  const expiresAt = nowSeconds + SESSION_MAX_AGE_SECONDS;
  const payload = `v1.${expiresAt}`;
  const signature = await hmacSha256Base64Url(sessionSecret, payload);

  return `${payload}.${signature}`;
};

export const isValidSessionToken = async (
  token: string | undefined,
  sessionSecret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> => {
  if (!token) return false;

  const parts = token.split('.');
  if (parts.length !== 3) return false;

  const version = parts[0];
  const expiresAtRaw = parts[1];
  const signature = parts[2];

  if (version !== 'v1' || !expiresAtRaw || !signature || !/^\d+$/.test(expiresAtRaw)) {
    return false;
  }

  const expiresAt = Number(expiresAtRaw);
  if (!Number.isSafeInteger(expiresAt)) return false;

  const payload = `${version}.${expiresAtRaw}`;
  const expectedSignature = await hmacSha256Base64Url(sessionSecret, payload);

  return (await secretsMatch(signature, expectedSignature)) && expiresAt > nowSeconds;
};

export const getCookie = (cookieHeader: string | null, name: string): string | undefined => {
  if (!cookieHeader) return undefined;

  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }

  return undefined;
};

export const requestIsAuthenticated = async (
  request: Request,
  sessionSecret: string,
): Promise<boolean> => {
  try {
    return await isValidSessionToken(
      getCookie(request.headers.get('cookie'), SESSION_COOKIE_NAME),
      sessionSecret,
    );
  } catch {
    return false;
  }
};

export const sessionCookie = async (sessionSecret: string): Promise<string> =>
  `${SESSION_COOKIE_NAME}=${await createSessionToken(sessionSecret)}; Max-Age=${SESSION_MAX_AGE_SECONDS}; ${COOKIE_ATTRIBUTES}`;

export const clearedSessionCookie = (): string =>
  `${SESSION_COOKIE_NAME}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${COOKIE_ATTRIBUTES}`;

export const jsonResponse = (
  body: unknown,
  status = 200,
  headers: HeadersInit = {},
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    },
  });

export const methodNotAllowed = (method: string): Response =>
  jsonResponse({ error: 'Method not allowed' }, 405, { Allow: method });
