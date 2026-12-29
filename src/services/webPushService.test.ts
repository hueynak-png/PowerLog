import { Platform } from 'react-native';

import {
  fetchPushConfig,
  savePushPreferences,
  scheduleServerRestTimerPush,
  sendTestWebPush,
  type PushConfigData,
  type PushPreferences,
} from './webPushService';

jest.mock('../db/database', () => ({
  getDatabase: jest.fn(),
}));

jest.mock('../db/persistenceEvents', () => ({
  subscribeToDatabasePersisted: jest.fn(() => () => undefined),
}));

jest.mock('../i18n', () => ({
  __esModule: true,
  default: { language: 'en' },
}));

jest.mock('../lib/date', () => ({
  formatLocalDate: jest.fn(() => '2024-01-01'),
}));

jest.mock('../repositories/nutritionRepository', () => ({
  getNutritionByDateRange: jest.fn(async () => []),
}));

jest.mock('../repositories/programRepository', () => ({
  getScheduledProgramDaysByDate: jest.fn(async () => []),
}));

// ---------------------------------------------------------------------------
// Global / platform mocking helpers
// ---------------------------------------------------------------------------

const originalGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>();

const overrideGlobal = (key: string, value: unknown): void => {
  if (!originalGlobalDescriptors.has(key)) {
    originalGlobalDescriptors.set(
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    );
  }
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  });
};

const restoreGlobals = (): void => {
  originalGlobalDescriptors.forEach((descriptor, key) => {
    if (descriptor) {
      Object.defineProperty(globalThis, key, descriptor);
    } else {
      Reflect.deleteProperty(globalThis, key);
    }
  });
  originalGlobalDescriptors.clear();
};

const originalPlatformOSDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');

const setPlatformOS = (os: string): void => {
  Object.defineProperty(Platform, 'OS', {
    value: os,
    configurable: true,
    writable: true,
  });
};

const restorePlatformOS = (): void => {
  if (originalPlatformOSDescriptor) {
    Object.defineProperty(Platform, 'OS', originalPlatformOSDescriptor);
  } else {
    Reflect.deleteProperty(Platform, 'OS');
  }
};

// ---------------------------------------------------------------------------
// Test doubles
// ---------------------------------------------------------------------------

const createLocalStorageMock = () => {
  const store = new Map<string, string>();
  return {
    getItem: jest.fn((key: string) => store.get(key) ?? null),
    setItem: jest.fn((key: string, value: string) => {
      store.set(key, String(value));
    }),
    removeItem: jest.fn((key: string) => {
      store.delete(key);
    }),
    clear: jest.fn(() => {
      store.clear();
    }),
  };
};

type LocalStorageMock = ReturnType<typeof createLocalStorageMock>;

let localStorageMock: LocalStorageMock;
let fetchMock: jest.Mock;

const createFetchResponse = (
  body: unknown,
  { ok = true, status = 200 }: { ok?: boolean; status?: number } = {},
) => ({
  ok,
  status,
  json: jest.fn().mockResolvedValue(body),
});

const createPreferences = (
  overrides: Partial<PushPreferences> = {},
): PushPreferences => ({
  enabled: true,
  timezone: 'Asia/Shanghai',
  locale: 'en',
  nutritionMorningEnabled: true,
  nutritionMorningTime: '08:00',
  nutritionNoonEnabled: true,
  nutritionNoonTime: '12:00',
  nutritionEveningEnabled: true,
  nutritionEveningTime: '18:00',
  nutritionBedtimeEnabled: false,
  nutritionBedtimeTime: '22:00',
  workoutReminderEnabled: true,
  workoutReminderTime: '19:00',
  workoutReminderOnlyPlanned: false,
  restTimerEnabled: true,
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  setPlatformOS('web');

  localStorageMock = createLocalStorageMock();
  const notificationMock = { permission: 'granted' };
  const windowMock = {
    localStorage: localStorageMock,
    Notification: notificationMock,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };

  overrideGlobal('window', windowMock);
  overrideGlobal('localStorage', localStorageMock);
  overrideGlobal('Notification', notificationMock);

  fetchMock = jest.fn();
  overrideGlobal('fetch', fetchMock);
});

afterEach(() => {
  jest.clearAllMocks();
  restoreGlobals();
  restorePlatformOS();
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('webPushService API envelope contract', () => {
  it('fetchPushConfig unwraps { success, data } and returns PushConfigData with valid preferences', async () => {
    const preferences = createPreferences();
    const configData: PushConfigData = {
      configured: true,
      vapidPublicKey: 'Btest',
      subscriptionCount: 1,
      preferences,
      activeRestTimer: null,
    };
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({ success: true, data: configData }),
    );

    const result = await fetchPushConfig();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/push/config',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(result).toEqual(configData);
    expect(result?.preferences.restTimerEnabled).toBe(true);
    expect(result).not.toHaveProperty('success');
    expect(result).not.toHaveProperty('data');
  });

  it('fetchPushConfig returns null when the backend response is missing configured', async () => {
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({ success: true, data: { vapidPublicKey: 'Btest' } }),
    );

    await expect(fetchPushConfig()).resolves.toBeNull();
  });

  it('savePushPreferences unwraps { success, data } and returns the saved preferences', async () => {
    const savedPreferences = createPreferences();
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({ success: true, data: savedPreferences }),
    );

    const result = await savePushPreferences({ restTimerEnabled: true });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/push/preferences',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(result).toEqual(savedPreferences);
    expect(result).not.toHaveProperty('success');
    expect(result).not.toHaveProperty('data');
  });

  it('sendTestWebPush unwraps { success, data } and returns sent: 2', async () => {
    fetchMock.mockResolvedValueOnce(
      createFetchResponse({
        success: true,
        data: { sent: 2, failed: 0, removed: 0, errors: [] },
      }),
    );

    const result = await sendTestWebPush();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/push/test',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(result).toEqual({ sent: 2, failed: 0, removed: 0, errors: [] });
    expect(result.sent).toBe(2);
  });

  it('scheduleServerRestTimerPush omits absent sessionId/tag and includes them when provided', async () => {
    fetchMock.mockResolvedValue(
      createFetchResponse({ success: true, data: {} }),
    );

    await expect(
      scheduleServerRestTimerPush({
        fireAtMs: 1_700_000_000_000,
        title: 'Rest complete',
        body: 'Start your next set',
      }),
    ).resolves.toBe(true);

    await expect(
      scheduleServerRestTimerPush({
        fireAtMs: 1_700_000_000_000,
        title: 'Rest complete',
        body: 'Start your next set',
        sessionId: 'session-123',
        tag: 'rest-timer',
      }),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/push/rest-timer',
      expect.objectContaining({ method: 'POST' }),
    );

    const firstBody = JSON.parse(
      fetchMock.mock.calls[0][1].body as string,
    ) as Record<string, unknown>;
    expect(firstBody).not.toHaveProperty('sessionId');
    expect(firstBody).not.toHaveProperty('tag');

    const secondBody = JSON.parse(
      fetchMock.mock.calls[1][1].body as string,
    ) as Record<string, unknown>;
    expect(secondBody.sessionId).toBe('session-123');
    expect(secondBody.tag).toBe('rest-timer');
  });
});
