import { Alert, Platform } from 'react-native';

import i18n from '@/src/i18n';
import {
  useDialogStore,
  type DialogButton,
  type ToastVariant,
} from '@/src/stores/useDialogStore';

export interface ConfirmActionOptions {
  confirmText?: string;
  cancelText?: string;
  destructive?: boolean;
}

export interface ShowAlertOptions {
  variant?: ToastVariant;
  buttons?: DialogButton[];
  durationMs?: number;
}

const inferToastVariant = (title: string): ToastVariant => {
  const normalized = title.toLowerCase();
  if (/失败|错误|异常|error|failed|invalid|cannot/i.test(normalized)) {
    return 'danger';
  }
  if (/警告|注意|提示|warning|caution/i.test(normalized)) {
    return 'warning';
  }
  if (/成功|已完成|已保存|已调整|已设为|complete|saved|success|synced/i.test(normalized)) {
    return 'success';
  }
  return 'info';
};

/**
 * Non-blocking confirmation dialog backed by `<GlobalDialogHost />`.
 * Falls back safely to native `Alert.alert` or browser `window.confirm` when
 * invoked outside a mounted React root (e.g. headless unit tests).
 */
export const confirmAction = (
  title: string,
  message: string,
  onConfirm: () => void | Promise<void>,
  options?: ConfirmActionOptions,
): void => {
  const cancelLabel = options?.cancelText ?? i18n.t('common.cancel', { defaultValue: 'Cancel' });
  const confirmLabel = options?.confirmText ?? i18n.t('common.confirm', { defaultValue: 'Confirm' });
  const confirmStyle = options?.destructive === false ? 'default' : 'destructive';

  const dialogStore = useDialogStore.getState();
  if (dialogStore.hostMounted) {
    dialogStore.openDialog({
      title,
      message,
      cancelable: true,
      buttons: [
        { text: cancelLabel, style: 'cancel' },
        { text: confirmLabel, style: confirmStyle, onPress: onConfirm },
      ],
    });
    return;
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
    if (window.confirm(`${title}\n\n${message}`)) {
      void onConfirm();
    }
    return;
  }

  Alert.alert(title, message, [
    { text: cancelLabel, style: 'cancel' },
    { text: confirmLabel, style: confirmStyle, onPress: () => void onConfirm() },
  ]);
};

/**
 * Non-blocking alert / toast backed by `<GlobalDialogHost />`.
 * Renders a themed Toast by default (never freezing the JS thread or getting
 * suppressed by Safari), or a themed `<AnimatedDialog />` when `options.buttons`
 * are supplied.
 */
export const showAlert = (
  title: string,
  message: string,
  options?: ShowAlertOptions,
): void => {
  const dialogStore = useDialogStore.getState();
  if (dialogStore.hostMounted) {
    if (options?.buttons && options.buttons.length > 0) {
      dialogStore.openDialog({
        title,
        message,
        buttons: options.buttons,
      });
      return;
    }

    dialogStore.showToast({
      title,
      message,
      variant: options?.variant ?? inferToastVariant(title),
      durationMs: options?.durationMs,
    });
    return;
  }

  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(`${title}\n\n${message}`);
    return;
  }

  Alert.alert(title, message);
};
