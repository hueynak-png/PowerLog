import { useContext, useEffect, useMemo } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Button } from '@/src/components/ui/Button';
import { AnimatedDialog } from '@/src/components/ui/MotionPrimitives';
import { useDialogStore, type ToastVariant } from '@/src/stores/useDialogStore';
import { radius, spacing, typography, useThemeColors, type ColorPalette } from '@/src/theme';

const useSafeTopInset = (): number => useContext(SafeAreaInsetsContext)?.top ?? 0;

const getVariantAccent = (theme: ColorPalette, variant: ToastVariant): string => {
  switch (variant) {
    case 'success':
      return theme.success;
    case 'warning':
      return theme.warning;
    case 'danger':
      return theme.danger;
    default:
      return theme.primary;
  }
};

export function GlobalDialogHost() {
  const { i18n } = useTranslation();
  const lang = i18n?.resolvedLanguage ?? i18n?.language;
  const isZh = !lang || lang.toLowerCase().startsWith('zh');

  const theme = useThemeColors();
  const topInset = useSafeTopInset();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const activeDialog = useDialogStore((state) => state.activeDialog);
  const activeToast = useDialogStore((state) => state.activeToast);
  const setHostMounted = useDialogStore((state) => state.setHostMounted);
  const dismissDialog = useDialogStore((state) => state.dismissDialog);
  const pressDialogButton = useDialogStore((state) => state.pressDialogButton);
  const dismissToast = useDialogStore((state) => state.dismissToast);

  useEffect(() => {
    setHostMounted(true);
    return () => {
      setHostMounted(false);
    };
  }, [setHostMounted]);

  useEffect(() => {
    if (!activeToast) return undefined;
    const timer = setTimeout(() => {
      dismissToast(activeToast.id);
    }, activeToast.durationMs);
    return () => clearTimeout(timer);
  }, [activeToast, dismissToast]);

  const toastTopStyle = useMemo(() => {
    if (Platform.OS === 'web' && topInset === 0) {
      return { top: 'max(16px, calc(env(safe-area-inset-top) + 8px))' } as unknown as {
        top: number;
      };
    }
    return { top: Math.max(spacing.lg, topInset + spacing.sm) };
  }, [topInset]);

  return (
    <>
      <AnimatedDialog
        visible={Boolean(activeDialog)}
        onClose={() => {
          if (activeDialog?.cancelable !== false) {
            dismissDialog(true);
          }
        }}
        testID="global-dialog"
      >
        {activeDialog ? (
          <View style={styles.dialogBody}>
            <Text style={styles.dialogTitle} accessibilityRole="header">
              {activeDialog.title}
            </Text>
            {activeDialog.message ? (
              <Text style={styles.dialogMessage}>{activeDialog.message}</Text>
            ) : null}
            <View style={styles.dialogActions}>
              {activeDialog.buttons.map((button, index) => {
                const variant =
                  button.style === 'destructive'
                    ? 'danger'
                    : button.style === 'cancel'
                      ? 'secondary'
                      : 'primary';
                return (
                  <Button
                    key={`${activeDialog.id}-btn-${index}`}
                    title={button.text}
                    variant={variant}
                    size="md"
                    onPress={() => pressDialogButton(index)}
                    style={styles.dialogActionButton}
                    testID={`global-dialog-button-${index}`}
                  />
                );
              })}
            </View>
          </View>
        ) : null}
      </AnimatedDialog>

      {activeToast ? (
        <View pointerEvents="box-none" style={[styles.toastPortal, toastTopStyle]}>
          <View
            testID="global-toast"
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={[
              styles.toastCard,
              { borderLeftColor: getVariantAccent(theme, activeToast.variant) },
            ]}
          >
            <View style={styles.toastTextCol}>
              <Text style={styles.toastTitle} numberOfLines={2}>
                {activeToast.title}
              </Text>
              {activeToast.message ? (
                <Text style={styles.toastMessage} numberOfLines={4}>
                  {activeToast.message}
                </Text>
              ) : null}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isZh ? '关闭提示' : 'Dismiss notification'}
              testID="global-toast-dismiss"
              onPress={() => dismissToast(activeToast.id)}
              style={({ pressed }) => [
                styles.toastDismissBtn,
                pressed && styles.toastDismissBtnPressed,
              ]}
            >
              <Text style={styles.toastDismissText}>
                {isZh ? '知道了' : 'Dismiss'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </>
  );
}

const createStyles = (theme: ColorPalette) =>
  StyleSheet.create({
    dialogBody: {
      gap: spacing.md,
    },
    dialogTitle: {
      ...typography.title3,
      color: theme.textPrimary,
    },
    dialogMessage: {
      ...typography.subhead,
      color: theme.textSecondary,
    },
    dialogActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    dialogActionButton: {
      flex: 1,
      minHeight: 44,
    },
    toastPortal: {
      position: 'absolute',
      left: spacing.lg,
      right: spacing.lg,
      alignItems: 'center',
      zIndex: 9999,
    },
    toastCard: {
      width: '100%',
      maxWidth: 460,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      backgroundColor: theme.surfaceRaised,
      borderColor: theme.borderStrong,
      borderWidth: 1,
      borderLeftWidth: 3,
      borderRadius: radius.md,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.lg,
      shadowColor: theme.shadowMedium,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 1,
      shadowRadius: 16,
      elevation: 6,
    },
    toastTextCol: {
      flex: 1,
      gap: spacing.xs,
    },
    toastTitle: {
      ...typography.subhead,
      fontWeight: '600',
      color: theme.textPrimary,
    },
    toastMessage: {
      ...typography.footnote,
      color: theme.textSecondary,
    },
    toastDismissBtn: {
      minHeight: 44,
      minWidth: 44,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
      borderRadius: radius.sm,
    },
    toastDismissBtnPressed: {
      backgroundColor: theme.surfacePressed,
    },
    toastDismissText: {
      ...typography.footnote,
      fontWeight: '500',
      color: theme.primary,
    },
  });
