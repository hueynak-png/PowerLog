/** @jest-environment node */

import {
  beforeAll,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import {
  base64UrlDecode,
  base64UrlEncode,
  createVapidAuthorizationHeader,
  encryptWebPushPayload,
  isValidVapidConfig,
  sendWebPushNotification,
} from '../../backend/src/lib/webPushCrypto';
import type {
  VapidConfig,
  WebPushNotificationPayload,
  WebPushSubscriptionRecord,
} from '../../backend/src/lib/webPushCrypto';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const utf8Encode = (value: string): Uint8Array => textEncoder.encode(value);
const utf8Decode = (bytes: Uint8Array): string => textDecoder.decode(bytes);

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes);
  return copy.buffer as ArrayBuffer;
};

const concat = (...parts: Uint8Array[]): Uint8Array => {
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

const randomBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
};

const hmacSha256 = async (
  keyBytes: Uint8Array,
  data: Uint8Array,
): Promise<Uint8Array> => {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );

  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    toArrayBuffer(data),
  );

  return new Uint8Array(signature);
};

interface EcdhKeyPairMaterial {
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
}

const generateEcdhKeyPair = async (): Promise<EcdhKeyPairMaterial> => {
  const keyPair = (await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const publicKeyRaw = new Uint8Array(
    await crypto.subtle.exportKey('raw', keyPair.publicKey),
  );

  return {
    privateKey: keyPair.privateKey,
    publicKeyRaw,
  };
};

interface VapidKeyPairMaterial {
  publicKey: string;
  privateKey: string;
  publicRaw: Uint8Array;
  privateBytes: Uint8Array;
  publicKeyObject: CryptoKey;
}

const generateVapidKeyPair = async (): Promise<VapidKeyPairMaterial> => {
  const keyPair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const publicRaw = new Uint8Array(
    await crypto.subtle.exportKey('raw', keyPair.publicKey),
  );
  const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);

  if (typeof privateJwk.d !== 'string') {
    throw new Error('Generated EC private key is missing JWK d');
  }

  const privateBytes = base64UrlDecode(privateJwk.d);

  return {
    publicKey: base64UrlEncode(publicRaw),
    privateKey: base64UrlEncode(privateBytes),
    publicRaw,
    privateBytes,
    publicKeyObject: keyPair.publicKey,
  };
};

const deriveEcdhSecret = async (
  privateKey: CryptoKey,
  publicKeyRaw: Uint8Array,
): Promise<Uint8Array> => {
  const publicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(publicKeyRaw),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const secret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    privateKey,
    256,
  );

  return new Uint8Array(secret);
};

interface Rfc8291Keys {
  prkKey: Uint8Array;
  ikm: Uint8Array;
  prk: Uint8Array;
  cek: Uint8Array;
  nonce: Uint8Array;
}

interface Rfc8291KeyScheduleInputs {
  uaPublic: Uint8Array;
  asPublic: Uint8Array;
  authSecret: Uint8Array;
  salt: Uint8Array;
  ecdhSecret: Uint8Array;
}

const deriveRfc8291Keys = async (
  inputs: Rfc8291KeyScheduleInputs,
): Promise<Rfc8291Keys> => {
  const prkKey = await hmacSha256(inputs.authSecret, inputs.ecdhSecret);

  const keyInfo = concat(
    utf8Encode('WebPush: info\u0000'),
    inputs.uaPublic,
    inputs.asPublic,
  );

  const ikm = await hmacSha256(
    prkKey,
    concat(keyInfo, new Uint8Array([1])),
  );

  const prk = await hmacSha256(inputs.salt, ikm);

  const cekMaterial = await hmacSha256(
    prk,
    concat(utf8Encode('Content-Encoding: aes128gcm\u0000'), new Uint8Array([1])),
  );

  const nonceMaterial = await hmacSha256(
    prk,
    concat(utf8Encode('Content-Encoding: nonce\u0000'), new Uint8Array([1])),
  );

  return {
    prkKey,
    ikm,
    prk,
    cek: cekMaterial.slice(0, 16),
    nonce: nonceMaterial.slice(0, 12),
  };
};

