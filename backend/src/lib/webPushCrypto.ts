/**
 * Zero-dependency Web Push library.
 *
 * Implements:
 *   - RFC 8291 (Message Encryption for Web Push, aes128gcm)
 *   - RFC 8188 (Encrypted Content-Encoding for HTTP, aes128gcm)
 *   - RFC 8292 (VAPID / ES256 JWT authorization)
 *
 * Uses only the standard Web Crypto API, so it runs unchanged in both
 * Cloudflare Workers and Node.js (>= 20) without any Node built-in imports.
 */

const encoder = new TextEncoder();

export interface WebPushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
}

export interface WebPushNotificationPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  renotify?: boolean;
  silent?: boolean;
  icon?: string;
  badge?: string;
  data?: Record<string, unknown>;
}

export interface SendWebPushOptions {
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
  topic?: string;
  fetchImpl?: typeof fetch;
  nowSec?: number;
  timeoutMs?: number;
}

export interface SendWebPushResult {
  ok: boolean;
  status: number;
  gone: boolean;
  error?: string;
}

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;
const BASE64URL_CONTENT_PATTERN = /^[A-Za-z0-9_-]+$/;
const TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

const DEFAULT_RECORD_SIZE = 4096;
const DEFAULT_WEB_PUSH_TIMEOUT_MS = 15_000;
const MAX_UINT32 = 0xffffffff;
const GCM_TAG_BYTES = 16;
const PADDING_DELIMITER_BYTES = 1;
const VAPID_EXPIRY_SECONDS = 12 * 60 * 60;
const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
]);

const ALLOWED_PUSH_SUFFIX_HOSTS = [
  '.push.apple.com',
  '.notify.windows.com',
  '.push.services.mozilla.com',
  '.push.samsungosp.com',
  '.push.opera.com',
];

export const isAllowedPushEndpointUrl = (endpoint: string): boolean => {
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 2048) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_PUSH_EXACT_HOSTS.has(host)) return true;
  return ALLOWED_PUSH_SUFFIX_HOSTS.some(
    (suffix) => host.endsWith(suffix) && host.length > suffix.length,
  );
};

const MAX_PLAINTEXT_BYTES = 3800;

/** UTF-8 encode helper. */
const utf8 = (value: string): Uint8Array => encoder.encode(value);

/**
 * Copy into a fresh `Uint8Array` so that the resulting view is backed by a
 * plain `ArrayBuffer`. This keeps TypeScript's `BufferSource` checks happy on
 * newer compilers (where `Uint8Array` is generic over its backing buffer).
 */
const bufferSource = (bytes: Uint8Array) => new Uint8Array(bytes);

/** Copy into a fresh, standalone `ArrayBuffer`. */
const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes);
  return copy.buffer as ArrayBuffer;
};

/** Cryptographically secure random bytes. */
const randomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
};

export const base64UrlEncode = (bytes: Uint8Array): string => {
  const CHUNK_SIZE = 0x2000;
  let binary = '';

  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const end = Math.min(offset + CHUNK_SIZE, bytes.length);
    const chunk = bytes.subarray(offset, end);
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const base64UrlDecode = (input: string): Uint8Array => {
  if (typeof input !== 'string') {
    throw new Error('Invalid base64url input: expected a string');
  }

  const unpadded = input.replace(/=+$/, '');

  if (unpadded.length === 0) {
    if (input.length > 0 && !/^=+$/.test(input)) {
      throw new Error('Invalid base64url input');
    }
    return new Uint8Array(0);
  }

  if (!BASE64URL_CONTENT_PATTERN.test(unpadded)) {
    throw new Error('Invalid base64url input: contains non-base64url characters');
  }

  if (unpadded.length % 4 === 1) {
    throw new Error('Invalid base64url input: invalid length');
  }

  const paddingLength = (4 - (unpadded.length % 4)) % 4;
  const padded =
    unpadded.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(paddingLength);

  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error('Invalid base64url input: unable to decode');
  }

  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
};

