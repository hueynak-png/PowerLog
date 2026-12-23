import { useTimerStore } from './useTimerStore';

const STORAGE_KEY = 'powerlog-rest-end-at';
const BASE_TIME = 1_700_000_000_000;

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

let storageData: Record<string, string> = {};
let createdWindow = false;
let originalLocalStorageDescriptor: PropertyDescriptor | undefined;

const installLocalStorageStub = (): void => {
  storageData = {};

  const stub: StorageLike = {
    getItem: (key) =>
      Object.prototype.hasOwnProperty.call(storageData, key) ? storageData[key] : null,
    setItem: (key, value) => {
      storageData[key] = String(value);
    },
    removeItem: (key) => {
      delete storageData[key];
    },
  };

  const g = globalThis as any;

  if (typeof g.window === 'undefined') {
    g.window = { localStorage: stub };
    createdWindow = true;
    return;
  }

  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(g.window, 'localStorage');

  try {
    Object.defineProperty(g.window, 'localStorage', {
      configurable: true,
      writable: true,
      value: stub,
    });
  } catch {
    try {
      g.window.localStorage = stub;
    } catch {
      /* localStorage cannot be stubbed in this environment; use the existing one */
    }
  }
};

const restoreLocalStorageStub = (): void => {
  const g = globalThis as any;

  if (createdWindow) {
    delete g.window;
    createdWindow = false;
    originalLocalStorageDescriptor = undefined;
    storageData = {};
    return;
  }

  if (!g.window) {
    originalLocalStorageDescriptor = undefined;
    storageData = {};
    return;
  }

  if (originalLocalStorageDescriptor) {
    Object.defineProperty(g.window, 'localStorage', originalLocalStorageDescriptor);
  } else {
    try {
      delete g.window.localStorage;
    } catch {
      /* no-op */
    }
  }

  originalLocalStorageDescriptor = undefined;
  storageData = {};
};

const getStoredRestEndAt = (): string | null => {
  const g = globalThis as any;
  return g.window?.localStorage?.getItem(STORAGE_KEY) ?? null;
};

const setStoredRestEndAt = (value: string): void => {
  const g = globalThis as any;
  g.window.localStorage.setItem(STORAGE_KEY, value);
};

beforeEach(() => {
  installLocalStorageStub();
  try {
    (globalThis as any).window?.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    /* no-op */
  }

  jest.useFakeTimers();
  jest.setSystemTime(BASE_TIME);
});

afterEach(() => {
  useTimerStore.getState().reset();
  jest.useRealTimers();
  restoreLocalStorageStub();
});