interface ParsedEncryptedMessage {
  salt: Uint8Array;
  recordSize: number;
  idlen: number;
  asPublic: Uint8Array;
  ciphertext: Uint8Array;
}

const parseEncryptedMessage = (
  encrypted: Uint8Array,
): ParsedEncryptedMessage => {
  const salt = encrypted.slice(0, 16);
  const view = new DataView(
    encrypted.buffer,
    encrypted.byteOffset,
    encrypted.byteLength,
  );
  const recordSize = view.getUint32(16, false);
  const idlen = encrypted[20] ?? 0;
  const asPublic = encrypted.slice(21, 21 + idlen);
  const ciphertext = encrypted.slice(21 + idlen);

  return {
    salt,
    recordSize,
    idlen,
    asPublic,
    ciphertext,
  };
};

const decryptAesGcm = async (
  ciphertext: Uint8Array,
  cek: Uint8Array,
  nonce: Uint8Array,
): Promise<Uint8Array> => {
  const key = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(cek),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );

  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(nonce), tagLength: 128 },
    key,
    toArrayBuffer(ciphertext),
  );

  return new Uint8Array(decrypted);
};

interface MockResponse {
  status: number;
  ok: boolean;
  text: () => Promise<string>;
}

interface MockFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: ArrayBuffer;
}

const createMockResponse = (status: number, body = ''): MockResponse => ({
  status,
  ok: status >= 200 && status < 300,
  text: async () => body,
});

const createFetchMock = (status: number, body = '') => {
  return jest.fn(
    async (
      _input: string | URL,
      _init?: MockFetchInit,
    ): Promise<MockResponse> => createMockResponse(status, body),
  );
};

describe('base64UrlEncode / base64UrlDecode', () => {
  it('round-trips arbitrary bytes and produces url-safe output without padding', () => {
    const allBytes = new Uint8Array(256);
    for (let index = 0; index < allBytes.length; index += 1) {
      allBytes[index] = index;
    }

    const encoded = base64UrlEncode(allBytes);

    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(encoded).not.toContain('+');
    expect(encoded).not.toContain('/');
    expect(encoded).not.toContain('=');
    expect(Array.from(base64UrlDecode(encoded))).toEqual(Array.from(allBytes));
  });

  it('round-trips empty, every short length, and large byte arrays', () => {
    expect(base64UrlEncode(new Uint8Array(0))).toBe('');
    expect(Array.from(base64UrlDecode(''))).toEqual([]);

    for (let length = 0; length <= 33; length += 1) {
      const bytes = randomBytes(length);
      const decoded = base64UrlDecode(base64UrlEncode(bytes));
      expect(decoded).toHaveLength(length);
      expect(Array.from(decoded)).toEqual(Array.from(bytes));
    }

    const large = randomBytes(10000);
    expect(Array.from(base64UrlDecode(base64UrlEncode(large)))).toEqual(
      Array.from(large),
    );
  });

  it('rejects invalid characters, invalid lengths, and non-string input', () => {
    expect(() => base64UrlDecode('abc+def')).toThrow(
      /contains non-base64url characters/,
    );
    expect(() => base64UrlDecode('abc/def')).toThrow(
      /contains non-base64url characters/,
    );
    expect(() => base64UrlDecode('abc def')).toThrow(
      /contains non-base64url characters/,
    );
    expect(() => base64UrlDecode('abc!def')).toThrow(
      /contains non-base64url characters/,
    );
    expect(() => base64UrlDecode('ab=c')).toThrow(
      /contains non-base64url characters/,
    );

    expect(() => base64UrlDecode('A')).toThrow(/invalid length/);
    expect(() => base64UrlDecode('AAAAA')).toThrow(/invalid length/);
    expect(() => base64UrlDecode('AAAAAAAAA')).toThrow(/invalid length/);

    expect(() => base64UrlDecode(123 as unknown as string)).toThrow(
      /expected a string/,
    );
  });
});

