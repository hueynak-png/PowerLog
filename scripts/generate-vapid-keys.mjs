#!/usr/bin/env node
/**
 * Generate a P-256 VAPID key pair for Web Push.
 *
 * Usage:
 *   node scripts/generate-vapid-keys.mjs
 *
 * Outputs base64url-encoded keys for Cloudflare Workers secrets.
 */

import { webcrypto } from 'node:crypto';

const subtle = webcrypto.subtle;

function toBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const keyPair = await subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify']
);

const rawPublicKey = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey));
const jwkPrivateKey = await subtle.exportKey('jwk', keyPair.privateKey);

if (rawPublicKey.length !== 65 || rawPublicKey[0] !== 0x04) {
  throw new Error(
    `Unexpected public key format: expected 65 bytes starting with 0x04, got ${rawPublicKey.length} bytes (first byte 0x${rawPublicKey[0]?.toString(16)})`
  );
}

if (typeof jwkPrivateKey.d !== 'string') {
  throw new Error('Missing private key component "d" in JWK.');
}

const privateKeyBytes = Buffer.from(jwkPrivateKey.d, 'base64url');

if (privateKeyBytes.length !== 32) {
  throw new Error(
    `Unexpected private key length: expected 32 bytes, got ${privateKeyBytes.length} bytes`
  );
}

const publicKey = toBase64Url(rawPublicKey);
const privateKey = toBase64Url(privateKeyBytes);

console.log('Generated VAPID key pair (P-256 / ES256):\n');
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log('');

console.log('Next steps — run inside backend/ to set Cloudflare Workers secrets:\n');
console.log('# Production (default environment)');
console.log(`npx wrangler secret put VAPID_PUBLIC_KEY`);
console.log(`npx wrangler secret put VAPID_PRIVATE_KEY`);
console.log(`npx wrangler secret put VAPID_SUBJECT   # optional, e.g. mailto:you@example.com`);
console.log('');
console.log('# Preview');
console.log(`npx wrangler secret put VAPID_PUBLIC_KEY --env preview`);
console.log(`npx wrangler secret put VAPID_PRIVATE_KEY --env preview`);
console.log(`npx wrangler secret put VAPID_SUBJECT --env preview      # optional, e.g. mailto:you@example.com`);
console.log('');
console.log('Paste the value when prompted. Do not commit these keys to version control.');
