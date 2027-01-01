import { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useColorScheme } from '@/components/useColorScheme';
import { Button } from './Button';
import {
  hasPwaUpdateAvailable,
  reloadForPwaUpdate,
  subscribeToPwaUpdates,
} from '@/src/services/pwaUpdateService';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

export function PwaUpdateBanner() {
  const { i18n } = useTranslation();
  const theme = useThemeColors();
  const isDark = useColorScheme() === 'dark';
  const styles = useMemo(() => createStyles(theme), [theme]);
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('zh');

  const [updateAvailable, setUpdateAvailable] = useState(hasPwaUpdateAvailable);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const unsubscribe = subscribeToPwaUpdates(() => {
      setUpdateAvailable(true);
      setDismissed(false);
    });
    return unsubscribe;
  }, []);

  if (Platform.OS !== 'web') return null;
  if (!updateAvailable || dismissed) return null;

  const webContainerStyle = {
    position: 'fixed',
    top: 'calc(env(safe-area-inset-top, 0px) + 12px)',
    left: 'calc(env(safe-area-inset-left, 0px) + 16px)',
    right: 'calc(env(safe-area-inset-right, 0px) + 16px)',
    maxWidth: 520,
    marginLeft: 'auto',
    marginRight: 'auto',
    zIndex: 99999,
    backdropFilter: 'blur(18px) saturate(160%)',
    WebkitBackdropFilter: 'blur(18px) saturate(160%)',
    boxShadow: isDark
      ? 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 6px 20px rgba(0, 0, 0, 0.28)'
      : '0 8px 24px rgba(15, 23, 42, 0.10)',
  } as unknown as ViewStyle;

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: isDark ? theme.surfaceRaised : theme.surface,
          borderColor: isDark ? theme.borderStrong : theme.border,
        },
        webContainerStyle,
      ]}
      accessibilityRole="alert"
      testID="pwa-update-banner"
    >
      <View style={styles.textWrap}>
        <Text style={styles.message}>
          {isZh ? '发现新版本，点击刷新即可升级' : 'A new version is ready. Refresh to update.'}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button
          title={isZh ? '立即更新' : 'Update'}
          variant="primary"
          size="sm"
          onPress={() => reloadForPwaUpdate()}
          testID="pwa-update-confirm"
        />
        <Button
          title={isZh ? '稍后' : 'Later'}
          variant="ghost"
          size="sm"
          onPress={() => setDismissed(true)}
          testID="pwa-update-dismiss"
        />
      </View>
    </View>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    container: {
      position: 'absolute',
      top: spacing.md,
      left: spacing.lg,
      right: spacing.lg,
      zIndex: 9999,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
    },
    textWrap: {
      flex: 1,
      minWidth: 0,
    },
    message: {
      ...typography.footnote,
      color: theme.textPrimary,
      fontWeight: '500',
    },
    actions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      flexShrink: 0,
    },
  });