describe('isValidVapidConfig', () => {
  it('accepts a real generated P-256 VAPID key pair with mailto and https subjects', async () => {
    const keys = await generateVapidKeyPair();

    expect(
      isValidVapidConfig({
        subject: 'mailto:test@example.com',
        publicKey: keys.publicKey,
        privateKey: keys.privateKey,
      }),
    ).toBe(true);

    expect(
      isValidVapidConfig({
        subject: 'https://example.com/contact',
        publicKey: keys.publicKey,
        privateKey: keys.privateKey,
      }),
    ).toBe(true);
  });

  it('rejects wrong public/private key lengths', async () => {
    const keys = await generateVapidKeyPair();

    const shortPublic = base64UrlEncode(keys.publicRaw.slice(0, 64));
    const longPublic = base64UrlEncode(
      concat(keys.publicRaw, new Uint8Array([0])),
    );
    const shortPrivate = base64UrlEncode(keys.privateBytes.slice(0, 31));
    const longPrivate = base64UrlEncode(
      concat(keys.privateBytes, new Uint8Array([0])),
    );

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: shortPublic,
        privateKey: keys.privateKey,
      }),
    ).toBe(false);

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: longPublic,
        privateKey: keys.privateKey,
      }),
    ).toBe(false);

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: keys.publicKey,
        privateKey: shortPrivate,
      }),
    ).toBe(false);

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: keys.publicKey,
        privateKey: longPrivate,
      }),
    ).toBe(false);
  });

  it('rejects non-0x04 public keys', async () => {
    const keys = await generateVapidKeyPair();
    const nonUncompressedPublic = new Uint8Array(keys.publicRaw);
    nonUncompressedPublic[0] = 0x05;

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: base64UrlEncode(nonUncompressedPublic),
        privateKey: keys.privateKey,
      }),
    ).toBe(false);
  });

  it('rejects invalid subjects and malformed base64url', async () => {
    const keys = await generateVapidKeyPair();

    for (const subject of [
      'ftp://example.com',
      'mailto:',
      'https://',
      '',
      'example.com',
    ]) {
      expect(
        isValidVapidConfig({
          subject,
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
        }),
      ).toBe(false);
    }

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: '!!!',
        privateKey: keys.privateKey,
      }),
    ).toBe(false);

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: keys.publicKey,
        privateKey: '!!!',
      }),
    ).toBe(false);

    expect(
      isValidVapidConfig({
        subject: 'mailto:a@b.c',
        publicKey: keys.publicKey,
      }),
    ).toBe(false);

    expect(
      isValidVapidConfig(null as unknown as Partial<VapidConfig>),
    ).toBe(false);
  });
});

