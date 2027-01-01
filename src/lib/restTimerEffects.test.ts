import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  acquireRestWakeLock,
  playRestFinishedChime,
  primeRestAudioContext,
  releaseRestWakeLock,
  resetRestTimerEffectsForTests,
} from '@/src/lib/restTimerEffects';

describe('restTimerEffects (extracted Web Audio chime & Screen Wake Lock)', () => {
  const originalWindow = (globalThis as Record<string, unknown>).window;
  const originalNavigator = (globalThis as Record<string, unknown>).navigator;
  const originalDocument = (globalThis as Record<string, unknown>).document;

  beforeEach(async () => {
    await resetRestTimerEffectsForTests();
  });

  afterEach(async () => {
    await resetRestTimerEffectsForTests();
    (globalThis as Record<string, unknown>).window = originalWindow;
    (globalThis as Record<string, unknown>).navigator = originalNavigator;
    (globalThis as Record<string, unknown>).document = originalDocument;
  });

  it('primes suspended AudioContext and schedules a two-tone ascending chime safely', () => {
    const oscillators: Array<{
      type: string;
      frequency: { setValueAtTime: jest.Mock };
      connect: jest.Mock;
      start: jest.Mock;
      stop: jest.Mock;
    }> = [];

    const resumeMock = jest.fn(() => Promise.resolve());
    class MockAudioContext {
      state = 'suspended';
      currentTime = 10;
      destination = {};
      resume = resumeMock;
      createOscillator() {
        const osc = {
          type: 'sine',
          frequency: { setValueAtTime: jest.fn() },
          connect: jest.fn(),
          start: jest.fn(),
          stop: jest.fn(),
        };
        oscillators.push(osc);
        return osc;
      }
      createGain() {
        return {
          gain: {
            setValueAtTime: jest.fn(),
            exponentialRampToValueAtTime: jest.fn(),
          },
          connect: jest.fn(),
        };
      }
    }

    (globalThis as Record<string, unknown>).window = {
      AudioContext: MockAudioContext,
    };

    primeRestAudioContext();
    expect(resumeMock).toHaveBeenCalledTimes(1);

    playRestFinishedChime();
    expect(oscillators).toHaveLength(2);
    expect(oscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(880, 10.01);
    expect(oscillators[1].frequency.setValueAtTime).toHaveBeenCalledWith(
      1174.66,
      expect.closeTo(10.13, 5),
    );
  });

  it('acquires, re-acquires on visibilitychange, and releases Screen Wake Lock cleanly', async () => {
    const releaseMock = jest.fn(() => Promise.resolve());
    let releaseHandler: (() => void) | null = null;
    const requestMock = jest.fn(async () => ({
      released: false,
      release: releaseMock,
      addEventListener: (_type: string, cb: () => void) => {
        releaseHandler = cb;
      },
    }));

    const visibilityListeners = new Set<() => void>();
    const docStub = {
      visibilityState: 'visible',
      addEventListener: jest.fn((type: string, cb: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.add(cb);
      }),
      removeEventListener: jest.fn((type: string, cb: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.delete(cb);
      }),
    };

    (globalThis as Record<string, unknown>).navigator = {
      wakeLock: { request: requestMock },
    };
    (globalThis as Record<string, unknown>).document = docStub;

    await acquireRestWakeLock();
    expect(requestMock).toHaveBeenCalledTimes(1);

    // Simulate OS releasing sentinel when backgrounded, then tab becoming visible again
    expect(releaseHandler).not.toBeNull();
    releaseHandler!();
    for (const listener of visibilityListeners) {
      listener();
    }
    await Promise.resolve();
    expect(requestMock).toHaveBeenCalledTimes(2);

    await releaseRestWakeLock();
    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(visibilityListeners.size).toBe(0);
  });
});
