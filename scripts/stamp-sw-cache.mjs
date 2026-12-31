import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const distDir = path.resolve(process.cwd(), 'dist');
const swPath = path.join(distDir, 'sw.js');

if (!fs.existsSync(swPath)) {
  console.error('[stamp-sw-cache] dist/sw.js not found — failing build.');
  process.exit(1);
}

const source = fs.readFileSync(swPath, 'utf8');
const match = source.match(/const CACHE_NAME = '([^']+)';/);

if (!match) {
  console.error('[stamp-sw-cache] CACHE_NAME not found in dist/sw.js — failing build.');
  process.exit(1);
}

let sha = 'local';
try {
  sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
    .toString()
    .trim() || 'local';
} catch {
  sha = 'local';
}

const collectFilesSorted = (rootDir, baseDir = rootDir) => {
  const results = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesSorted(fullPath, baseDir));
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      if (rel !== 'sw.js') {
        results.push({ rel, fullPath });
      }
    }
  }
  results.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return results;
};

const hash = crypto.createHash('sha256');
hash.update('sw.js\0');
hash.update(source, 'utf8');
for (const file of collectFilesSorted(distDir)) {
  hash.update(`\0${file.rel}\0`);
  hash.update(fs.readFileSync(file.fullPath));
}
const contentHash = hash.digest('hex').slice(0, 10);
const nextCacheName = `${match[1]}-${sha}-${contentHash}`;

fs.writeFileSync(
  swPath,
  source.replace(`const CACHE_NAME = '${match[1]}';`, `const CACHE_NAME = '${nextCacheName}';`),
  'utf8'
);

console.log(`[stamp-sw-cache] Stamped dist/sw.js with cache name: ${nextCacheName}`);
