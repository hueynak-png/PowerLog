import { Alert, Platform } from 'react-native';

import { confirmAction, showAlert } from '@/src/lib/alert';
import { useDialogStore } from './useDialogStore';

describe('useDialogStore and alert helpers', () => {
  const originalPlatformOS = Platform.OS;

  beforeEach(() => {
    useDialogStore.getState().resetDialogs();
    useDialogStore.getState().setHostMounted(false);
    jest.restoreAllMocks();
  });

  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
  });

  it('queues dialogs in FIFO order and executes pressed button callbacks', () => {
    const firstConfirm = jest.fn();
    const secondCancel = jest.fn();

    useDialogStore.getState().openDialog({
      title: 'Dialog 1',
      message: 'First message',
      buttons: [
        { text: 'Cancel', style: 'cancel' },
        { text: 'OK', style: 'default', onPress: firstConfirm },
      ],
    });
    useDialogStore.getState().openDialog({
      title: 'Dialog 2',
      buttons: [{ text: 'Dismiss', style: 'cancel', onPress: secondCancel }],
    });

    expect(useDialogStore.getState().activeDialog?.title).toBe('Dialog 1');
    expect(useDialogStore.getState().dialogQueue).toHaveLength(1);

    useDialogStore.getState().pressDialogButton(1);
    expect(firstConfirm).toHaveBeenCalledTimes(1);
    expect(useDialogStore.getState().activeDialog?.title).toBe('Dialog 2');
    expect(useDialogStore.getState().dialogQueue).toHaveLength(0);

    useDialogStore.getState().dismissDialog(true);
    expect(secondCancel).toHaveBeenCalledTimes(1);
    expect(useDialogStore.getState().activeDialog).toBeNull();
  });

  it('queues toasts and removes queued or active toasts by id', () => {
    const firstId = useDialogStore.getState().showToast({ title: 'First', variant: 'info' });
    const secondId = useDialogStore.getState().showToast({ title: 'Second', variant: 'success' });
    const thirdId = useDialogStore.getState().showToast({ title: 'Third', variant: 'warning' });

    expect(useDialogStore.getState().activeToast?.id).toBe(firstId);
    expect(useDialogStore.getState().toastQueue).toHaveLength(2);

    // Dismissing a queued toast leaves the active toast alone
    useDialogStore.getState().dismissToast(secondId);
    expect(useDialogStore.getState().activeToast?.id).toBe(firstId);
    expect(useDialogStore.getState().toastQueue.map((t) => t.id)).toEqual([thirdId]);

    // Dismissing active toast advances to third
    useDialogStore.getState().dismissToast(firstId);
    expect(useDialogStore.getState().activeToast?.id).toBe(thirdId);
    expect(useDialogStore.getState().toastQueue).toHaveLength(0);
  });

  it('routes confirmAction to useDialogStore when GlobalDialogHost is mounted', () => {
    useDialogStore.getState().setHostMounted(true);
    const onConfirm = jest.fn();

    confirmAction('Delete set', 'Are you sure?', onConfirm, {
      cancelText: 'Keep',
      confirmText: 'Delete',
      destructive: true,
    });

    const active = useDialogStore.getState().activeDialog;
    expect(active).not.toBeNull();
    expect(active?.title).toBe('Delete set');
    expect(active?.message).toBe('Are you sure?');
    expect(active?.buttons).toHaveLength(2);
    expect(active?.buttons[0]).toMatchObject({ text: 'Keep', style: 'cancel' });
    expect(active?.buttons[1]).toMatchObject({ text: 'Delete', style: 'destructive' });

    useDialogStore.getState().pressDialogButton(1);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('routes showAlert to non-blocking toast by default and infers semantic variant', () => {
    useDialogStore.getState().setHostMounted(true);

    showAlert('导出失败', '请重试');
    expect(useDialogStore.getState().activeToast).toMatchObject({
      title: '导出失败',
      message: '请重试',
      variant: 'danger',
    });

    useDialogStore.getState().dismissToast();
    showAlert('已保存', '设置已更新');
    expect(useDialogStore.getState().activeToast).toMatchObject({
      title: '已保存',
      variant: 'success',
    });

    useDialogStore.getState().dismissToast();
    showAlert('Custom Dialog', 'Pick an action', {
      buttons: [{ text: 'Proceed', style: 'default' }],
    });
    expect(useDialogStore.getState().activeToast).toBeNull();
    expect(useDialogStore.getState().activeDialog?.title).toBe('Custom Dialog');
  });

  it('falls back to Alert.alert on native when GlobalDialogHost is not mounted', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(jest.fn());

    showAlert('Notice', 'Body text');
    expect(alertSpy).toHaveBeenCalledWith('Notice', 'Body text');

    const onConfirm = jest.fn();
    confirmAction('Confirm', 'Continue?', onConfirm);
    expect(alertSpy).toHaveBeenCalledTimes(2);
  });
});
