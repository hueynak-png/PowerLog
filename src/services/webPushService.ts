/**
 * PowerLog — Web Push client service.
 *
 * Web-only: every exported function is a safe no-op (or returns a safe
 * fallback) when running on native / SSR.
 */

import { Platform } from 'react-native';

import { getDatabase } from '@/src/db/database';
import { subscribeToDatabasePersisted } from '@/src/db/persistenceEvents';
import type { PowerLogDatabase as DatabaseAdapter } from '@/src/db/types';
import i18n from '@/src/i18n';
import { formatLocalDate } from '@/src/lib/date';
import {
  getScopedLocalStorageItem,
  setScopedLocalStorageItem,
} from '@/src/lib/storageNamespace';
import { getNutritionByDateRange } from '@/src/repositories/nutritionRepository';
import { getScheduledProgramDaysByDate } from '@/src/repositories/programRepository';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PushPreferences {
  enabled: boolean;
  timezone: string;
  locale: 'zh-CN' | 'en';
  nutritionMorningEnabled: boolean;
  nutritionMorningTime: string;
  nutritionNoonEnabled: boolean;
  nutritionNoonTime: string;
  nutritionEveningEnabled: boolean;
  nutritionEveningTime: string;
  nutritionBedtimeEnabled: boolean;
  nutritionBedtimeTime: string;
  workoutReminderEnabled: boolean;
  workoutReminderTime: string;
  workoutReminderOnlyPlanned: boolean;
  restTimerEnabled: boolean;
  updatedAt?: string;
}

export interface ActiveRestTimerInfo {
  id: string;
  sessionId: string | null;
  fireAtMs: number;
  title: string;
  body: string;
  url: string;
}

export interface PushConfigData {
  configured: boolean;
  vapidPublicKey: string | null;
  subscriptionCount: number;
  preferences: PushPreferences;
  activeRestTimer: ActiveRestTimerInfo | null;
}

export interface WebPushEnvironment {
  isWeb: boolean;
  supported: boolean;
  isIos: boolean;
  isAndroid: boolean;
  isStandalone: boolean;
  needsIosHomeScreenInstall: boolean;
  permission: 'default' | 'granted' | 'denied' | 'unsupported';
  platform: 'ios-pwa' | 'android-pwa' | 'android-web' | 'desktop-web' | 'web';
}

export interface SubscribeWebPushResult {
  ok: boolean;
  subscriptionCount?: number;
  preferences?: PushPreferences;
  error?: string;
  code?: 'unsupported' | 'ios_install_required' | 'permission_denied' | 'server_unconfigured' | 'failed';
}

export interface PushTestResult {
  sent: number;
  failed: number;
  removed: number;
  errors: string[];
}

export interface RestTimerPushRequest {
  fireAtMs: number;
  title: string;
  body: string;
  url?: string;
  sessionId?: string;
  tag?: string;
}

export interface PushReminderContext {
  timezone: string;
  locale: 'zh-CN' | 'en';
  upcomingTrainingDays: Array<{
    date: string;
    title: string;
    programName?: string;
    weekNumber?: number;
    exerciseCount?: number;
    completed?: boolean;
  }>;
  completedWorkoutDates: string[];
  nutritionLoggedDates: Record<
    string,
    { itemCount: number; totalCalories?: number; updatedAt?: string }
  >;
}

// ---------------------------------------------------------------------------
// Local storage keys
// ---------------------------------------------------------------------------

export const PUSH_ACTIVE_KEY = 'ironbase-web-push-active-v1';
export const PUSH_REST_ENABLED_KEY = 'ironbase-web-push-rest-enabled-v1';
export const PUSH_CONTEXT_HASH_KEY = 'ironbase-web-push-context-hash-v1';

// ---------------------------------------------------------------------------
// Internal constants & helpers
// ---------------------------------------------------------------------------

const PUSH_API_TIMEOUT_MS = 10_000;
const PUSH_CONTEXT_SYNC_DEBOUNCE_MS = 5_000;
const PUSH_CONTEXT_SYNC_INITIAL_DELAY_MS = 1_500;

const isWebRuntime = (): boolean =>
  Platform.OS === 'web' && typeof window !== 'undefined';

const toErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error.length > 0) return error;
  return 'Unknown error';
};

