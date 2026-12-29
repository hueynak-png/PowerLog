import { useCallback, useEffect, useRef, useState, type PropsWithChildren } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAuthStore, type UserRole } from '@/src/stores/useAuthStore';

type SessionResponse = {
  authenticated?: boolean;
  userId?: string;
  email?: string;
  role?: UserRole;
  reason?: string;
  authMode?: string;
};

type CachedAccessSession = {
  userId: string;
  email: string | null;
  role: UserRole;
  verifiedAt: number;
};

type LocationLike = Partial<Pick<Location, 'pathname' | 'search' | 'hash'>>;

const isWeb = Platform.OS === 'web';
const CACHED_SESSION_KEY = 'ironbase:cached-access-session:v1';
const CACHED_SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const SESSION_FETCH_TIMEOUT_MS = 8_000;

const isBrowserOffline = (): boolean =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

const getWebStorage = (): Storage | null => {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
};

export function clearCachedAccessSession(): void {
  try {
    getWebStorage()?.removeItem(CACHED_SESSION_KEY);
  } catch {
    // Ignore storage removal errors.
  }
}

const readCachedAccessSession = (): CachedAccessSession | null => {
  try {
    const raw = getWebStorage()?.getItem(CACHED_SESSION_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<CachedAccessSession> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.userId !== 'string' ||
      !parsed.userId.trim() ||
      (parsed.email !== null && typeof parsed.email !== 'string') ||
      (parsed.role !== 'owner' && parsed.role !== 'member') ||
      typeof parsed.verifiedAt !== 'number' ||
      !Number.isFinite(parsed.verifiedAt)
    ) {
      clearCachedAccessSession();
      return null;
    }

    if (Date.now() - parsed.verifiedAt > CACHED_SESSION_TTL_MS) {
      clearCachedAccessSession();
      return null;
    }

    return {
      userId: parsed.userId.trim(),
      email: parsed.email,
      role: parsed.role,
      verifiedAt: parsed.verifiedAt,
    };
  } catch {
    return null;
  }
};

