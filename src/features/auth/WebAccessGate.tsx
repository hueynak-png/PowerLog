import { useCallback, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Button } from '@/src/components/ui/Button';
import { useAuthStore, type UserRole } from '@/src/stores/useAuthStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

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

const staticStyles = StyleSheet.create({
  hydratingShell: {
    flex: 1,
  },
});

const useSafeTopInset = (): number => useContext(SafeAreaInsetsContext)?.top ?? 0;

export function WebAccessGate({ children }: PropsWithChildren) {
  const { i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');

  const theme = useThemeColors();
  const topInset = useSafeTopInset();
  const styles = useMemo(() => createStyles(theme), [theme]);

  // Keep SSR and initial client hydration tree identical (avoiding React #418/#422/#425
  // from localStorage auth/locale/theme divergence during static expo export hydration).
  // Cached-session SWR unlock runs immediately on frame-0 mount inside useEffect (0ms network wait).
  const [hasHydrated, setHasHydrated] = useState<boolean>(!isWeb);
  const [authenticated, setAuthenticated] = useState<boolean>(!isWeb);
  const [checkingSession, setCheckingSession] = useState<boolean>(isWeb);
  const [offlineMode, setOfflineMode] = useState<boolean>(false);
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
          setHasError(false);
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

    const cached = readCachedAccessSession();
    if (cached) {
      const offline = isBrowserOffline();
      useAuthStore.getState().setAuthSession(
        { userId: cached.userId, email: cached.email, role: cached.role },
        { offline },
      );
      setAuthenticated(true);
      setOfflineMode(offline);
      setCheckingSession(false);
      setHasHydrated(true);
      void checkSession({ silent: true });
      return;
    }

    setHasHydrated(true);
    void checkSession({ silent: false });
  }, [checkSession]);

  useEffect(() => {
    if (!isWeb || !offlineMode) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const targetWindow = window;
    const handleOnline = () => {
      void checkSession({ silent: true });
    };

    targetWindow.addEventListener('online', handleOnline);
    return () => {
      if (typeof targetWindow.removeEventListener === 'function') {
        targetWindow.removeEventListener('online', handleOnline);
      }
    };
  }, [checkSession, offlineMode]);

  const offlineBannerTopStyle = useMemo(() => {
    if (topInset > 0) {
      return { paddingTop: topInset + spacing.sm };
    }
    if (isWeb) {
      return { paddingTop: 'max(8px, env(safe-area-inset-top))' } as unknown as {
        paddingTop: number;
      };
    }
    return { paddingTop: spacing.sm };
  }, [topInset]);

  if (!isWeb) return <>{children}</>;
  if (!hasHydrated) {
    return <View style={staticStyles.hydratingShell} testID="web-access-hydrating-shell" />;
  }
  if (authenticated) {
    if (!offlineMode) return <>{children}</>;
    return (
      <View style={styles.offlineContainer}>
        <View
          style={[styles.offlineBanner, offlineBannerTopStyle]}
          testID="offline-access-banner"
        >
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
        {checkingSession ? (
          <ActivityIndicator color={theme.primary} style={styles.spinner} />
        ) : null}
        {errorMessage ? <Text style={styles.error}>{errorMessage}</Text> : null}
        <View style={styles.actions}>
          <Button
            title={primaryLabel}
            variant="primary"
            size="lg"
            fullWidth
            disabled={checkingSession}
            onPress={handlePrimaryPress}
          />
          <Button
            title={isZh ? '重新检查' : 'Check Again'}
            variant="secondary"
            size="lg"
            fullWidth
            disabled={checkingSession}
            onPress={() => void checkSession()}
          />
        </View>
      </View>
    </View>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    page: {
      alignItems: 'center',
      backgroundColor: theme.background,
      flex: 1,
      justifyContent: 'center',
      padding: spacing.xl,
    },
    card: {
      backgroundColor: theme.surface,
      borderColor: theme.border,
      borderRadius: radius.lg,
      borderWidth: 1,
      maxWidth: 440,
      padding: spacing.xl,
      width: '100%',
    },
    eyebrow: {
      ...typography.overline,
      color: theme.textTertiary,
    },
    title: {
      ...typography.largeTitle,
      color: theme.textPrimary,
      marginTop: spacing.xs,
    },
    subtitle: {
      ...typography.callout,
      color: theme.textSecondary,
      marginTop: spacing.sm,
    },
    spinner: {
      alignSelf: 'flex-start',
      marginTop: spacing.md,
    },
    error: {
      ...typography.subhead,
      color: theme.danger,
      marginTop: spacing.md,
    },
    actions: {
      gap: spacing.sm,
      marginTop: spacing.xl,
    },
    buttonDisabled: {
      opacity: 0.45,
    },
    offlineContainer: {
      flex: 1,
      backgroundColor: theme.background,
    },
    offlineBanner: {
      alignItems: 'center',
      backgroundColor: theme.warningSoft,
      borderBottomColor: theme.warningBorder,
      borderBottomWidth: 1,
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingBottom: spacing.sm,
      paddingHorizontal: spacing.lg,
    },
    offlineBannerText: {
      ...typography.footnote,
      fontWeight: '600',
      color: theme.warning,
      flex: 1,
    },
    offlineBannerButton: {
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceRaised,
      borderColor: theme.warningBorder,
      borderRadius: radius.sm,
      borderWidth: 1,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
    },
    offlineBannerButtonPressed: {
      backgroundColor: theme.surfacePressed,
    },
    offlineBannerButtonText: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.textPrimary,
    },
    offlineContent: {
      flex: 1,
    },
  });