const fetchWithTimeout = async (
  url: string,
  init: RequestInit = {},
  timeoutMs: number = PUSH_API_TIMEOUT_MS,
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      credentials: 'include',
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
};

const hashString = (value: string): string => {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
  }
  return `${value.length}:${(hash >>> 0).toString(36)}`;
};

const sameApplicationServerKey = (
  existing: ArrayBuffer | null | undefined,
  expected: Uint8Array,
): boolean => {
  if (!existing) return false;
  try {
    const existingBytes = new Uint8Array(existing);
    if (existingBytes.length !== expected.length) return false;
    for (let i = 0; i < expected.length; i += 1) {
      if (existingBytes[i] !== expected[i]) return false;
    }
    return true;
  } catch {
    return false;
  }
};

// ---------------------------------------------------------------------------
// Environment helpers
// ---------------------------------------------------------------------------

export const detectBrowserTimezone = (): string => {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof timeZone === 'string' && timeZone.trim().length > 0) {
      return timeZone;
    }
  } catch {
    // Ignore — fall through to the default timezone.
  }
  return 'Asia/Shanghai';
};

export const detectAppLocale = (): 'zh-CN' | 'en' => {
  let language = '';
  try {
    language = typeof i18n.language === 'string' ? i18n.language : '';
  } catch {
    language = '';
  }
  return language.toLowerCase().startsWith('en') ? 'en' : 'zh-CN';
};

export const getWebPushEnvironment = (): WebPushEnvironment => {
  const isWeb =
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined';

  if (!isWeb) {
    return {
      isWeb: false,
      supported: false,
      isIos: false,
      isAndroid: false,
      isStandalone: false,
      needsIosHomeScreenInstall: false,
      permission: 'unsupported',
      platform: 'web',
    };
  }

  const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  const platformString =
    typeof (navigator as { platform?: string }).platform === 'string'
      ? ((navigator as { platform?: string }).platform as string)
      : '';
  const maxTouchPoints =
    typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;

  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    ((/MacIntel|Macintosh/i.test(platformString) || /Macintosh/i.test(ua)) &&
      maxTouchPoints > 1);

  const isAndroid = /Android/i.test(ua);

  let isStandalone = false;
  try {
    const matchesDisplayMode =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)')?.matches === true;
    const iosStandalone =
      (navigator as { standalone?: boolean }).standalone === true;
    isStandalone = matchesDisplayMode || iosStandalone;
  } catch {
    isStandalone = false;
  }

  const supported =
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  const permission: WebPushEnvironment['permission'] =
    'Notification' in window ? Notification.permission : 'unsupported';

  let platform: WebPushEnvironment['platform'];
  if (isIos) {
    platform = isStandalone ? 'ios-pwa' : 'web';
  } else if (isAndroid) {
    platform = isStandalone ? 'android-pwa' : 'android-web';
  } else {
    platform = 'desktop-web';
  }

  return {
    isWeb: true,
    supported,
    isIos,
    isAndroid,
    isStandalone,
    needsIosHomeScreenInstall: isIos && !isStandalone,
    permission,
    platform,
  };
};

export const urlBase64ToUint8Array = (base64String: string): Uint8Array => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const normalized = (base64String + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = atob(normalized);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
};

// ---------------------------------------------------------------------------
// Service worker / subscription helpers
// ---------------------------------------------------------------------------

const waitForServiceWorkerReady = async (
  timeoutMs: number = PUSH_API_TIMEOUT_MS,
): Promise<void> => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race<void>([
      navigator.serviceWorker.ready.then(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => resolve(), timeoutMs);
      }),
    ]);
  } catch {
    // Ignore — the caller continues with a best-effort registration.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const ensureServiceWorkerRegistration = async (): Promise<ServiceWorkerRegistration | null> => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing =
      (await navigator.serviceWorker.getRegistration('/sw.js')) ??
      (await navigator.serviceWorker.getRegistration());
    const registration =
      existing ?? (await navigator.serviceWorker.register('/sw.js'));
    if (!registration) return null;
    await waitForServiceWorkerReady();
    return registration;
  } catch {
    return null;
  }
};