describe('createVapidAuthorizationHeader', () => {
  it('creates a verifiable ES256 JWT with correct claims and public key', async () => {
    const keys = await generateVapidKeyPair();
    const config: VapidConfig = {
      subject: 'mailto:test@example.com',
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
    };

    const endpoint = 'https://web.push.apple.com/QF9test-endpoint';
    const nowSec = 1700000000;

    const authorization = await createVapidAuthorizationHeader(
      endpoint,
      config,
      nowSec,
    );

    expect(authorization.startsWith('vapid t=')).toBe(true);

    const commaIndex = authorization.indexOf(', k=');
    expect(commaIndex).toBeGreaterThan(0);

    const token = authorization.slice('vapid t='.length, commaIndex);
    const keySegment = authorization.slice(commaIndex + ', k='.length);
    expect(keySegment).toBe(config.publicKey);

    const segments = token.split('.');
    expect(segments).toHaveLength(3);

    const [headerSegment = '', payloadSegment = '', signatureSegment = ''] =
      segments;

    const decodedHeader = JSON.parse(
      utf8Decode(base64UrlDecode(headerSegment)),
    ) as { typ?: string; alg?: string };

    expect(decodedHeader).toEqual({ typ: 'JWT', alg: 'ES256' });

    const decodedPayload = JSON.parse(
      utf8Decode(base64UrlDecode(payloadSegment)),
    ) as { aud?: string; exp?: number; sub?: string };

    expect(decodedPayload).toEqual({
      aud: 'https://web.push.apple.com',
      exp: nowSec + 43200,
      sub: config.subject,
    });

    const signature = base64UrlDecode(signatureSegment);
    expect(signature).toHaveLength(64);

    const signingInput = `${headerSegment}.${payloadSegment}`;
    const verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      keys.publicKeyObject,
      toArrayBuffer(signature),
      toArrayBuffer(utf8Encode(signingInput)),
    );

    expect(verified).toBe(true);
  });

  it('rejects invalid VAPID key material', async () => {
    const keys = await generateVapidKeyPair();

    const badPublic = new Uint8Array(keys.publicRaw);
    badPublic[0] = 0x03;

    await expect(
      createVapidAuthorizationHeader('https://example.com/push', {
        subject: 'mailto:a@b.c',
        publicKey: base64UrlEncode(badPublic),
        privateKey: keys.privateKey,
      }),
    ).rejects.toThrow(/Invalid VAPID public key/);

    await expect(
      createVapidAuthorizationHeader('https://example.com/push', {
        subject: 'mailto:a@b.c',
        publicKey: keys.publicKey,
        privateKey: base64UrlEncode(keys.privateBytes.slice(0, 31)),
      }),
    ).rejects.toThrow(/Invalid VAPID private key/);
  });
});

