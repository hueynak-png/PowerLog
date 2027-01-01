import { webcrypto } from 'node:crypto';
import { toBase64Url } from './jwtFactory';

export interface VapidKeyPairMaterial {
  publicKey: string;
  privateKey: string;
  publicRaw: Uint8Array;
  privateBytes: Uint8Array;
  publicKeyObject: CryptoKey;
}

export interface UaSubscriptionKeyMaterial {
  p256dh: string;
  auth: string;
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
}

const fromBase64Url = (value: string): Uint8Array => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
};

export const generateVapidKeyPair = async (): Promise<VapidKeyPairMaterial> => {
  const keyPair = (await webcrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;

  const publicRaw = new Uint8Array(
    await webcrypto.subtle.exportKey('raw', keyPair.publicKey),
  );
  const privateJwk = await webcrypto.subtle.exportKey('jwk', keyPair.privateKey);
  if (typeof privateJwk.d !== 'string') {
    throw new Error('Generated EC private key is missing JWK d');
  }
  const privateBytes = fromBase64Url(privateJwk.d);

  return {
    publicKey: toBase64Url(publicRaw),
    privateKey: toBase64Url(privateBytes),
    publicRaw,
    privateBytes,
    publicKeyObject: keyPair.publicKey,
  };
};

export const generateUaSubscriptionKeys = async (): Promise<UaSubscriptionKeyMaterial> => {
  const keyPair = (await webcrypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )) as CryptoKeyPair;

  const publicKeyRaw = new Uint8Array(
    await webcrypto.subtle.exportKey('raw', keyPair.publicKey),
  );
  const authBytes = webcrypto.getRandomValues(new Uint8Array(16));

  return {
    p256dh: toBase64Url(publicKeyRaw),
    auth: toBase64Url(authBytes),
    privateKey: keyPair.privateKey,
    publicKeyRaw,
  };
};
