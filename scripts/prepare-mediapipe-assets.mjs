#!/usr/bin/env node
/**
 * prepare-mediapipe-assets.mjs
 *
 * Prepares self-hosted MediaPipe Tasks Vision assets in `public/mediapipe/`
 * before `expo export --platform web`:
 *   1. Copies `node_modules/@mediapipe/tasks-vision/wasm/` -> `public/mediapipe/wasm/`
 *   2. Ensures `public/mediapipe/models/pose_landmarker_lite.task` exists (> 1 MB),
 *      downloading it atomically (`.tmp` + rename) when missing/too small.
 *
 * Zero external dependencies: only node:fs, node:path, node:process (+ global fetch).
 *
 * Usage:
 *   node scripts/prepare-mediapipe-assets.mjs
 *   SKIP_MODEL_DOWNLOAD=1 node scripts/prepare-mediapipe-assets.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const LOG_PREFIX = '[prepare-mediapipe-assets]';

const log = (...args) => console.log(LOG_PREFIX, ...args);
const warn = (...args) => console.warn(LOG_PREFIX, ...args);
const fail = (...args) => console.error(LOG_PREFIX, ...args);

/** Resolve the repo root from this script's location (avoiding node:url import). */
function resolveProjectRoot() {
  let scriptPath = decodeURIComponent(new URL(import.meta.url).pathname);
  // Windows file URLs look like "/C:/path" -> strip the leading slash.
  if (/^\/[A-Za-z]:/.test(scriptPath)) {
    scriptPath = scriptPath.slice(1);
  }
  return path.resolve(path.dirname(scriptPath), '..');
}

const PROJECT_ROOT = resolveProjectRoot();
const WASM_SOURCE_DIR = path.join(
  PROJECT_ROOT,
  'node_modules',
  '@mediapipe',
  'tasks-vision',
  'wasm'
);
const BUNDLE_SOURCE_PATH = path.join(
  PROJECT_ROOT,
  'node_modules',
  '@mediapipe',
  'tasks-vision',
  'vision_bundle.mjs'
);
const PUBLIC_MEDIAPIPE_DIR = path.join(PROJECT_ROOT, 'public', 'mediapipe');
const WASM_DEST_DIR = path.join(PUBLIC_MEDIAPIPE_DIR, 'wasm');
const BUNDLE_DEST_PATH = path.join(PUBLIC_MEDIAPIPE_DIR, 'vision_bundle.mjs');
const LOADER_DEST_PATH = path.join(PUBLIC_MEDIAPIPE_DIR, 'loader.mjs');
const MODEL_DEST_DIR = path.join(PUBLIC_MEDIAPIPE_DIR, 'models');
const MODELS = [
  {
    name: 'pose_landmarker_lite.task',
    url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  },
  {
    name: 'pose_landmarker_full.task',
    url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  },
];

const MIN_MODEL_BYTES = 1_000_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;

const rel = (p) => path.relative(PROJECT_ROOT, p) || '.';

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB (${bytes} bytes)`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(2)} MB (${bytes} bytes)`;
}

function removeIfExists(filePath) {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    /* ignore cleanup failures */
  }
}

/** Copy the MediaPipe WASM runtime files into public/mediapipe/wasm/. */
function copyWasmAssets() {
  if (!fs.existsSync(WASM_SOURCE_DIR) || !fs.statSync(WASM_SOURCE_DIR).isDirectory()) {
    fail(`MediaPipe WASM directory not found: ${WASM_SOURCE_DIR}`);
    fail('Install dependencies first (e.g. `npm install`) so @mediapipe/tasks-vision is present,');
    fail('then re-run this script.');
    process.exit(1);
  }

  fs.rmSync(WASM_DEST_DIR, { recursive: true, force: true });
  fs.mkdirSync(WASM_DEST_DIR, { recursive: true });

  let copied = 0;
  for (const entry of fs.readdirSync(WASM_SOURCE_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith('vision_wasm')) {
      continue;
    }
    const srcPath = path.join(WASM_SOURCE_DIR, entry.name);
    const destPath = path.join(WASM_DEST_DIR, entry.name);
    fs.copyFileSync(srcPath, destPath);
    copied += 1;
  }

  if (copied === 0) {
    warn(`No WASM files found in ${rel(WASM_SOURCE_DIR)}; nothing copied.`);
  } else {
    log(`Copied ${copied} WASM asset(s) to ${rel(WASM_DEST_DIR)}/`);
  }

  if (!fs.existsSync(BUNDLE_SOURCE_PATH)) {
    fail(`MediaPipe vision bundle not found: ${BUNDLE_SOURCE_PATH}`);
    process.exit(1);
  }
  fs.copyFileSync(BUNDLE_SOURCE_PATH, BUNDLE_DEST_PATH);
  fs.writeFileSync(
    LOADER_DEST_PATH,
    `import * as mp from './vision_bundle.mjs';\n` +
      `globalThis.__ironbaseMediapipeVision = mp;\n` +
      `if (typeof window !== 'undefined') {\n` +
      `  window.dispatchEvent(new CustomEvent('ironbase:mediapipe-vision-ready'));\n` +
      `}\n`,
    'utf8',
  );
  log(`Prepared ${rel(BUNDLE_DEST_PATH)} and ${rel(LOADER_DEST_PATH)}`);

  return copied;
}