describe('encryptWebPushPayload', () => {
  it('round-trips a UTF-8 JSON payload with Chinese characters', async () => {
    const uaKeys = await generateEcdhKeyPair();
    const authSecret = randomBytes(16);

    const p256dh = base64UrlEncode(uaKeys.publicKeyRaw);
    const auth = base64UrlEncode(authSecret);

    const payload = {
      title: '休息结束 · 第 3/4 组',
      body: '杠铃卧推 · 80kg × 8次 @ RPE 8',
    };
    const plaintext = JSON.stringify(payload);

    const encrypted = await encryptWebPushPayload(plaintext, p256dh, auth);
    const parsed = parseEncryptedMessage(encrypted);

    expect(parsed.idlen).toBe(65);
    expect(parsed.asPublic).toHaveLength(65);
    expect(parsed.asPublic[0]).toBe(0x04);
    expect(parsed.recordSize).toBe(4096);

    const ecdhSecret = await deriveEcdhSecret(
      uaKeys.privateKey,
      parsed.asPublic,
    );

    const keys = await deriveRfc8291Keys({
      uaPublic: uaKeys.publicKeyRaw,
      asPublic: parsed.asPublic,
      authSecret,
      salt: parsed.salt,
      ecdhSecret,
    });

    const decrypted = await decryptAesGcm(
      parsed.ciphertext,
      keys.cek,
      keys.nonce,
    );

    expect(decrypted.length).toBeGreaterThan(0);
    expect(decrypted[decrypted.length - 1]).toBe(0x02);

    const decodedJson = utf8Decode(decrypted.slice(0, -1));
    expect(JSON.parse(decodedJson)).toEqual(payload);
  });

  it('matches the RFC 8291 Section 5 test vector (header, key schedule, decryption)', async () => {
    const plaintext = 'When I grow up, I want to be a watermelon';
    const uaPublicB64 =
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
    const authSecretB64 = 'BTBZMqHH6r4Tts7J_aSIgg';
    const saltB64 = 'DGv6ra1nlYgDCS1FRnbzlw';
    const asPrivateB64 = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
    const asPublicB64 =
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
    const uaPrivateB64 = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94';

    const uaPublic = base64UrlDecode(uaPublicB64);
    const asPublic = base64UrlDecode(asPublicB64);
    const salt = base64UrlDecode(saltB64);
    const authSecret = base64UrlDecode(authSecretB64);

    expect(salt).toHaveLength(16);
    expect(authSecret).toHaveLength(16);
    expect(uaPublic).toHaveLength(65);
    expect(asPublic).toHaveLength(65);

    const asPrivateJwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: base64UrlEncode(asPublic.slice(1, 33)),
      y: base64UrlEncode(asPublic.slice(33, 65)),
      d: asPrivateB64,
      ext: true,
    };

    const localPrivateKey = await crypto.subtle.importKey(
      'jwk',
      asPrivateJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    );

    const encrypted = await encryptWebPushPayload(
      plaintext,
      uaPublicB64,
      authSecretB64,
      {
        salt,
        localPrivateKey,
        localPublicKeyRaw: asPublic,
        recordSize: 4096,
      },
    );

    const expectedHeaderPrefix =
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
    const headerLength = 16 + 4 + 1 + 65;

    expect(base64UrlEncode(encrypted.slice(0, headerLength))).toBe(
      expectedHeaderPrefix,
    );
    // The 86-byte header is not a multiple of 3 bytes (86 % 3 === 2), so the
    // first 84 bytes (112 base64url chars) align identically in the full payload.
    expect(
      base64UrlEncode(encrypted).startsWith(expectedHeaderPrefix.slice(0, 112)),
    ).toBe(true);

    const parsed = parseEncryptedMessage(encrypted);
    expect(parsed.idlen).toBe(65);
    expect(parsed.recordSize).toBe(4096);
    expect(Array.from(parsed.salt)).toEqual(Array.from(salt));
    expect(Array.from(parsed.asPublic)).toEqual(Array.from(asPublic));

    const uaPrivateJwk: JsonWebKey = {
      kty: 'EC',
      crv: 'P-256',
      x: base64UrlEncode(uaPublic.slice(1, 33)),
      y: base64UrlEncode(uaPublic.slice(33, 65)),
      d: uaPrivateB64,
      ext: true,
    };

    const uaPrivateKey = await crypto.subtle.importKey(
      'jwk',
      uaPrivateJwk,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    );

    const ecdhSecret = await deriveEcdhSecret(uaPrivateKey, asPublic);
    expect(base64UrlEncode(ecdhSecret)).toBe(
      'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
    );

    const keys = await deriveRfc8291Keys({
      uaPublic,
      asPublic,
      authSecret,
      salt,
      ecdhSecret,
    });

    expect(keys.prkKey.length).toBe(32);
    expect(keys.ikm.length).toBe(32);
    expect(keys.prk.length).toBe(32);
    expect(base64UrlEncode(keys.cek)).toBe('oIhVW04MRdy2XN9CiKLxTg');
    expect(base64UrlEncode(keys.nonce)).toBe('4h_95klXJ5E_qnoN');

    const decrypted = await decryptAesGcm(
      parsed.ciphertext,
      keys.cek,
      keys.nonce,
    );

    expect(decrypted.length).toBe(plaintext.length + 1);
    expect(decrypted[decrypted.length - 1]).toBe(0x02);
    expect(utf8Decode(decrypted.slice(0, -1))).toBe(plaintext);
  });
});