export const isValidVapidConfig = (
  config: Partial<VapidConfig>,
): config is VapidConfig => {
  if (typeof config !== 'object' || config === null) return false;

  const { subject, publicKey, privateKey } = config;

  if (
    typeof subject !== 'string' ||
    typeof publicKey !== 'string' ||
    typeof privateKey !== 'string'
  ) {
    return false;
  }

  const hasValidSubject =
    (subject.startsWith('mailto:') && subject.length > 'mailto:'.length) ||
    (subject.startsWith('https://') && subject.length > 'https://'.length);

  if (!hasValidSubject) return false;

  try {
    const publicKeyBytes = base64UrlDecode(publicKey);
    if (publicKeyBytes.length !== 65 || publicKeyBytes[0] !== 0x04) return false;

    const privateKeyBytes = base64UrlDecode(privateKey);
    if (privateKeyBytes.length !== 32) return false;
  } catch {
    return false;
  }

  return true;
};

export const concatBytes = (...parts: Uint8Array[]): Uint8Array => {
  let totalLength = 0;
  for (const part of parts) {
    totalLength += part.length;
  }

  const result = new Uint8Array(totalLength);
  let offset = 0;

  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
};

export const hmacSha256 = async (
  keyBytes: Uint8Array,
  data: Uint8Array,
): Promise<Uint8Array> => {
  const key = await crypto.subtle.importKey(
    'raw',
    bufferSource(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    bufferSource(data),
  );

  return new Uint8Array(signature);
};

/** Strip DER integer padding and left-pad to 32 bytes. */
const normalizeDerInteger = (value: Uint8Array): Uint8Array => {
  let start = 0;
  while (start < value.length - 1 && (value[start] ?? 0) === 0) {
    start += 1;
  }

  const trimmed = value.subarray(start);
  if (trimmed.length > 32) {
    throw new Error('Invalid DER-encoded ECDSA integer: too large');
  }

  const normalized = new Uint8Array(32);
  normalized.set(trimmed, 32 - trimmed.length);
  return normalized;
};

/**
 * Web Crypto returns IEEE P1363 (`r || s`, 64 bytes for P-256) signatures.
 * Some implementations/tests may hand back DER-encoded signatures; normalize
 * those to the raw 64-byte form.
 */
const normalizeEcdsaSignature = (signature: Uint8Array): Uint8Array => {
  if (signature.length === 64) return signature;

  if (signature.length < 8 || signature[0] !== 0x30) {
    throw new Error(`Unexpected ECDSA signature length: ${signature.length}`);
  }

  let offset = 1;
  const sequenceLength = signature[offset] ?? 0;
  offset += 1;

  if ((sequenceLength & 0x80) !== 0) {
    offset += sequenceLength & 0x7f;
  }

  if (signature[offset] !== 0x02) {
    throw new Error('Invalid DER-encoded ECDSA signature: missing r');
  }
  offset += 1;

  const rLength = signature[offset] ?? 0;
  offset += 1;
  const r = signature.subarray(offset, offset + rLength);
  offset += rLength;

  if (signature[offset] !== 0x02) {
    throw new Error('Invalid DER-encoded ECDSA signature: missing s');
  }
  offset += 1;

  const sLength = signature[offset] ?? 0;
  offset += 1;
  const s = signature.subarray(offset, offset + sLength);

  const raw = new Uint8Array(64);
  raw.set(normalizeDerInteger(r), 0);
  raw.set(normalizeDerInteger(s), 32);
  return raw;
};

const generateEphemeralKeyPair = async (): Promise<{
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
}> => {
  const keyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const publicKeyRaw = new Uint8Array(
    await crypto.subtle.exportKey('raw', keyPair.publicKey),
  );

  if (publicKeyRaw.length !== 65 || publicKeyRaw[0] !== 0x04) {
    throw new Error(
      'Invalid ephemeral P-256 public key: expected 65-byte uncompressed point',
    );
  }

  return { privateKey: keyPair.privateKey, publicKeyRaw };
};

export const createVapidAuthorizationHeader = async (
  endpoint: string,
  config: VapidConfig,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<string> => {
  const aud = new URL(endpoint).origin;

  const headerSegment = base64UrlEncode(
    utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })),
  );
  const payloadSegment = base64UrlEncode(
    utf8(
      JSON.stringify({
        aud,
        exp: nowSec + VAPID_EXPIRY_SECONDS,
        sub: config.subject,
      }),
    ),
  );

  const signingInput = `${headerSegment}.${payloadSegment}`;

  const publicKeyBytes = base64UrlDecode(config.publicKey);
  const privateKeyBytes = base64UrlDecode(config.privateKey);

  if (publicKeyBytes.length !== 65 || publicKeyBytes[0] !== 0x04) {
    throw new Error(
      'Invalid VAPID public key: expected a 65-byte uncompressed P-256 point',
    );
  }

  if (privateKeyBytes.length !== 32) {
    throw new Error('Invalid VAPID private key: expected 32 bytes');
  }

  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: base64UrlEncode(publicKeyBytes.slice(1, 33)),
    y: base64UrlEncode(publicKeyBytes.slice(33, 65)),
    d: base64UrlEncode(privateKeyBytes),
    ext: true,
  };

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );

  const signatureBytes = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signingKey,
      bufferSource(utf8(signingInput)),
    ),
  );

  const rawSignature = normalizeEcdsaSignature(signatureBytes);

  return `vapid t=${signingInput}.${base64UrlEncode(rawSignature)}, k=${config.publicKey}`;
};