/** Returns the size of an existing model file in bytes, or 0 when absent. */
function getExistingModelSize(destPath) {
  try {
    const stat = fs.statSync(destPath);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

/** Download a pose landmarker model to a .tmp file, validate, then rename atomically. */
async function downloadModel(url, destPath) {
  if (typeof fetch !== 'function') {
    throw new Error(
      'Global fetch is unavailable in this Node.js runtime (Node 18+ is required)'
    );
  }

  const tmpPath = `${destPath}.tmp`;
  fs.mkdirSync(MODEL_DEST_DIR, { recursive: true });
  removeIfExists(tmpPath);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

  let bytesWritten = 0;
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(
        `Unexpected HTTP ${response.status} ${response.statusText || ''}`.trim()
      );
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) {
      throw new Error('Downloaded file was empty');
    }

    fs.writeFileSync(tmpPath, buffer);
    bytesWritten = buffer.length;
  } catch (error) {
    removeIfExists(tmpPath);
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  if (bytesWritten < MIN_MODEL_BYTES) {
    removeIfExists(tmpPath);
    throw new Error(
      `Downloaded model is unexpectedly small (${bytesWritten} bytes < ${MIN_MODEL_BYTES} bytes)`
    );
  }

  fs.renameSync(tmpPath, destPath);
  return bytesWritten;
}

async function main() {
  log(`Preparing self-hosted MediaPipe assets in ${rel(PUBLIC_MEDIAPIPE_DIR)}/`);

  // 1. WASM runtime files
  const copied = copyWasmAssets();

  // 2. Pose landmarker models (lite for live camera, full for high-accuracy video analysis)
  const skipModelDownload = process.env.SKIP_MODEL_DOWNLOAD === '1';

  for (const model of MODELS) {
    const destPath = path.join(MODEL_DEST_DIR, model.name);
    const existingSize = getExistingModelSize(destPath);

    if (existingSize > MIN_MODEL_BYTES) {
      log(
        `Model already present at ${rel(destPath)} (${formatBytes(existingSize)}); keeping it.`
      );
      continue;
    }

    if (existingSize > 0) {
      warn(
        `Existing model at ${rel(destPath)} is too small (${formatBytes(existingSize)}); it will be replaced.`
      );
    }

    if (skipModelDownload) {
      warn(`SKIP_MODEL_DOWNLOAD=1 — skipping download for ${model.name} (offline mode).`);
      continue;
    }

    log(`Downloading ${model.name} from ${model.url}`);
    try {
      const size = await downloadModel(model.url, destPath);
      log(`Downloaded model (${formatBytes(size)}) to ${rel(destPath)}`);
    } catch (error) {
      const reason =
        error && error.name === 'AbortError'
          ? `request timed out after ${DOWNLOAD_TIMEOUT_MS / 1000}s`
          : (error && error.message) || String(error);

      fail(`Failed to download ${model.name}: ${reason}`);
      fail('Manual download instructions:');
      fail(`  1. Download: ${model.url}`);
      fail(`  2. Save the file as: ${destPath}`);
      fail('Offline workaround: re-run with SKIP_MODEL_DOWNLOAD=1');
      process.exit(1);
    }
  }

  if (copied === 0) {
    warn('No WASM assets were copied.');
  }
  log('Done.');
}

main().catch((error) => {
  fail('Unexpected error:', (error && error.stack) || String(error));
  process.exit(1);
});
