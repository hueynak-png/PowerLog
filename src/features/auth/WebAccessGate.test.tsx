import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform, Text } from 'react-native';

import { useAuthStore } from '@/src/stores/useAuthStore';

let WebAccessGate: typeof import('./WebAccessGate').WebAccessGate;

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

describe('WebAccessGate (Cloudflare Access)', () => {
  const originalFetch = global.fetch;
  const originalPlatformOS = Platform.OS;

  beforeAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    WebAccessGate = require('./WebAccessGate').WebAccessGate;
  });

  beforeEach(() => {
    useAuthStore.getState().clearAuthSession();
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
});
