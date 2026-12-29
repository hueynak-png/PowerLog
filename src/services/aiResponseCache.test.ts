import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { useAuthStore } from '@/src/stores/useAuthStore';
import {
  clearCachedAiResponses,
  getCachedAiResponse,
  hashAiCacheKey,
  setCachedAiResponse,
} from './aiResponseCache';

describe('aiResponseCache', () => {
  const storeMap = new Map<string, string>();

  beforeEach(() => {
    storeMap.clear();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => storeMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storeMap.set(k, v);
          },
          removeItem: (k: string) => {
            storeMap.delete(k);
          },
        },
      },
    });
    useAuthStore.getState().setAuthSession({
      userId: 'user-a',
      email: 'a@example.com',
      role: 'member',
    });
    clearCachedAiResponses();
  });

  afterEach(() => {
    useAuthStore.getState().clearAuthSession();
  });

  it('persists and retrieves responses by deterministic fingerprint key', () => {
    const key = hashAiCacheKey('daily-strength', { sessionId: 's1', volume: 8200 });
    expect(key).toBe(hashAiCacheKey('daily-strength', { sessionId: 's1', volume: 8200 }));
    expect(getCachedAiResponse(key)).toBeNull();

    setCachedAiResponse(key, { headline: 'Great lifting day' });
    expect(getCachedAiResponse<{ headline: string }>(key)).toEqual({ headline: 'Great lifting day' });
  });

  it('isolates persisted cache entries per authenticated user', () => {
    const key = hashAiCacheKey('summary', { id: 'sess-1' });
    setCachedAiResponse(key, { text: 'User A summary' });

    useAuthStore.getState().setAuthSession({
      userId: 'user-b',
      email: 'b@example.com',
      role: 'member',
    });
    clearCachedAiResponses();
    expect(getCachedAiResponse(key)).toBeNull();
  });

  it('evicts oldest entries beyond 30-item LRU cap and expires stale entries', () => {
    for (let i = 0; i < 35; i += 1) {
      setCachedAiResponse(`k:${i}`, { idx: i });
    }
    const raw = storeMap.get('ironbase-ai-response-cache-v1:user-a');
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as Record<string, unknown>;
    expect(Object.keys(parsed).length).toBeLessThanOrEqual(30);

    expect(getCachedAiResponse('k:34', -1)).toBeNull();
  });
});