export const getCurrentBrowserSubscription = async (): Promise<PushSubscription | null> => {
  if (
    Platform.OS !== 'web' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return null;
  }
  try {
    const registration =
      (await navigator.serviceWorker.getRegistration('/sw.js')) ??
      (await navigator.serviceWorker.getRegistration());
    if (!registration) return null;
    const subscription = await registration.pushManager.getSubscription();
    return subscription ?? null;
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// Same-origin API helpers
// ---------------------------------------------------------------------------

const unwrapApiData = <T>(raw: unknown): T | null => {
  if (!raw || typeof raw !== 'object') return null;
  if ('data' in raw && (raw as { data?: unknown }).data !== undefined) {
    return (raw as { data: T }).data;
  }
  return raw as T;
};

export const fetchPushConfig = async (): Promise<PushConfigData | null> => {
  if (!isWebRuntime()) return null;
  try {
    const res = await fetchWithTimeout('/api/push/config', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const raw = await res.json();
    const data = unwrapApiData<PushConfigData>(raw);
    if (!data || typeof data !== 'object' || typeof data.configured !== 'boolean') {
      return null;
    }

    const preferences = data.preferences;
    if (preferences && typeof preferences === 'object') {
      const restTimerEnabled = Boolean(
        preferences.enabled && preferences.restTimerEnabled,
      );
      setScopedLocalStorageItem(
        PUSH_REST_ENABLED_KEY,
        restTimerEnabled ? '1' : '0',
      );
    }

    return data;
  } catch {
    return null;
  }
};

export const subscribeDeviceToWebPush = async (): Promise<SubscribeWebPushResult> => {
  const env = getWebPushEnvironment();
  if (!env.isWeb) return { ok: false, code: 'unsupported' };
  if (env.needsIosHomeScreenInstall) return { ok: false, code: 'ios_install_required' };
  if (!env.supported) return { ok: false, code: 'unsupported' };

  // Ask for permission FIRST, directly inside the user gesture, before any
  // network round-trip. iOS Safari is very strict about this.
  try {
    if (Notification.permission !== 'granted') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        return { ok: false, code: 'permission_denied' };
      }
    }
  } catch {
    return { ok: false, code: 'permission_denied' };
  }

  const config = await fetchPushConfig();
  if (!config || !config.configured || !config.vapidPublicKey) {
    return { ok: false, code: 'server_unconfigured' };
  }

  try {
    const registration = await ensureServiceWorkerRegistration();
    if (!registration) {
      return { ok: false, code: 'failed', error: 'Service worker registration failed' };
    }

    const applicationServerKey = urlBase64ToUint8Array(config.vapidPublicKey);

    const existing = await registration.pushManager.getSubscription();
    const keyMatches = sameApplicationServerKey(
      existing?.options?.applicationServerKey ?? null,
      applicationServerKey,
    );

    if (existing && !keyMatches) {
      try {
        await existing.unsubscribe();
      } catch {
        // Best-effort — subscribe() below still replaces the endpoint.
      }
    }

    const subscription =
      existing && keyMatches
        ? existing
        : await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: applicationServerKey as BufferSource,
          });

    const json = subscription.toJSON();
    const endpoint = json.endpoint ?? subscription.endpoint;
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;

    if (!endpoint || !p256dh || !auth) {
      return { ok: false, code: 'failed', error: 'Incomplete push subscription' };
    }

    const res = await fetchWithTimeout('/api/push/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint,
        keys: { p256dh, auth },
        platform: env.platform,
        userAgent: typeof navigator.userAgent === 'string'
          ? navigator.userAgent.slice(0, 512)
          : '',
        timezone: detectBrowserTimezone(),
        locale: detectAppLocale(),
      }),
    });

    if (!res.ok) {
      return {
        ok: false,
        code: 'failed',
        error: `Subscription request failed (${res.status})`,
      };
    }

    const raw = await res.json().catch(() => ({}));
    const data =
      unwrapApiData<{
        subscriptionCount?: number;
        preferences?: PushPreferences;
      }>(raw) ?? {};

    setScopedLocalStorageItem(PUSH_ACTIVE_KEY, '1');

    const preferences = data.preferences ?? config.preferences;
    if (preferences) {
      setScopedLocalStorageItem(
        PUSH_REST_ENABLED_KEY,
        preferences.enabled && preferences.restTimerEnabled ? '1' : '0',
      );
    }

    // Best-effort: push the reminder context to the server right away so the
    // backend has upcoming training days and recent nutrition status.
    void syncPushReminderContextFromDb(true).catch(() => undefined);

    const result: SubscribeWebPushResult = { ok: true };
    if (typeof data.subscriptionCount === 'number') {
      result.subscriptionCount = data.subscriptionCount;
    }
    if (preferences) {
      result.preferences = preferences;
    }
    return result;
  } catch (error) {
    return { ok: false, code: 'failed', error: toErrorMessage(error) };
  }
};