const writeCachedAccessSession = (session: {
  userId: string;
  email: string | null;
  role: UserRole;
}): void => {
  try {
    const payload: CachedAccessSession = {
      userId: session.userId,
      email: session.email,
      role: session.role,
      verifiedAt: Date.now(),
    };
    getWebStorage()?.setItem(CACHED_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage write errors (e.g. private browsing / quota exceeded).
  }
};

export function getReauthTargetUrl(loc?: LocationLike | null): string {
  const target = loc ?? (typeof window !== 'undefined' ? window.location : null);
  if (!target) return '/';

  const pathname = typeof target.pathname === 'string' && target.pathname ? target.pathname : '/';
  const search = typeof target.search === 'string' ? target.search : '';
  const hash = typeof target.hash === 'string' ? target.hash : '';
  const relative = `${pathname}${search}${hash}`;

  if (!relative.startsWith('/') || relative.startsWith('//')) {
    return '/';
  }

  return relative;
}

export function WebAccessGate({ children }: PropsWithChildren) {
  const { i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');

  const [checkingSession, setCheckingSession] = useState(isWeb);
  const [authenticated, setAuthenticated] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const [hasError, setHasError] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const tryUnlockFromCache = useCallback((): boolean => {
    const cached = readCachedAccessSession();
    if (!cached) return false;

    useAuthStore.getState().setAuthSession(
      { userId: cached.userId, email: cached.email, role: cached.role },
      { offline: true },
    );
    if (mountedRef.current) {
      setAuthenticated(true);
      setOfflineMode(true);
      setReason(null);
      setHasError(false);
    }
    return true;
  }, []);

  const checkSession = useCallback(async (options?: { silent?: boolean }) => {
    const silent = options?.silent === true;
    if (!silent && mountedRef.current) {
      setCheckingSession(true);
      setHasError(false);
    }

    if (isBrowserOffline() && tryUnlockFromCache()) {
      if (!silent && mountedRef.current) {
        setCheckingSession(false);
      }
      return;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const timeoutId = controller
      ? setTimeout(() => controller.abort(), SESSION_FETCH_TIMEOUT_MS)
      : undefined;

    try {
      const response = await fetch('/api/auth/session', {
        credentials: 'include',
        ...(controller ? { signal: controller.signal } : {}),
      });
      const body = await response.json().catch(() => ({})) as SessionResponse;

      if (response.ok && body.authenticated === true) {
        const normalizedEmail = typeof body.email === 'string' && body.email.trim()
          ? body.email.trim().toLowerCase()
          : null;
        const userId = typeof body.userId === 'string' && body.userId.trim()
          ? body.userId.trim()
          : (normalizedEmail ?? 'web-user');
        const role: UserRole = body.role === 'owner' ? 'owner' : 'member';

        const session = { userId, email: normalizedEmail, role };
        writeCachedAccessSession(session);
        useAuthStore.getState().setAuthSession(session, { offline: false });
        if (mountedRef.current) {
          setAuthenticated(true);
          setOfflineMode(false);
          setReason(null);
          setHasError(false);
        }
        return;
      }

      const isExplicitAuthRejection =
        (response.ok && body.authenticated !== true) ||
        response.status === 401 ||
        response.status === 403;

      if (isExplicitAuthRejection) {
        clearCachedAccessSession();
        useAuthStore.getState().clearAuthSession();
        if (mountedRef.current) {
          setAuthenticated(false);
          setOfflineMode(false);
          setReason(body.reason ?? null);
          setHasError(!response.ok);
        }
        return;
      }

      if (response.status === 503 || isBrowserOffline()) {
        if (tryUnlockFromCache()) {
          return;
        }
      }

      if (silent) {
        return;
      }

      useAuthStore.getState().clearAuthSession();
      if (mountedRef.current) {
        setAuthenticated(false);
        setOfflineMode(false);
        setReason(body.reason ?? null);
        if (!response.ok) {
          setHasError(true);
        }
      }
    } catch {
      if (tryUnlockFromCache()) {
        return;
      }

      if (silent) {
        return;
      }

      useAuthStore.getState().clearAuthSession();
      if (mountedRef.current) {
        setAuthenticated(false);
        setOfflineMode(false);
        setReason(null);
        setHasError(true);
      }
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      if (!silent && mountedRef.current) {
        setCheckingSession(false);
      }
    }
  }, [tryUnlockFromCache]);

  useEffect(() => {
    if (!isWeb) return;
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    if (!isWeb || !offlineMode) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const handleOnline = () => {
      void checkSession({ silent: true });
    };

    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [checkSession, offlineMode]);

  if (!isWeb) return <>{children}</>;
  if (authenticated) {
    if (!offlineMode) return <>{children}</>;
    return (
      <View style={styles.offlineContainer}>
        <View style={styles.offlineBanner} testID="offline-access-banner">
          <Text style={styles.offlineBannerText}>
            {isZh ? '离线模式 · 使用本地数据' : 'Offline mode · Using local data'}
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={checkingSession}
            onPress={() => void checkSession()}
            style={({ pressed }) => [
              styles.offlineBannerButton,
              checkingSession && styles.buttonDisabled,
              pressed && styles.offlineBannerButtonPressed,
            ]}
          >
            <Text style={styles.offlineBannerButtonText}>
              {isZh ? '重新验证' : 'Verify Again'}
            </Text>
          </Pressable>
        </View>
        <View style={styles.offlineContent}>{children}</View>
      </View>
    );
  }

  const subtitle = checkingSession
    ? isZh
      ? '正在验证登录状态…'
      : 'Checking sign-in status…'
    : reason === 'forbidden_email'
      ? isZh
        ? '当前登录账号暂无访问权限，请切换已授权账号或联系管理员开通。'
        : 'This account does not have access. Switch to an authorized account or contact your administrator.'
      : reason === 'not_configured'
        ? isZh
          ? '服务端尚未完成登录保护配置，请联系管理员处理。'
          : 'Sign-in protection is not configured on this server yet. Please contact your administrator.'
        : isZh
          ? '请使用已授权的邮箱通过 Cloudflare Access 登录。'
          : 'Sign in with an authorized email via Cloudflare Access.';

  const primaryLabel = reason === 'forbidden_email'
    ? isZh
      ? '切换 Cloudflare 账号'
      : 'Switch Account'
    : isZh
      ? '使用 Cloudflare 一键登录'
      : 'Sign In with Cloudflare';

  const errorMessage = hasError
    ? isZh
      ? '暂时无法验证 Cloudflare 登录状态，请稍后重试。'
      : 'Unable to verify sign-in status right now. Please try again shortly.'
    : null;

  const handlePrimaryPress = () => {
    if (reason === 'forbidden_email') {
      window.location.assign('/cdn-cgi/access/logout');
      return;
    }

    window.location.assign(getReauthTargetUrl());
  };

  return (
    <View style={styles.page}>
      <View style={styles.card}>
        <Text style={styles.eyebrow}>{isZh ? '账号安全验证' : 'ACCOUNT ACCESS'}</Text>
        <Text style={styles.title}>IronBase</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
        {checkingSession ? <ActivityIndicator color="#f4b860" style={styles.spinner} /> : null}
        {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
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
          <Text style={styles.secondaryButtonText}>
            {isZh ? '重新检查' : 'Check Again'}
          </Text>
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
  offlineContainer: {
    flex: 1,
  },
  offlineBanner: {
    alignItems: 'center',
    backgroundColor: '#2a2216',
    borderBottomColor: '#5c4624',
    borderBottomWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  offlineBannerText: {
    color: '#f4b860',
    fontSize: 13,
    fontWeight: '700',
  },
  offlineBannerButton: {
    backgroundColor: '#3d301d',
    borderColor: '#7a5c2e',
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  offlineBannerButtonPressed: {
    opacity: 0.78,
  },
  offlineBannerButtonText: {
    color: '#f6d49b',
    fontSize: 12,
    fontWeight: '700',
  },
  offlineContent: {
    flex: 1,
  },
});
