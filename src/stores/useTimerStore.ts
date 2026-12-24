import { create } from 'zustand';

import { scopedStorageKey } from '@/src/lib/storageNamespace';

interface TimerState {
  elapsedSeconds: number;
  isRunning: boolean;
  startTime: number | null;
  intervalId: ReturnType<typeof setInterval> | null;

  // Global rest countdown (timestamp based, survives navigation + reloads)
  restEndAt: number | null;
  restRemainingSec: number | null;
  restFinishedNotified: boolean;

  start: () => void;
  startFrom: (startedAt: string) => void;
  pause: () => void;
  resume: () => void;
  reset: () => void;
  tick: () => void;

  startRest: (targetSec: number) => void;
  adjustRest: (deltaSec: number) => void;
  clearRest: () => void;
  hydrateRest: () => void;
}

type StoreSet = (partial: Partial<TimerState>) => void;
type StoreGet = () => TimerState;

const REST_STORAGE_KEY = 'powerlog-rest-end-at';
const REST_TICK_INTERVAL_MS = 250;

const clearTimerInterval = (intervalId: ReturnType<typeof setInterval> | null): void => {
  if (intervalId) {
    clearInterval(intervalId);
  }
};

// ---- rest timer storage helpers (web only, safely guarded) ----

const persistRestEndAt = (value: number | null): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (!window.localStorage) {
      return;
    }
    const storageKey = scopedStorageKey(REST_STORAGE_KEY);
    if (value == null) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, String(value));
    }
  } catch {
    /* storage unavailable / blocked */
  }
};

const readRestEndAt = (): number | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    if (!window.localStorage) {
      return null;
    }
    const raw = window.localStorage.getItem(scopedStorageKey(REST_STORAGE_KEY));
    if (!raw) {
      return null;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const triggerRestVibration = (): void => {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate([120, 80, 120]);
    } catch {
      /* no-op */
    }
  }
};

// ---- rest interval (module-level, not stored in Zustand state) ----

let _restIntervalId: ReturnType<typeof setInterval> | null = null;

const clearRestInterval = (): void => {
  if (_restIntervalId) {
    clearInterval(_restIntervalId);
    _restIntervalId = null;
  }
};

const runRestTick = (set: StoreSet, get: StoreGet): void => {
  const { restEndAt, restFinishedNotified, restRemainingSec } = get();

  if (restEndAt == null) {
    clearRestInterval();
    return;
  }

  const remaining = Math.max(0, Math.ceil((restEndAt - Date.now()) / 1000));

  if (remaining !== restRemainingSec) {
    set({ restRemainingSec: remaining });
  }

  if (remaining === 0 && !restFinishedNotified) {
    set({ restFinishedNotified: true });
    persistRestEndAt(null);
    clearRestInterval();
    triggerRestVibration();
  }
};

const ensureRestInterval = (set: StoreSet, get: StoreGet): void => {
  if (_restIntervalId) {
    return;
  }
  _restIntervalId = setInterval(() => runRestTick(set, get), REST_TICK_INTERVAL_MS);
};

// ---- visibility listener (module-level, not stored in Zustand state) ----

let _visibilityCleanup: (() => void) | null = null;

const removeVisibilityListener = (): void => {
  _visibilityCleanup?.();
  _visibilityCleanup = null;
};

/**
 * Registers a platform-appropriate visibility listener that calls `onVisible`
 * every time the app/tab becomes visible / active again.
 *
 * - web:     document `visibilitychange` → `visible`
 * - native:  react-native `AppState` → `active`
 */
const addVisibilityListener = (onVisible: () => void): void => {
  removeVisibilityListener();

  if (typeof document !== 'undefined' && 'visibilityState' in document) {
    const recalc = () => {
      if (document.visibilityState === 'visible') {
        onVisible();
      }
    };
    document.addEventListener('visibilitychange', recalc);
    window.addEventListener('pageshow', recalc);
    window.addEventListener('focus', recalc);
    _visibilityCleanup = () => {
      document.removeEventListener('visibilitychange', recalc);
      window.removeEventListener('pageshow', recalc);
      window.removeEventListener('focus', recalc);
    };
    return;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { AppState } = require('react-native');
    const sub = AppState.addEventListener('change', (nextState: string) => {
      if (nextState === 'active') {
        onVisible();
      }
    });
    _visibilityCleanup = () => sub?.remove?.();
  } catch {
    /* no-op: neither web nor native available */
  }
};

/**
 * Single unified recalculation handler used for BOTH timers.
 * Recomputes `elapsedSeconds` (if a start time exists) and re-runs the rest
 * tick (if a rest end timestamp exists) whenever the app becomes visible.
 */