export const unsubscribeDeviceFromWebPush = async (): Promise<{
  ok: boolean;
  subscriptionCount?: number;
  error?: string;
}> => {
  if (Platform.OS !== 'web') {
    return { ok: false, error: 'unsupported' };
  }

  const subscription = await getCurrentBrowserSubscription();
  const endpoint = subscription?.endpoint ?? null;

  if (subscription) {
    try {
      await subscription.unsubscribe();
    } catch {
      // Best-effort — the server-side delete below still runs.
    }
  }

  // Mark the device as explicitly unsubscribed so we stop sending
  // /rest-timer requests and never upload personal context again.
  setScopedLocalStorageItem(PUSH_ACTIVE_KEY, '0');

  if (!endpoint) {
    return { ok: true };
  }

  try {
    const res = await fetchWithTimeout('/api/push/subscriptions', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    });
    if (!res.ok) {
      return { ok: false, error: `Request failed (${res.status})` };
    }
    const raw = await res.json().catch(() => ({}));
    const data =
      unwrapApiData<{
        subscriptionCount?: number;
      }>(raw) ?? {};
    const result: { ok: boolean; subscriptionCount?: number } = { ok: true };
    if (typeof data.subscriptionCount === 'number') {
      result.subscriptionCount = data.subscriptionCount;
    }
    return result;
  } catch (error) {
    return { ok: false, error: toErrorMessage(error) };
  }
};

export const savePushPreferences = async (
  updates: Partial<PushPreferences>,
): Promise<PushPreferences> => {
  if (Platform.OS !== 'web') {
    throw new Error('Web Push is only available on web');
  }

  const res = await fetchWithTimeout('/api/push/preferences', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });

  if (!res.ok) {
    throw new Error(`Failed to save push preferences (${res.status})`);
  }

  const raw = await res.json().catch(() => ({}));
  const unwrapped = unwrapApiData<{ preferences?: PushPreferences } | PushPreferences>(raw);
  const preferences =
    unwrapped && typeof unwrapped === 'object' && 'preferences' in unwrapped && unwrapped.preferences
      ? unwrapped.preferences
      : (unwrapped as PushPreferences | null);

  if (!preferences || typeof preferences !== 'object') {
    throw new Error('Invalid push preferences response');
  }

  setScopedLocalStorageItem(
    PUSH_REST_ENABLED_KEY,
    preferences.enabled && preferences.restTimerEnabled ? '1' : '0',
  );

  return preferences;
};

export const sendTestWebPush = async (): Promise<PushTestResult> => {
  if (Platform.OS !== 'web') {
    return {
      sent: 0,
      failed: 0,
      removed: 0,
      errors: ['Web Push is only available on web'],
    };
  }

  const res = await fetchWithTimeout('/api/push/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });

  if (!res.ok) {
    throw new Error(`Failed to send test notification (${res.status})`);
  }

  const raw = await res.json().catch(() => ({}));
  const data = unwrapApiData<Partial<PushTestResult>>(raw) ?? {};
  return {
    sent: typeof data.sent === 'number' ? data.sent : 0,
    failed: typeof data.failed === 'number' ? data.failed : 0,
    removed: typeof data.removed === 'number' ? data.removed : 0,
    errors: Array.isArray(data.errors)
      ? data.errors.filter((item): item is string => typeof item === 'string')
      : [],
  };
};

// ---------------------------------------------------------------------------
// Rest timer server sync
// ---------------------------------------------------------------------------

export const isRestTimerPushLikelyActive = (): boolean => {
  if (Platform.OS !== 'web') return false;

  const storedActive = getScopedLocalStorageItem(PUSH_ACTIVE_KEY);
  // Explicitly unsubscribed on this device — never hit the server again.
  if (storedActive === '0') return false;

  const activeFlag = storedActive === '1';
  const permissionGranted =
    typeof Notification !== 'undefined' && Notification.permission === 'granted';

  if (!activeFlag && !permissionGranted) return false;

  return getScopedLocalStorageItem(PUSH_REST_ENABLED_KEY) !== '0';
};

export const scheduleServerRestTimerPush = async (
  request: RestTimerPushRequest,
): Promise<boolean> => {
  if (!isRestTimerPushLikelyActive()) return false;

  try {
    const res = await fetchWithTimeout('/api/push/rest-timer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fireAtMs: Math.round(request.fireAtMs),
        title: request.title,
        body: request.body,
        url: request.url ?? '/',
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.tag ? { tag: request.tag } : {}),
      }),
    });
    return res.ok;
  } catch {
    // Never disrupt the workout UI because of a push network failure.
    return false;
  }
};