describe('useTimerStore', () => {
  it('startRest starts a timestamp-based countdown, persists the end timestamp, and counts down accurately', () => {
    useTimerStore.getState().startRest(10);

    const initialState = useTimerStore.getState();
    expect(initialState.restEndAt).toBe(BASE_TIME + 10_000);
    expect(initialState.restRemainingSec).toBe(10);
    expect(initialState.restFinishedNotified).toBe(false);
    expect(getStoredRestEndAt()).toBe(String(BASE_TIME + 10_000));

    jest.advanceTimersByTime(3_000);

    let state = useTimerStore.getState();
    expect(state.restEndAt).toBe(BASE_TIME + 10_000);
    expect(state.restRemainingSec).toBe(7);

    jest.advanceTimersByTime(4_000);

    state = useTimerStore.getState();
    expect(state.restEndAt).toBe(BASE_TIME + 10_000);
    expect(state.restRemainingSec).toBe(3);
    expect(state.restFinishedNotified).toBe(false);
  });

  it('adjustRest adds and subtracts seconds and clamps at 0', () => {
    const { startRest, adjustRest } = useTimerStore.getState();

    startRest(30);
    expect(useTimerStore.getState().restEndAt).toBe(BASE_TIME + 30_000);
    expect(useTimerStore.getState().restRemainingSec).toBe(30);

    adjustRest(15);
    expect(useTimerStore.getState().restEndAt).toBe(BASE_TIME + 45_000);
    expect(useTimerStore.getState().restRemainingSec).toBe(45);
    expect(getStoredRestEndAt()).toBe(String(BASE_TIME + 45_000));

    adjustRest(-20);
    expect(useTimerStore.getState().restEndAt).toBe(BASE_TIME + 25_000);
    expect(useTimerStore.getState().restRemainingSec).toBe(25);

    adjustRest(-100);
    expect(useTimerStore.getState().restEndAt).toBe(BASE_TIME);
    expect(useTimerStore.getState().restRemainingSec).toBe(0);
    expect(getStoredRestEndAt()).toBe(String(BASE_TIME));
  });

  it('completing the rest countdown sets remaining to 0 and notifies exactly once', () => {
    let finishedTransitions = 0;
    let prevNotified = useTimerStore.getState().restFinishedNotified;

    const unsubscribe = useTimerStore.subscribe((state) => {
      if (!prevNotified && state.restFinishedNotified) {
        finishedTransitions += 1;
      }
      prevNotified = state.restFinishedNotified;
    });

    try {
      useTimerStore.getState().startRest(5);

      jest.advanceTimersByTime(6_000);

      let state = useTimerStore.getState();
      expect(state.restRemainingSec).toBe(0);
      expect(state.restFinishedNotified).toBe(true);
      expect(finishedTransitions).toBe(1);
      expect(getStoredRestEndAt()).toBeNull();

      jest.advanceTimersByTime(5_000);

      state = useTimerStore.getState();
      expect(state.restFinishedNotified).toBe(true);
      expect(finishedTransitions).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it('clearRest resets rest countdown state without stopping the running elapsed timer', () => {
    const { start, startRest, clearRest } = useTimerStore.getState();

    start();
    startRest(60);

    expect(useTimerStore.getState().isRunning).toBe(true);
    expect(useTimerStore.getState().restEndAt).toBe(BASE_TIME + 60_000);
    expect(getStoredRestEndAt()).toBe(String(BASE_TIME + 60_000));

    clearRest();

    let state = useTimerStore.getState();
    expect(state.restEndAt).toBeNull();
    expect(state.restRemainingSec).toBeNull();
    expect(state.restFinishedNotified).toBe(false);
    expect(getStoredRestEndAt()).toBeNull();

    expect(state.isRunning).toBe(true);
    expect(state.startTime).toBe(BASE_TIME);
    expect(state.intervalId).not.toBeNull();

    jest.advanceTimersByTime(3_000);

    state = useTimerStore.getState();
    expect(state.elapsedSeconds).toBe(3);
    expect(state.isRunning).toBe(true);
    expect(state.restRemainingSec).toBeNull();
  });

  it('reset clears both the elapsed workout timer and the rest countdown timer', () => {
    const { start, startRest, reset } = useTimerStore.getState();

    start();
    startRest(60);
    jest.advanceTimersByTime(2_000);
    expect(getStoredRestEndAt()).toBe(String(BASE_TIME + 60_000));

    reset();

    let state = useTimerStore.getState();
    expect(state.elapsedSeconds).toBe(0);
    expect(state.isRunning).toBe(false);
    expect(state.startTime).toBeNull();
    expect(state.intervalId).toBeNull();
    expect(state.restEndAt).toBeNull();
    expect(state.restRemainingSec).toBeNull();
    expect(state.restFinishedNotified).toBe(false);
    expect(getStoredRestEndAt()).toBeNull();

    jest.advanceTimersByTime(5_000);

    state = useTimerStore.getState();
    expect(state.elapsedSeconds).toBe(0);
    expect(state.restRemainingSec).toBeNull();
  });

  it('hydrateRest restores an unexpired countdown and clears an expired timestamp', () => {
    const futureEndAt = BASE_TIME + 12_000;
    setStoredRestEndAt(String(futureEndAt));

    useTimerStore.getState().hydrateRest();

    let state = useTimerStore.getState();
    expect(state.restEndAt).toBe(futureEndAt);
    expect(state.restRemainingSec).toBe(12);
    expect(state.restFinishedNotified).toBe(false);

    jest.advanceTimersByTime(2_000);
    expect(useTimerStore.getState().restRemainingSec).toBe(10);

    useTimerStore.getState().reset();
    expect(getStoredRestEndAt()).toBeNull();

    const expiredEndAt = BASE_TIME - 1_000;
    setStoredRestEndAt(String(expiredEndAt));

    useTimerStore.getState().hydrateRest();

    state = useTimerStore.getState();
    expect(state.restEndAt).toBeNull();
    expect(state.restRemainingSec).toBeNull();
    expect(state.restFinishedNotified).toBe(false);
    expect(getStoredRestEndAt()).toBeNull();
  });
});