export const encryptWebPushPayload = async (
  plaintext: Uint8Array | string,
  p256dhBase64Url: string,
  authBase64Url: string,
  testOverrides: {
    salt?: Uint8Array;
    localPrivateKey?: CryptoKey;
    localPublicKeyRaw?: Uint8Array;
    recordSize?: number;
  } = {},
): Promise<Uint8Array> => {
  // --- 1. Decode the subscription material ---------------------------------
  const uaPublic = base64UrlDecode(p256dhBase64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error(
      'Invalid p256dh key: expected a 65-byte uncompressed P-256 public key',
    );
  }

  const authSecret = base64UrlDecode(authBase64Url);
  if (authSecret.length !== 16) {
    throw new Error('Invalid auth secret: expected 16 bytes');
  }

  // --- 2. Ephemeral (application server) ECDH key pair ---------------------
  const hasLocalPrivateKey = testOverrides.localPrivateKey !== undefined;
  const hasLocalPublicKey = testOverrides.localPublicKeyRaw !== undefined;

  if (hasLocalPrivateKey !== hasLocalPublicKey) {
    throw new Error(
      'testOverrides.localPrivateKey and testOverrides.localPublicKeyRaw must be provided together',
    );
  }

  let asPrivateKey: CryptoKey;
  let asPublicRaw: Uint8Array;

  if (testOverrides.localPrivateKey && testOverrides.localPublicKeyRaw) {
    asPrivateKey = testOverrides.localPrivateKey;
    asPublicRaw = new Uint8Array(testOverrides.localPublicKeyRaw);
  } else {
    const generated = await generateEphemeralKeyPair();
    asPrivateKey = generated.privateKey;
    asPublicRaw = generated.publicKeyRaw;
  }

  if (asPublicRaw.length !== 65 || asPublicRaw[0] !== 0x04) {
    throw new Error(
      'Invalid local public key: expected a 65-byte uncompressed P-256 point',
    );
  }

  // --- 3. ECDH shared secret ----------------------------------------------
  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    bufferSource(uaPublic),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      asPrivateKey,
      256,
    ),
  );

  if (ecdhSecret.length !== 32) {
    throw new Error(`Unexpected ECDH secret length: ${ecdhSecret.length}`);
  }

  // --- 4. Salt ------------------------------------------------------------
  const salt = testOverrides.salt
    ? new Uint8Array(testOverrides.salt)
    : randomBytes(16);

  if (salt.length !== 16) {
    throw new Error('Invalid salt: expected 16 bytes');
  }

  // --- 5. RFC 8291 key schedule -------------------------------------------
  const prkKey = await hmacSha256(authSecret, ecdhSecret);

  const keyInfo = concatBytes(
    utf8('WebPush: info\u0000'),
    uaPublic,
    asPublicRaw,
  );

  const ikm = await hmacSha256(
    prkKey,
    concatBytes(keyInfo, new Uint8Array([1])),
  );

  const prk = await hmacSha256(salt, ikm);

  const cekMaterial = await hmacSha256(
    prk,
    concatBytes(utf8('Content-Encoding: aes128gcm\u0000'), new Uint8Array([1])),
  );
  const nonceMaterial = await hmacSha256(
    prk,
    concatBytes(utf8('Content-Encoding: nonce\u0000'), new Uint8Array([1])),
  );

  const cek = cekMaterial.slice(0, 16);
  const nonce = nonceMaterial.slice(0, 12);

  // --- 6. Pad the plaintext (RFC 8188 final record delimiter) --------------
  const plaintextBytes =
    typeof plaintext === 'string'
      ? utf8(plaintext)
      : new Uint8Array(plaintext);

  if (plaintextBytes.byteLength > MAX_PLAINTEXT_BYTES) {
    throw new Error(`Web push payload too large: ${plaintextBytes.byteLength} bytes`);
  }

  const padded = concatBytes(plaintextBytes, new Uint8Array([0x02]));

  // --- 7. Record size ------------------------------------------------------
  const minimumRecordSize = padded.byteLength + GCM_TAG_BYTES;

  const requestedRecordSize = testOverrides.recordSize ?? DEFAULT_RECORD_SIZE;
  if (!Number.isFinite(requestedRecordSize) || requestedRecordSize < 1) {
    throw new Error('Invalid record size: must be a positive number');
  }

  let recordSize = Math.floor(requestedRecordSize);
  if (recordSize < minimumRecordSize) {
    recordSize = minimumRecordSize;
  }
  if (recordSize > MAX_UINT32) {
    throw new Error('Invalid record size: exceeds maximum uint32 value');
  }

  // --- 8. Encrypt ----------------------------------------------------------
  const cekKey = await crypto.subtle.importKey(
    'raw',
    bufferSource(cek),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: bufferSource(nonce), tagLength: 128 },
      cekKey,
      bufferSource(padded),
    ),
  );

  // --- 9. Build the RFC 8188 header ---------------------------------------
  const header = new Uint8Array(16 + 4 + 1 + asPublicRaw.length);
  header.set(salt, 0);

  const headerView = new DataView(header.buffer, header.byteOffset, header.byteLength);
  headerView.setUint32(16, recordSize, false);

  header[20] = asPublicRaw.length;
  header.set(asPublicRaw, 21);

  return concatBytes(header, ciphertext);
};