export const cancelServerRestTimerPush = async (): Promise<void> => {
  if (!isRestTimerPushLikelyActive()) return;

  try {
    await fetch('/api/push/rest-timer', {
      method: 'DELETE',
      credentials: 'include',
      keepalive: true,
    });
  } catch {
    // Best-effort only.
  }
};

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
  if (Platform.OS !== 'web') return null;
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
  if (Platform.OS !== 'web') return;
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
  if (Platform.OS !== 'web') return;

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
  if (Platform.OS !== 'web') return;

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

// ---------------------------------------------------------------------------
// Lightweight Reminder Context Auto-Sync
// ---------------------------------------------------------------------------

export const buildPushReminderContext = async (
  db: DatabaseAdapter,
  baseDate: Date = new Date(),
): Promise<PushReminderContext> => {
  const timezone = detectBrowserTimezone();
  const locale = detectAppLocale();

  const baseYear = baseDate.getFullYear();
  const baseMonth = baseDate.getMonth();
  const baseDay = baseDate.getDate();

  // Next 14 days (including today) of scheduled program days.
  const upcomingTrainingDays: PushReminderContext['upcomingTrainingDays'] = [];
  for (let offset = 0; offset < 14; offset += 1) {
    const date = new Date(baseYear, baseMonth, baseDay + offset);
    const dateStr = formatLocalDate(date);
    let scheduledDays: Awaited<ReturnType<typeof getScheduledProgramDaysByDate>> = [];
    try {
      scheduledDays = await getScheduledProgramDaysByDate(db, dateStr);
    } catch {
      scheduledDays = [];
    }
    for (const programDay of scheduledDays) {
      upcomingTrainingDays.push({
        date: dateStr,
        title: programDay.title,
        programName: programDay.programName,
        weekNumber: programDay.weekNumber,
        exerciseCount: programDay.exerciseCount,
        completed: false,
      });
    }
  }

  // Completed workout sessions from the last 14 days (deduped by local date).
  const completedWorkoutDates: string[] = [];
  try {
    const rows = await db.getAllAsync<{ started_at: string; ended_at: string | null }>(
      'SELECT started_at, ended_at FROM workout_sessions WHERE ended_at IS NOT NULL AND duration_seconds > 0 ORDER BY ended_at DESC LIMIT 20',
    );
    const cutoff = new Date(baseYear, baseMonth, baseDay - 13);
    const seen = new Set<string>();
    for (const row of rows) {
      const raw = row.ended_at || row.started_at;
      if (!raw) continue;
      const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)
        ? `${raw.replace(' ', 'T')}Z`
        : raw;
      const parsed = new Date(normalized);
      if (Number.isNaN(parsed.getTime())) continue;
      if (parsed.getTime() < cutoff.getTime()) continue;
      const dateKey = formatLocalDate(parsed);
      if (seen.has(dateKey)) continue;
      seen.add(dateKey);
      completedWorkoutDates.push(dateKey);
    }
  } catch {
    // Ignore — legacy DBs may lack the workout_sessions table.
  }

  // Nutrition logged for yesterday / today.
  const nutritionLoggedDates: PushReminderContext['nutritionLoggedDates'] = {};
  try {
    const yesterdayStr = formatLocalDate(new Date(baseYear, baseMonth, baseDay - 1));
    const todayStr = formatLocalDate(new Date(baseYear, baseMonth, baseDay));
    const entries = await getNutritionByDateRange(db, yesterdayStr, todayStr);
    for (const entry of entries) {
      const itemCount = entry.foodItems?.length ?? (entry.totalCalories ? 1 : 0);
      const record: { itemCount: number; totalCalories?: number; updatedAt?: string } = {
        itemCount,
      };
      if (typeof entry.totalCalories === 'number') {
        record.totalCalories = entry.totalCalories;
      }
      if (typeof entry.updatedAt === 'string') {
        record.updatedAt = entry.updatedAt;
      }
      nutritionLoggedDates[entry.date] = record;
    }
  } catch {
    // Ignore — nutrition is optional context.
  }

  return {
    timezone,
    locale,
    upcomingTrainingDays: upcomingTrainingDays.slice(0, 31),
    completedWorkoutDates: completedWorkoutDates.slice(0, 60),
    nutritionLoggedDates,
  };
};