describe('sendWebPushNotification', () => {
  let vapidConfig!: VapidConfig;
  let subscription!: WebPushSubscriptionRecord;

  const notification: WebPushNotificationPayload = {
    title: '休息结束',
    body: '开始下一组',
    url: 'https://example.com/workout',
    tag: 'rest-timer',
  };

  beforeAll(async () => {
    const vapidKeys = await generateVapidKeyPair();
    vapidConfig = {
      subject: 'mailto:test@example.com',
      publicKey: vapidKeys.publicKey,
      privateKey: vapidKeys.privateKey,
    };

    const uaKeys = await generateEcdhKeyPair();
    subscription = {
      endpoint: 'https://web.push.apple.com/QF9testendpoint',
      p256dh: base64UrlEncode(uaKeys.publicKeyRaw),
      auth: base64UrlEncode(randomBytes(16)),
    };
  });

  it('sends the expected Web Push headers and returns ok for 201', async () => {
    const fetchMock = createFetchMock(201);

    const result = await sendWebPushNotification(
      subscription,
      notification,
      vapidConfig,
      {
        ttl: 1800,
        urgency: 'high',
        topic: 'rest-timer',
        nowSec: 1700000000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toEqual({ ok: true, status: 201, gone: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const call = fetchMock.mock.calls[0];
    expect(call).toBeDefined();

    const url = call?.[0];
    const init = call?.[1];

    expect(url).toBe(subscription.endpoint);
    expect(init?.method).toBe('POST');

    const headers = init?.headers ?? {};
    expect(headers.Authorization).toMatch(
      /^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/,
    );
    expect(headers.Authorization?.endsWith(`, k=${vapidConfig.publicKey}`)).toBe(
      true,
    );
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers['Content-Type']).toBe('application/octet-stream');
    expect(headers.TTL).toBe('1800');
    expect(headers.Urgency).toBe('high');
    expect(headers.Topic).toBe('rest-timer');

    expect(init?.body).toBeInstanceOf(ArrayBuffer);
    expect((init?.body as ArrayBuffer).byteLength).toBeGreaterThan(86);
  });

  it('marks 410 as gone', async () => {
    const fetchMock = createFetchMock(410, 'Gone');

    const result = await sendWebPushNotification(
      subscription,
      notification,
      vapidConfig,
      {
        nowSec: 1700000000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toMatchObject({ ok: false, status: 410, gone: true });
    expect(result.error).toBe('Web push failed with status 410');
  });

  it('marks 404 as gone', async () => {
    const fetchMock = createFetchMock(404, 'Not Found');

    const result = await sendWebPushNotification(
      subscription,
      notification,
      vapidConfig,
      {
        nowSec: 1700000000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toMatchObject({ ok: false, status: 404, gone: true });
    expect(result.error).toBe('Web push failed with status 404');
  });

  it('returns a non-gone failure for 500 without reflecting upstream body', async () => {
    const fetchMock = createFetchMock(500, 'Internal Secret Body');

    const result = await sendWebPushNotification(
      subscription,
      notification,
      vapidConfig,
      {
        nowSec: 1700000000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toMatchObject({ ok: false, status: 500, gone: false });
    expect(result.error).toBe('Web push failed with status 500');
  });

  it('rejects non-allowlisted push endpoint hosts to prevent SSRF', async () => {
    const fetchMock = createFetchMock(200, 'ok');

    const result = await sendWebPushNotification(
      {
        ...subscription,
        endpoint: 'https://internal.example.com/hook',
      },
      notification,
      vapidConfig,
      {
        nowSec: 1700000000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result.ok).toBe(false);
    expect(result.status).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes redirect: manual and an AbortSignal to fetchImpl', async () => {
    const fetchMock = createFetchMock(201);

    const result = await sendWebPushNotification(
      subscription,
      notification,
      vapidConfig,
      {
        nowSec: 1700000000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toEqual({ ok: true, status: 201, gone: false });

    const call = fetchMock.mock.calls[0];
    expect(call).toBeDefined();

    const init = call?.[1] as
      | (MockFetchInit & { redirect?: string; signal?: AbortSignal })
      | undefined;

    expect(init?.redirect).toBe('manual');
    expect(init?.signal).toBeDefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('blocks HTTP 302 redirect responses without following them', async () => {
    const fetchMock = createFetchMock(302, 'Found');

    const result = await sendWebPushNotification(
      subscription,
      notification,
      vapidConfig,
      {
        nowSec: 1700000000,
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toMatchObject({ ok: false, status: 302, gone: false });
    expect(result.error ?? '').toContain('redirect');
  });
});
