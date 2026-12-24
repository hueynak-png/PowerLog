import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const swPath = path.resolve(process.cwd(), 'dist', 'sw.js');

if (!fs.existsSync(swPath)) {
  console.warn('[stamp-sw-cache] dist/sw.js not found — skipping cache stamp.');
  process.exit(0);
}

const source = fs.readFileSync(swPath, 'utf8');
const match = source.match(/const CACHE_NAME = '([^']+)';/);

if (!match) {
  console.warn('[stamp-sw-cache] CACHE_NAME not found in dist/sw.js — skipping cache stamp.');
  process.exit(0);
}

let sha = 'local';
try {
  sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim() || 'local';
} catch {
  sha = 'local';
}

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
const nextCacheName = `${match[1]}-${sha}-${stamp}`;

fs.writeFileSync(
  swPath,
  source.replace(`const CACHE_NAME = '${match[1]}';`, `const CACHE_NAME = '${nextCacheName}';`),
  'utf8'
);

console.log(`[stamp-sw-cache] Stamped dist/sw.js with cache name: ${nextCacheName}`);
