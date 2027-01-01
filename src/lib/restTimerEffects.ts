/**
 * Foreground rest-timer browser side effects:
 * - Web Audio API two-tone ascending finish chime (`primeRestAudioContext`, `playRestFinishedChime`)
 * - Screen Wake Lock acquisition / visibility re-acquisition (`acquireRestWakeLock`, `releaseRestWakeLock`)
 *
 * Kept dependency-free under `@/src/lib/` so timers and services can invoke them
 * without pulling in Web Push / database imports.
 */

// ---------------------------------------------------------------------------
// Foreground chime (Web Audio API)
// ---------------------------------------------------------------------------

type AudioContextCtor = new () => AudioContext;

let restAudioContext: AudioContext | null = null;

const getAudioContextCtor = (): AudioContextCtor | null => {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
};

const ensureRestAudioContext = (): AudioContext | null => {
  if (restAudioContext && restAudioContext.state !== 'closed') {
    return restAudioContext;
  }
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  try {
    restAudioContext = new Ctor();
  } catch {
    restAudioContext = null;
  }
  return restAudioContext;
};

export const primeRestAudioContext = (): void => {
  const ctx = ensureRestAudioContext();
  if (!ctx) return;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
  } catch {
    // Safe no-op.
  }
};

export const playRestFinishedChime = (): void => {
  const ctx = ensureRestAudioContext();
  if (!ctx) return;

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const startAt = ctx.currentTime + 0.01;

    const playTone = (
      frequency: number,
      offsetSeconds: number,
      durationSeconds: number,
      peakGain: number,
    ): void => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = startAt + offsetSeconds;

      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + durationSeconds);

      oscillator.connect(gain);
      gain.connect(ctx.destination);

      oscillator.start(start);
      oscillator.stop(start + durationSeconds + 0.05);
    };

    // Two-tone ascending chime: A5 (880Hz) -> D6 (1174.66Hz).
    playTone(880, 0, 0.12, 0.3);
    playTone(1174.66, 0.12, 0.18, 0.34);
  } catch {
    // Best-effort chime; never throw into the workout UI.
  }
};

// ---------------------------------------------------------------------------
// Screen Wake Lock
// ---------------------------------------------------------------------------

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
}

interface WakeLockApiLike {
  request: (type: 'screen') => Promise<WakeLockSentinelLike>;
}

let restWakeLockSentinel: WakeLockSentinelLike | null = null;
let restWakeLockListener: (() => void) | null = null;

const getWakeLockApi = (): WakeLockApiLike | null => {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as unknown as { wakeLock?: WakeLockApiLike };
  return nav.wakeLock ?? null;
};

const requestRestWakeLockSentinel = async (wakeLock: WakeLockApiLike): Promise<void> => {
  if (restWakeLockSentinel) return;
  try {
    const sentinel = await wakeLock.request('screen');
    restWakeLockSentinel = sentinel;
    if (typeof sentinel.addEventListener === 'function') {
      sentinel.addEventListener('release', () => {
        if (restWakeLockSentinel === sentinel) {
          restWakeLockSentinel = null;
        }
      });
    }
  } catch {
    // Not visible (or unsupported) — re-acquired on the next visibility change.
  }
};

const registerWakeLockVisibilityListener = (): void => {
  if (restWakeLockListener || typeof document === 'undefined') return;
  restWakeLockListener = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible' && !restWakeLockSentinel) {
      const wakeLock = getWakeLockApi();
      if (wakeLock) {
        void requestRestWakeLockSentinel(wakeLock);
      }
    }
  };
  document.addEventListener('visibilitychange', restWakeLockListener);
};

export const acquireRestWakeLock = async (): Promise<void> => {
  const wakeLock = getWakeLockApi();
  if (!wakeLock) return;

  registerWakeLockVisibilityListener();

  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return;
  }

  await requestRestWakeLockSentinel(wakeLock);
};

export const releaseRestWakeLock = async (): Promise<void> => {
  if (restWakeLockListener && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', restWakeLockListener);
  }
  restWakeLockListener = null;

  const sentinel = restWakeLockSentinel;
  restWakeLockSentinel = null;

  if (sentinel) {
    try {
      await sentinel.release();
    } catch {
      // Best-effort.
    }
  }
};

/** Internal test helper to reset cached AudioContext / WakeLock state between tests. */
export const resetRestTimerEffectsForTests = async (): Promise<void> => {
  await releaseRestWakeLock();
  restAudioContext = null;
};
