import { createHash, webcrypto } from 'node:crypto';

const encoder = new TextEncoder();

export const toBase64Url = (bytes: Uint8Array): string =>
  Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

export const fromBase64Url = (value: string): Uint8Array => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
};

export const encodeJsonSegment = (value: unknown): string =>
  toBase64Url(encoder.encode(JSON.stringify(value)));

export const sha256Hex = async (input: string | Uint8Array): Promise<string> => {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  return createHash('sha256').update(bytes).digest('hex');
};

export interface AccessKeyMaterial {
  kid: string;
  keyPair: CryptoKeyPair;
  publicJwk: JsonWebKey & { kid: string; alg?: string; use?: string };
}

export const generateAccessKeyMaterial = async (kid: string): Promise<AccessKeyMaterial> => {
  const keyPair = (await webcrypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const exported = (await webcrypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey;
  return {
    kid,
    keyPair,
    publicJwk: { ...exported, kid, alg: 'RS256', use: 'sig' },
  };
};

export interface AccessJwtAuthorityOptions {
  teamDomain: string;
  aud: string;
  defaultEmail: string;
  kid?: string;
}

export const createAccessJwtAuthority = async (options: AccessJwtAuthorityOptions) => {
  let current = await generateAccessKeyMaterial(options.kid ?? 'cf-access-key-1');

  const signJwt = async (
    payloadOverrides: Record<string, unknown> = {},
    material: AccessKeyMaterial = current,
  ): Promise<string> => {
    const now = Math.floor(Date.now() / 1000);
    const headerB64 = encodeJsonSegment({ alg: 'RS256', typ: 'JWT', kid: material.kid });
    const payloadB64 = encodeJsonSegment({
      iss: options.teamDomain,
      aud: [options.aud],
      email: options.defaultEmail,
      iat: now - 10,
      exp: now + 3600,
      ...payloadOverrides,
    });

    const signature = await webcrypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      material.keyPair.privateKey,
      encoder.encode(`${headerB64}.${payloadB64}`),
    );

    return `${headerB64}.${payloadB64}.${toBase64Url(new Uint8Array(signature))}`;
  };

  const rotateKey = async (newKid: string): Promise<AccessKeyMaterial> => {
    current = await generateAccessKeyMaterial(newKid);
    return current;
  };

  return {
    get current() {
      return current;
    },
    get publicJwk() {
      return current.publicJwk;
    },
    signJwt,
    rotateKey,
  };
};
