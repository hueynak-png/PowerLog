import {
  getScopedLocalStorageItem,
  removeScopedLocalStorageItem,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';

const AI_CACHE_BASE_KEY = 'ironbase-ai-response-cache-v1';
const MAX_CACHE_ENTRIES = 30;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface CachedEntry<T = unknown> {
  key: string;
  value: T;
  savedAt: number;
  lastAccessedAt: number;
}

type CacheStore = Record<string, CachedEntry>;

const memoryFallback = new Map<string, CachedEntry>();

/**
 * Deterministic fast FNV-1a 64-bit-ish (two 32-bit halves) content hash
 * for stable AI cache keys without async SubtleCrypto overhead.
 */
export function hashAiCacheKey(namespace: string, payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? null);
  const input = `${namespace}:${serialized}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${namespace}:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

const readStore = (): CacheStore => {
  const raw = getScopedLocalStorageItem(AI_CACHE_BASE_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as CacheStore;
    }
  } catch {
    // Corrupted cache entry; reset cleanly.
  }
  return {};
};

const writeStore = (store: CacheStore): void => {
  const entries = Object.values(store);
  if (entries.length > MAX_CACHE_ENTRIES) {
    entries.sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
    const trimmed: CacheStore = {};
    for (const entry of entries.slice(0, MAX_CACHE_ENTRIES)) {
      trimmed[entry.key] = entry;
    }
    setScopedLocalStorageItem(AI_CACHE_BASE_KEY, JSON.stringify(trimmed));
    return;
  }
  setScopedLocalStorageItem(AI_CACHE_BASE_KEY, JSON.stringify(store));
};

export function getCachedAiResponse<T>(key: string, ttlMs = DEFAULT_TTL_MS): T | null {
  const now = Date.now();
  const store = readStore();
  const persisted = store[key];

  if (persisted) {
    if (now - persisted.savedAt <= ttlMs) {
      persisted.lastAccessedAt = now;
      writeStore(store);
      return persisted.value as T;
    }
    delete store[key];
    writeStore(store);
    memoryFallback.delete(key);
    return null;
  }

  const mem = memoryFallback.get(key);
  if (mem) {
    if (now - mem.savedAt <= ttlMs) {
      mem.lastAccessedAt = now;
      return mem.value as T;
    }
    memoryFallback.delete(key);
  }

  return null;
}

export function setCachedAiResponse<T>(key: string, value: T): void {
  const now = Date.now();
  const entry: CachedEntry<T> = {
    key,
    value,
    savedAt: now,
    lastAccessedAt: now,
  };

  if (memoryFallback.size >= MAX_CACHE_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, v] of memoryFallback.entries()) {
      if (v.lastAccessedAt < oldestTs) {
        oldestTs = v.lastAccessedAt;
        oldestKey = k;
      }
    }
    if (oldestKey) memoryFallback.delete(oldestKey);
  }
  memoryFallback.set(key, entry);

  const store = readStore();
  store[key] = entry;
  writeStore(store);
}

export function clearCachedAiResponses(): void {
  memoryFallback.clear();
  removeScopedLocalStorageItem(AI_CACHE_BASE_KEY);
}
