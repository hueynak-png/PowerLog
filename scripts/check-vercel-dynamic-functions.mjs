#!/usr/bin/env node
// Regression check: verify the Vercel Build Output routes the two dynamic external API
// paths (ack + AI proxy) to exact-path flat Functions BEFORE the SPA index.html fallback.
//
// Background: the dynamic Function routes are emitted by the builder AFTER the SPA
// fallback rewrite, so a dynamic path like /api/sync/chatgpt/plans/:syncId/ack or
// /api/ai/:endpoint used to fall into /index.html at runtime (200 for GET, platform 405
// for POST). This check fails if that shape regresses.
//
// Run after `vercel build`. Fails with a non-zero exit code on any violation.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
const configPath = join(outputDir, 'config.json');

const failures = [];

if (!existsSync(configPath)) {
  console.error(`[check-vercel-dynamic-functions] FAILED: missing Build Output config ${configPath}. Run 'vercel build' first.`);
  process.exit(1);
}

const config = JSON.parse(readFileSync(configPath, 'utf8'));
const routes = Array.isArray(config.routes) ? config.routes : [];

// SPA fallback: /(.*) -> /index.html
const spaIndex = routes.findIndex(
  (r) => r.src && /^\^\(\?:\/\(\.\*\)\)\$/.test(r.src) && r.dest && r.dest.includes('index.html'),
);
if (spaIndex === -1) {
  failures.push('SPA index.html fallback rewrite is missing');
}

// Flat mapping expectations for the two dynamic external paths.
// destPrefix must be an EXACT flat Function path so the rewrite's filesystem check
// resolves and the request is served before the SPA fallback is reached.
const requiredMappings = [
  {
    name: 'ack external path /api/sync/chatgpt/plans/:syncId/ack',
    srcPattern: /\/api\/sync\/chatgpt\/plans/,
    destPrefix: '/api/sync-chatgpt-plan-ack',
    flatFunction: 'api/sync-chatgpt-plan-ack.func',
  },
  {
    name: 'AI external path /api/ai/:endpoint',
    srcPattern: /\/api\/ai/,
    destPrefix: '/api/ai-proxy',
    flatFunction: 'api/ai-proxy.func',
  },
];

for (const { name, srcPattern, destPrefix, flatFunction } of requiredMappings) {
  const route = routes.find((r) => r.src && r.dest && r.dest.startsWith(destPrefix));
  if (!route) {
    failures.push(`Missing flat route mapping for ${name} (no route dest starts with ${destPrefix})`);
    continue;
  }
  if (!srcPattern.test(route.src)) {
    failures.push(`Flat route for ${name} has unexpected source ${route.src} (expected pattern ${srcPattern})`);
  }
  const routeIndex = routes.indexOf(route);
  if (spaIndex !== -1 && routeIndex > spaIndex) {
    failures.push(`Flat route for ${name} (index ${routeIndex}) is AFTER the SPA fallback (index ${spaIndex}); dynamic API would be swallowed by index.html`);
  }
  if (!existsSync(join(outputDir, 'functions', flatFunction))) {
    failures.push(`Missing flat Function in build output: ${flatFunction}`);
  }
}

// Flat API Functions must still be present and routed.
for (const fn of [
  'api/sync/chatgpt/plans/pending.func',
  'api/sync/status.func',
]) {
  if (!existsSync(join(outputDir, 'functions', fn))) {
    failures.push(`Missing flat API Function in build output: ${fn}`);
  }
}

// NOTE: the old `/api/:path* -> /api/:path*` self-passthrough rewrite is NOT treated as
// dynamic API protection evidence here. Only an explicit flat Function mapping that
// precedes the SPA fallback counts.

if (failures.length > 0) {
  console.error('[check-vercel-dynamic-functions] FAILED');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log('[check-vercel-dynamic-functions] OK: dynamic API paths route to flat Functions before the SPA fallback.');
