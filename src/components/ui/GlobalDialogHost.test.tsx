import { act, fireEvent, render } from '@testing-library/react-native';

import i18n from '@/src/i18n';
import { confirmAction, showAlert } from '@/src/lib/alert';
import { useDialogStore } from '@/src/stores/useDialogStore';
import { GlobalDialogHost } from './GlobalDialogHost';

jest.mock('@/src/theme/motion', () => {
  const actual = jest.requireActual('@/src/theme/motion');
  return {
    ...actual,
    useReducedMotion: () => true,
  };
});

describe('GlobalDialogHost', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('zh-CN');
  });

  beforeEach(() => {
    jest.useFakeTimers();
    useDialogStore.getState().resetDialogs();
    useDialogStore.getState().setHostMounted(false);
  });

  afterEach(() => {
    useDialogStore.getState().resetDialogs();
    useDialogStore.getState().setHostMounted(false);
    jest.useRealTimers();
  });

  it('tracks hostMounted across mount and unmount', () => {
    expect(useDialogStore.getState().hostMounted).toBe(false);
    const screen = render(<GlobalDialogHost />);
    expect(useDialogStore.getState().hostMounted).toBe(true);
    screen.unmount();
    expect(useDialogStore.getState().hostMounted).toBe(false);
  });

  it('renders confirmAction dialog and triggers onConfirm only when confirmed', () => {
    const onConfirm = jest.fn();
    const screen = render(<GlobalDialogHost />);

    act(() => {
      confirmAction('确认删除', '此操作不可撤销', onConfirm, {
        cancelText: '取消',
        confirmText: '确认删除',
        destructive: true,
      });
    });

    expect(screen.getByText('此操作不可撤销')).toBeTruthy();
    expect(screen.getByTestId('global-dialog-button-0')).toBeTruthy();
    expect(screen.getByTestId('global-dialog-button-1')).toBeTruthy();

    fireEvent.press(screen.getByTestId('global-dialog-button-1'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(useDialogStore.getState().activeDialog).toBeNull();
  });

  it('dismisses confirmAction dialog without calling onConfirm when cancelled', () => {
    const onConfirm = jest.fn();
    const screen = render(<GlobalDialogHost />);

    act(() => {
      confirmAction('确认恢复', '将覆盖本地数据', onConfirm, {
        cancelText: '再想想',
        confirmText: '恢复',
      });
    });

    fireEvent.press(screen.getByTestId('global-dialog-button-0'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(useDialogStore.getState().activeDialog).toBeNull();
  });

  it('renders non-blocking toast for showAlert and dismisses on press or auto-timeout', () => {
    const screen = render(<GlobalDialogHost />);

    act(() => {
      showAlert('已保存', '训练计划已同步', { durationMs: 3000 });
    });

    expect(screen.getByTestId('global-toast')).toBeTruthy();
    expect(screen.getByText('已保存')).toBeTruthy();
    expect(screen.getByText('训练计划已同步')).toBeTruthy();

    act(() => {
      jest.advanceTimersByTime(3000);
    });
    expect(screen.queryByTestId('global-toast')).toBeNull();

    act(() => {
      showAlert('备份失败', '请检查网络');
    });
    expect(screen.getByTestId('global-toast')).toBeTruthy();
    fireEvent.press(screen.getByTestId('global-toast-dismiss'));
    expect(screen.queryByTestId('global-toast')).toBeNull();
  });

  it('renders showAlert as a dialog when custom buttons are provided', () => {
    const onAction = jest.fn();
    const screen = render(<GlobalDialogHost />);

    act(() => {
      showAlert('需要操作', '请选择下一步', {
        buttons: [
          { text: '稍后', style: 'cancel' },
          { text: '立即处理', style: 'default', onPress: onAction },
        ],
      });
    });

    expect(screen.queryByTestId('global-toast')).toBeNull();
    expect(screen.getByText('需要操作')).toBeTruthy();
    fireEvent.press(screen.getByTestId('global-dialog-button-1'));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(useDialogStore.getState().activeDialog).toBeNull();
  });
});
