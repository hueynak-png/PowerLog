import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform, Text } from 'react-native';

import i18n from '@/src/i18n';
import { useAuthStore } from '@/src/stores/useAuthStore';

let WebAccessGate: typeof import('./WebAccessGate').WebAccessGate;
let clearCachedAccessSession: typeof import('./WebAccessGate').clearCachedAccessSession;
let getReauthTargetUrl: typeof import('./WebAccessGate').getReauthTargetUrl;

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

const createMockStorage = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => { store.set(key, String(value)); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => { store.clear(); },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; },
  };
};

describe('WebAccessGate (Cloudflare Access)', () => {
  const originalFetch = global.fetch;
  const originalPlatformOS = Platform.OS;
  const originalWindow = (globalThis as { window?: unknown }).window;

  let storageMock: ReturnType<typeof createMockStorage>;
  let windowListeners: Map<string, Set<() => void>>;

  beforeAll(async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    await i18n.changeLanguage('zh-CN');
    const mod = require('./WebAccessGate') as typeof import('./WebAccessGate');
    WebAccessGate = mod.WebAccessGate;
    clearCachedAccessSession = mod.clearCachedAccessSession;
    getReauthTargetUrl = mod.getReauthTargetUrl;
  });

  beforeEach(() => {
    storageMock = createMockStorage();
    windowListeners = new Map();
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        ...(typeof originalWindow === 'object' && originalWindow ? originalWindow : {}),
        localStorage: storageMock,
        addEventListener: jest.fn((event: string, listener: () => void) => {
          const set = windowListeners.get(event) ?? new Set();
          set.add(listener);
          windowListeners.set(event, set);
        }),
        removeEventListener: jest.fn((event: string, listener: () => void) => {
          windowListeners.get(event)?.delete(listener);
        }),
      },
    });
    clearCachedAccessSession();
    useAuthStore.getState().clearAuthSession();
  });

  afterEach(() => {
    clearCachedAccessSession();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
  });

  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
    global.fetch = originalFetch;
  });

  it('mounts protected children immediately when Cloudflare Access session is valid', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({
        authenticated: true,
        userId: 'user-colleague-1',
        email: 'colleague@example.com',
        role: 'member',
        authMode: 'cloudflare-access',
      }),
    );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    await waitFor(() => expect(screen.getByText('Unlocked application')).toBeTruthy());
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      userId: 'user-colleague-1',
      email: 'colleague@example.com',
      role: 'member',
    });
  });

  it('shows one-click Cloudflare login without password input when unauthenticated', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({
        authenticated: false,
        authMode: 'cloudflare-access',
        reason: 'missing_token',
      }),
    );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    await waitFor(() => {
      expect(screen.getByText('请使用已授权的邮箱通过 Cloudflare Access 登录。')).toBeTruthy();
      expect(screen.getByRole('button', { name: '使用 Cloudflare 一键登录' })).toBeTruthy();
    });
    expect(screen.queryByText(/hueynak@gmail\.com/)).toBeNull();
    expect(screen.queryByLabelText('访问密码')).toBeNull();
  });

  it('prompts to switch Cloudflare account when signed in with an unauthorized email', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({
        authenticated: false,
        authMode: 'cloudflare-access',
        reason: 'forbidden_email',
      }),
    );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    await waitFor(() => {
      expect(screen.getByText('当前登录账号暂无访问权限，请切换已授权账号或联系管理员开通。')).toBeTruthy();
      expect(screen.getByRole('button', { name: '切换 Cloudflare 账号' })).toBeTruthy();
    });
    expect(screen.queryByText(/hueynak@gmail\.com/)).toBeNull();
  });

  it('shows a concise error on 500 and unlocks when re-check succeeds', async () => {
    global.fetch = jest.fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'internal details' }, 500))
      .mockResolvedValueOnce(jsonResponse({ authenticated: true, email: 'hueynak@gmail.com' }));

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    await waitFor(() => {
      expect(screen.getByText('暂时无法验证 Cloudflare 登录状态，请稍后重试。')).toBeTruthy();
    });

    fireEvent.press(screen.getByRole('button', { name: '重新检查' }));

    await waitFor(() => expect(screen.getByText('Unlocked application')).toBeTruthy());
  });

  it('unlocks with cached session on network failure, shows offline banner, and auto-reverifies on online event', async () => {
    storageMock.setItem(
      'ironbase:cached-access-session:v1',
      JSON.stringify({
        userId: 'cached-user-1',
        email: 'cached@example.com',
        role: 'owner',
        verifiedAt: Date.now(),
      }),
    );

    global.fetch = jest.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: true,
          userId: 'cached-user-1',
          email: 'cached@example.com',
          role: 'owner',
        }),
      );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    await waitFor(() => {
      expect(screen.getByText('Unlocked application')).toBeTruthy();
      expect(screen.getByTestId('offline-access-banner')).toBeTruthy();
      expect(screen.getByText('离线模式 · 使用本地数据')).toBeTruthy();
      expect(screen.getByRole('button', { name: '重新验证' })).toBeTruthy();
    });

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      isOfflineSession: true,
      userId: 'cached-user-1',
      email: 'cached@example.com',
      role: 'owner',
    });

    const onlineHandlers = Array.from(windowListeners.get('online') ?? []);
    expect(onlineHandlers.length).toBeGreaterThan(0);

    await act(async () => {
      onlineHandlers.forEach((handler) => handler());
    });

    await waitFor(() => {
      expect(screen.queryByTestId('offline-access-banner')).toBeNull();
      expect(screen.getByText('Unlocked application')).toBeTruthy();
    });

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      isOfflineSession: false,
      userId: 'cached-user-1',
      email: 'cached@example.com',
      role: 'owner',
    });
  });

  it('revokes offline access and locks back to gate if background re-verify returns forbidden_email', async () => {
    storageMock.setItem(
      'ironbase:cached-access-session:v1',
      JSON.stringify({
        userId: 'cached-user-2',
        email: 'revoked@example.com',
        role: 'member',
        verifiedAt: Date.now(),
      }),
    );

    global.fetch = jest.fn()
      .mockRejectedValueOnce(new TypeError('Network down'))
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: false,
          reason: 'forbidden_email',
        }),
      );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('offline-access-banner')).toBeTruthy();
      expect(screen.getByText('Unlocked application')).toBeTruthy();
    });

    const onlineHandlers = Array.from(windowListeners.get('online') ?? []);
    expect(onlineHandlers.length).toBeGreaterThan(0);

    await act(async () => {
      onlineHandlers.forEach((handler) => handler());
    });

    await waitFor(() => {
      expect(screen.queryByText('Unlocked application')).toBeNull();
      expect(screen.getByText('当前登录账号暂无访问权限，请切换已授权账号或联系管理员开通。')).toBeTruthy();
      expect(screen.getByRole('button', { name: '切换 Cloudflare 账号' })).toBeTruthy();
    });

    expect(storageMock.getItem('ironbase:cached-access-session:v1')).toBeNull();
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: false,
      isOfflineSession: false,
      userId: null,
    });
  });

  it('preserves deep-link path, query, and hash in getReauthTargetUrl', () => {
    expect(
      getReauthTargetUrl({
        pathname: '/workout/session',
        search: '?dayId=42&week=3',
        hash: '#set-2',
      }),
    ).toBe('/workout/session?dayId=42&week=3#set-2');

    expect(getReauthTargetUrl({ pathname: '', search: '', hash: '' })).toBe('/');
    expect(getReauthTargetUrl({ pathname: '//evil.example.com', search: '', hash: '' })).toBe('/');
    expect(getReauthTargetUrl(null)).toBe('/');
  });

  it('unlocks at 0ms from valid cached session (SWR) while background session check is still pending', async () => {
    storageMock.setItem(
      'ironbase:cached-access-session:v1',
      JSON.stringify({
        userId: 'swr-user-1',
        email: 'swr@example.com',
        role: 'owner',
        verifiedAt: Date.now(),
      }),
    );

    let resolveFetch!: (res: Response) => void;
    global.fetch = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    // Immediately unlocked on first frame before fetch settles, without offline banner
    expect(screen.getByText('Unlocked application')).toBeTruthy();
    expect(screen.queryByTestId('offline-access-banner')).toBeNull();
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      isOfflineSession: false,
      userId: 'swr-user-1',
      email: 'swr@example.com',
      role: 'owner',
    });

    // Background revalidation succeeds silently
    await act(async () => {
      resolveFetch(
        jsonResponse({
          authenticated: true,
          userId: 'swr-user-1',
          email: 'swr@example.com',
          role: 'owner',
        }),
      );
    });

    expect(screen.getByText('Unlocked application')).toBeTruthy();
    expect(screen.queryByTestId('offline-access-banner')).toBeNull();
  });

  it('locks back to login gate if silent SWR background verification returns HTTP 401', async () => {
    storageMock.setItem(
      'ironbase:cached-access-session:v1',
      JSON.stringify({
        userId: 'swr-user-expired',
        email: 'expired@example.com',
        role: 'member',
        verifiedAt: Date.now(),
      }),
    );

    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({ authenticated: false, reason: 'missing_token' }, 401),
    );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    // Initially unlocked via cache, then revoked when 401 arrives
    await waitFor(() => {
      expect(screen.queryByText('Unlocked application')).toBeNull();
      expect(screen.getByRole('button', { name: '使用 Cloudflare 一键登录' })).toBeTruthy();
    });

    expect(storageMock.getItem('ironbase:cached-access-session:v1')).toBeNull();
    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: false,
      userId: null,
    });
  });

  it('stays unlocked with offline banner if silent SWR background verification returns HTTP 503', async () => {
    storageMock.setItem(
      'ironbase:cached-access-session:v1',
      JSON.stringify({
        userId: 'swr-user-503',
        email: 'offline503@example.com',
        role: 'owner',
        verifiedAt: Date.now(),
      }),
    );

    global.fetch = jest.fn().mockResolvedValue(
      jsonResponse({ error: 'service unavailable' }, 503),
    );

    const screen = render(
      <WebAccessGate>
        <Text>Unlocked application</Text>
      </WebAccessGate>,
    );

    await waitFor(() => {
      expect(screen.getByText('Unlocked application')).toBeTruthy();
      expect(screen.getByTestId('offline-access-banner')).toBeTruthy();
    });

    expect(useAuthStore.getState()).toMatchObject({
      isAuthenticated: true,
      isOfflineSession: true,
      userId: 'swr-user-503',
    });
  });

  it('renders an SSR-identical neutral hydrating shell during first render before effects run', () => {
    // Spy on React.useEffect to inspect the pre-effect hydration render tree directly
    const useEffectSpy = jest.spyOn(require('react'), 'useEffect').mockImplementation(() => {});
    try {
      storageMock.setItem(
        'ironbase:cached-access-session:v1',
        JSON.stringify({
          userId: 'hydration-user',
          email: 'hydrate@example.com',
          role: 'owner',
          verifiedAt: Date.now(),
        }),
      );

      const withCache = render(
        <WebAccessGate>
          <Text>Unlocked application</Text>
        </WebAccessGate>,
      );

      // Before effects run (SSR & hydration pass), renders ONLY the neutral shell — no auth/locale/theme divergence
      expect(withCache.getByTestId('web-access-hydrating-shell')).toBeTruthy();
      expect(withCache.queryByText('Unlocked application')).toBeNull();
      expect(withCache.queryByText('IronBase')).toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
    } finally {
      useEffectSpy.mockRestore();
    }
  });
});