const ensureVisibilityListener = (set: StoreSet, get: StoreGet): void => {
  if (_visibilityCleanup) {
    return;
  }

  addVisibilityListener(() => {
    const { startTime, restEndAt } = get();

    if (startTime) {
      set({ elapsedSeconds: Math.floor((Date.now() - startTime) / 1000) });
    }

    if (restEndAt != null) {
      runRestTick(set, get);
    }
  });
};

/**
 * Keeps the unified visibility listener in sync with the active timer state:
 * registers it when EITHER timer is active, removes it only when BOTH are idle.
 */
const syncVisibilityListener = (set: StoreSet, get: StoreGet): void => {
  const { isRunning, startTime, restEndAt } = get();

  if (isRunning || startTime != null || restEndAt != null) {
    ensureVisibilityListener(set, get);
  } else {
    removeVisibilityListener();
  }
};

export const useTimerStore = create<TimerState>((set, get) => ({
  elapsedSeconds: 0,
  isRunning: false,
  startTime: null,
  intervalId: null,

  restEndAt: null,
  restRemainingSec: null,
  restFinishedNotified: false,

  start: () => {
    clearTimerInterval(get().intervalId);

    const intervalId = setInterval(() => get().tick(), 1000);

    set({
      elapsedSeconds: 0,
      isRunning: true,
      startTime: Date.now(),
      intervalId,
    });

    syncVisibilityListener(set, get);
  },

  startFrom: (startedAt) => {
    clearTimerInterval(get().intervalId);

    const startTime = new Date(startedAt).getTime();
    const intervalId = setInterval(() => get().tick(), 1000);

    set({
      elapsedSeconds: Math.max(0, Math.floor((Date.now() - startTime) / 1000)),
      isRunning: true,
      startTime,
      intervalId,
    });

    syncVisibilityListener(set, get);
  },

  pause: () => {
    const { intervalId, startTime } = get();

    clearTimerInterval(intervalId);

    set({
      elapsedSeconds: startTime ? Math.floor((Date.now() - startTime) / 1000) : get().elapsedSeconds,
      isRunning: false,
      startTime: null,
      intervalId: null,
    });

    syncVisibilityListener(set, get);
  },

  resume: () => {
    const { elapsedSeconds, intervalId } = get();

    clearTimerInterval(intervalId);

    const nextIntervalId = setInterval(() => get().tick(), 1000);

    set({
      isRunning: true,
      startTime: Date.now() - elapsedSeconds * 1000,
      intervalId: nextIntervalId,
    });

    syncVisibilityListener(set, get);
  },

  reset: () => {
    clearTimerInterval(get().intervalId);
    clearRestInterval();
    persistRestEndAt(null);
    removeVisibilityListener();

    set({
      elapsedSeconds: 0,
      isRunning: false,
      startTime: null,
      intervalId: null,
      restEndAt: null,
      restRemainingSec: null,
      restFinishedNotified: false,
    });
  },

  tick: () => {
    const { startTime } = get();

    if (!startTime) {
      return;
    }

    set({ elapsedSeconds: Math.floor((Date.now() - startTime) / 1000) });
  },

  startRest: (targetSec) => {
    const endAt = Date.now() + Math.max(0, targetSec) * 1000;

    persistRestEndAt(endAt);

    set({
      restEndAt: endAt,
      restRemainingSec: Math.max(0, Math.ceil(targetSec)),
      restFinishedNotified: false,
    });

    ensureRestInterval(set, get);
    ensureVisibilityListener(set, get);
  },

  adjustRest: (deltaSec) => {
    const now = Date.now();
    const base = get().restEndAt ?? now;
    const nextEndAt = Math.max(now, base + deltaSec * 1000);
    const remaining = Math.max(0, Math.ceil((nextEndAt - now) / 1000));

    persistRestEndAt(nextEndAt);

    set({
      restEndAt: nextEndAt,
      restRemainingSec: remaining,
      restFinishedNotified: false,
    });

    ensureRestInterval(set, get);
    ensureVisibilityListener(set, get);
  },

  clearRest: () => {
    clearRestInterval();
    persistRestEndAt(null);

    set({
      restEndAt: null,
      restRemainingSec: null,
      restFinishedNotified: false,
    });

    syncVisibilityListener(set, get);
  },

  hydrateRest: () => {
    const stored = readRestEndAt();
    const now = Date.now();

    if (stored != null && Number.isFinite(stored) && stored > now) {
      set({
        restEndAt: stored,
        restRemainingSec: Math.ceil((stored - now) / 1000),
        restFinishedNotified: false,
      });

      ensureRestInterval(set, get);
      ensureVisibilityListener(set, get);
    } else {
      persistRestEndAt(null);
    }
  },
}));

export type { TimerState };