export const syncPushReminderContext = async (
  db: DatabaseAdapter,
  force = false,
): Promise<boolean> => {
  if (Platform.OS !== 'web') return false;

  if (!force) {
    // Privacy: personal training/nutrition context may only be uploaded while
    // this device actually holds an active push subscription. Notification
    // permission alone is NOT enough — the user may never have subscribed
    // (or may have explicitly unsubscribed).
    const storedActive = getScopedLocalStorageItem(PUSH_ACTIVE_KEY);
    if (storedActive !== '1') {
      if (storedActive === '0') return false;
      const activeSub = await getCurrentBrowserSubscription();
      if (activeSub === null) return false;
      setScopedLocalStorageItem(PUSH_ACTIVE_KEY, '1');
    }
  }

  try {
    const context = await buildPushReminderContext(db);
    const fingerprint = hashString(JSON.stringify(context));

    if (!force && getScopedLocalStorageItem(PUSH_CONTEXT_HASH_KEY) === fingerprint) {
      return false;
    }

    const res = await fetchWithTimeout('/api/push/context', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(context),
    });

    if (!res.ok) return false;

    setScopedLocalStorageItem(PUSH_CONTEXT_HASH_KEY, fingerprint);
    return true;
  } catch {
    return false;
  }
};

export const syncPushReminderContextFromDb = async (
  force = false,
): Promise<boolean> => {
  if (Platform.OS !== 'web') return false;

  try {
    const db = (await getDatabase()) as unknown as DatabaseAdapter | null;
    if (!db || typeof db.getAllAsync !== 'function') return false;
    return await syncPushReminderContext(db, force);
  } catch {
    return false;
  }
};

let disposePushContextSync: (() => void) | null = null;

export const initializePushContextSync = (): (() => void) => {
  if (Platform.OS !== 'web' || typeof window === 'undefined') {
    return () => undefined;
  }

  if (disposePushContextSync) return disposePushContextSync;

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let initialTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;

  const scheduleSync = (): void => {
    if (cancelled) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      if (cancelled) return;
      void syncPushReminderContextFromDb(false);
    }, PUSH_CONTEXT_SYNC_DEBOUNCE_MS);
  };

  const unsubscribePersistence = subscribeToDatabasePersisted(scheduleSync);

  // Initial check — delayed slightly so DB initialization can finish first.
  initialTimer = setTimeout(() => {
    initialTimer = undefined;
    if (cancelled) return;
    void (async () => {
      try {
        const permissionGranted =
          typeof Notification !== 'undefined' && Notification.permission === 'granted';
        if (permissionGranted) {
          await fetchPushConfig();
        }
        await syncPushReminderContextFromDb(false);
      } catch {
        // Ignore — background sync is best-effort.
      }
    })();
  }, PUSH_CONTEXT_SYNC_INITIAL_DELAY_MS);

  const onOnline = (): void => {
    if (cancelled) return;
    void syncPushReminderContextFromDb(false);
  };
  window.addEventListener('online', onOnline);

  const cleanup = (): void => {
    cancelled = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (initialTimer) clearTimeout(initialTimer);
    debounceTimer = undefined;
    initialTimer = undefined;
    unsubscribePersistence();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
    }
    if (disposePushContextSync === cleanup) {
      disposePushContextSync = null;
    }
  };

  disposePushContextSync = cleanup;
  return cleanup;
};