const sanitizeTopic = (topic: string): string | undefined => {
  if (TOPIC_PATTERN.test(topic)) return topic;

  const cleaned = topic.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  return TOPIC_PATTERN.test(cleaned) ? cleaned : undefined;
};

export const sendWebPushNotification = async (
  subscription: WebPushSubscriptionRecord,
  payload: WebPushNotificationPayload,
  config: VapidConfig,
  options: SendWebPushOptions = {},
): Promise<SendWebPushResult> => {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_WEB_PUSH_TIMEOUT_MS;

  if (!isAllowedPushEndpointUrl(subscription.endpoint)) {
    return {
      ok: false,
      status: 0,
      gone: false,
      error: 'Subscription endpoint host is not an allowed Web Push service',
    };
  }

  try {
    const plaintext = utf8(JSON.stringify(payload));
    const body = await encryptWebPushPayload(
      plaintext,
      subscription.p256dh,
      subscription.auth,
    );

    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    const authorization = await createVapidAuthorizationHeader(
      subscription.endpoint,
      config,
      nowSec,
    );

    const headers: Record<string, string> = {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(options.ttl ?? 3600),
      Urgency: options.urgency ?? 'normal',
    };

    if (options.topic !== undefined) {
      const topic = sanitizeTopic(options.topic);
      if (topic) {
        headers.Topic = topic;
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetchImpl(subscription.endpoint, {
      method: 'POST',
      headers,
      body: toArrayBuffer(body),
      redirect: 'manual',
      signal: controller.signal,
    }).finally(() => {
      clearTimeout(timeoutId);
    });

    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        status: response.status,
        gone: false,
        error: `Web push redirect blocked with status ${response.status}`,
      };
    }

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, status: response.status, gone: false };
    }

    return {
      ok: false,
      status: response.status,
      gone: response.status === 404 || response.status === 410,
      error: `Web push failed with status ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      gone: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};
