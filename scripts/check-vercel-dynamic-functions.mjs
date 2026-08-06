#!/usr/bin/env node
// Regression check: verify the Vercel Build Output still contains and routes
// the nested dynamic API Functions (ack and AI proxy). Run after `vercel build`.
// Fails with a non-zero exit code if a dynamic Function or its route is missing,
// which prevents silently deploying a build that loses those endpoints.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const outputDir = join(process.cwd(), '.vercel', 'output');
const configPath = join(outputDir, 'config.json');

const requiredFunctions = [
  'api/ai/[endpoint].func',
  'api/sync/chatgpt/plans/[syncId]/ack.func',
  'api/sync/chatgpt/plans/pending.func',
];

const requiredRoutePatterns = [
  // ack dynamic route must not fall into the SPA index.html rewrite
  { pattern: '^/api/sync/chatgpt/plans/([^/]+)/(ack/|ack', dest: '/api/sync/chatgpt/plans/[syncId]/ack' },
  // AI dynamic route must not fall into the SPA index.html rewrite
  { pattern: '^/api/ai/([^/]+)$', dest: '/api/ai/[endpoint]' },
];

const failures = [];

if (!existsSync(configPath)) {
  failures.push(`Missing Build Output config: ${configPath}. Run 'vercel build' first.`);
} else {
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const routes = Array.isArray(config.routes) ? config.routes : [];
  for (const { pattern, dest } of requiredRoutePatterns) {
    const route = routes.find((r) => r.src && r.src.startsWith(pattern));
    if (!route) {
      failures.push(`Missing route matching ${pattern}`);
    } else if (!route.dest || !route.dest.includes(dest)) {
      failures.push(`Route ${route.src} does not map to ${dest} (got ${route.dest})`);
    }
  }
  const apiRewrite = routes.find((r) => r.src && r.src.startsWith('^/api') && r.dest && r.dest.startsWith('/api/'));
  const spaRewrite = routes.find((r) => r.src && /^\^\(\?:\/\(\.\*\)\)\$/.test(r.src) && r.dest && r.dest.includes('index.html'));
  if (apiRewrite && spaRewrite) {
    const apiIndex = routes.indexOf(apiRewrite);
    const spaIndex = routes.indexOf(spaRewrite);
    if (apiIndex > spaIndex) {
      failures.push('SPA index.html rewrite precedes the /api preserve rewrite; /api requests would be swallowed');
    }
  } else if (!spaRewrite) {
    failures.push('SPA index.html fallback rewrite is missing');
  }
}

for (const fn of requiredFunctions) {
  if (!existsSync(join(outputDir, 'functions', fn))) {
    failures.push(`Missing Function in build output: ${fn}`);
  }
}

if (failures.length > 0) {
  console.error('[check-vercel-dynamic-functions] FAILED');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log('[check-vercel-dynamic-functions] OK: nested dynamic API Functions present and routed.');
