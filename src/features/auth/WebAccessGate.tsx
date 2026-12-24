import { useEffect, useState, type PropsWithChildren } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useAuthStore, type UserRole } from '@/src/stores/useAuthStore';

type SessionResponse = {
  authenticated?: boolean;
  userId?: string;
  email?: string;
  role?: UserRole;
  reason?: string;
  authMode?: string;
};

const isWeb = Platform.OS === 'web';

export function WebAccessGate({ children }: PropsWithChildren) {
  const [checkingSession, setCheckingSession] = useState(isWeb);
  const [authenticated, setAuthenticated] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const checkSession = async () => {
    setCheckingSession(true);
    setError(null);

    try {
      const response = await fetch('/api/auth/session', { credentials: 'include' });
      const body = await response.json().catch(() => ({})) as SessionResponse;

      if (response.ok && body.authenticated === true) {
        const normalizedEmail = typeof body.email === 'string' && body.email.trim()
          ? body.email.trim().toLowerCase()
          : null;
        const userId = typeof body.userId === 'string' && body.userId.trim()
          ? body.userId.trim()
          : (normalizedEmail ?? 'web-user');
        const role: UserRole = body.role === 'owner' ? 'owner' : 'member';

        useAuthStore.getState().setAuthSession({ userId, email: normalizedEmail, role });
        setAuthenticated(true);
        setReason(null);
        return;
      }

      useAuthStore.getState().clearAuthSession();
      setAuthenticated(false);
      setReason(body.reason ?? null);

      if (!response.ok) {
        setError('暂时无法验证 Cloudflare 登录状态，请稍后重试。');
      }
    } catch {
      useAuthStore.getState().clearAuthSession();
      setAuthenticated(false);
      setReason(null);
      setError('暂时无法验证 Cloudflare 登录状态，请稍后重试。');
    } finally {
      setCheckingSession(false);
    }
  };

  useEffect(() => {
    if (!isWeb) return;
    void checkSession();
  }, []);

  if (!isWeb) return <>{children}</>;
  if (authenticated) return <>{children}</>;

  const subtitle = checkingSession
    ? '正在验证 Cloudflare 登录状态…'
    : reason === 'forbidden_email'
      ? '当前登录账号暂无访问权限，请切换已授权账号或联系管理员开通。'
      : reason === 'not_configured'
        ? '服务端尚未配置 Cloudflare Access（CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD）。'
        : '请使用已授权的邮箱通过 Cloudflare Access 登录。';

  const primaryLabel = reason === 'forbidden_email'
    ? '切换 Cloudflare 账号'
    : '使用 Cloudflare 一键登录';

  const handlePrimaryPress = () => {
    if (reason === 'forbidden_email') {
      window.location.assign('/cdn-cgi/access/logout');
      return;
    }

    window.location.assign('/');
  };

  return (
    <View style={styles.page}>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>CLOUDFLARE ACCESS</Text>
        <Text style={styles.title}>IronBase</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
        {checkingSession ? <ActivityIndicator color="#f4b860" style={styles.spinner} /> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable
          accessibilityRole="button"
          disabled={checkingSession}
          onPress={handlePrimaryPress}
          style={({ pressed }) => [
            styles.button,
            checkingSession && styles.buttonDisabled,
            pressed && styles.buttonPressed,
          ]}
        >
          <Text style={styles.buttonText}>{primaryLabel}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={checkingSession}
          onPress={() => void checkSession()}
          style={({ pressed }) => [
            styles.secondaryButton,
            checkingSession && styles.buttonDisabled,
            pressed && styles.secondaryButtonPressed,
          ]}
        >
          <Text style={styles.secondaryButtonText}>重新检查</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    alignItems: 'center',
    backgroundColor: '#101113',
    flex: 1,
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: '#1b1d20',
    borderColor: '#35383d',
    borderRadius: 20,
    borderWidth: 1,
    maxWidth: 420,
    padding: 28,
    width: '100%',
  },
  eyebrow: {
    color: '#f4b860',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.5,
  },
  title: {
    color: '#f6f7f9',
    fontSize: 34,
    fontWeight: '800',
    marginTop: 8,
  },
  subtitle: {
    color: '#bec2c9',
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 20,
    marginTop: 8,
  },
  spinner: {
    alignSelf: 'flex-start',
    marginBottom: 8,
    marginTop: 4,
  },
  error: {
    color: '#ff8c8c',
    fontSize: 14,
    marginTop: 10,
  },
  button: {
    alignItems: 'center',
    backgroundColor: '#f4b860',
    borderRadius: 12,
    marginTop: 16,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  buttonPressed: {
    opacity: 0.82,
  },
  buttonText: {
    color: '#1c160d',
    fontSize: 16,
    fontWeight: '800',
  },
  secondaryButton: {
    alignItems: 'center',
    backgroundColor: '#101113',
    borderColor: '#464a51',
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  secondaryButtonPressed: {
    backgroundColor: '#22252a',
  },
  secondaryButtonText: {
    color: '#bec2c9',
    fontSize: 15,
    fontWeight: '700',
  },
});
