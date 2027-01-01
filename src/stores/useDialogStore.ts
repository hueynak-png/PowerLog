import { create } from 'zustand';

export type DialogButtonStyle = 'default' | 'cancel' | 'destructive';

export interface DialogButton {
  text: string;
  style?: DialogButtonStyle;
  onPress?: () => void | Promise<void>;
}

export interface DialogRequest {
  id: string;
  title: string;
  message?: string;
  buttons: DialogButton[];
  cancelable?: boolean;
}

export type ToastVariant = 'info' | 'success' | 'warning' | 'danger';

export interface ToastRequest {
  id: string;
  title: string;
  message?: string;
  variant: ToastVariant;
  durationMs: number;
}

interface DialogState {
  hostMounted: boolean;
  activeDialog: DialogRequest | null;
  dialogQueue: DialogRequest[];
  activeToast: ToastRequest | null;
  toastQueue: ToastRequest[];
  setHostMounted: (mounted: boolean) => void;
  openDialog: (request: Omit<DialogRequest, 'id'>) => string;
  dismissDialog: (invokeCancel?: boolean) => void;
  pressDialogButton: (index: number) => void;
  showToast: (toast: Omit<ToastRequest, 'id' | 'variant' | 'durationMs'> & {
    variant?: ToastVariant;
    durationMs?: number;
  }) => string;
  dismissToast: (id?: string) => void;
  resetDialogs: () => void;
}

let seq = 0;
const nextId = (prefix: string): string => {
  seq += 1;
  return `${prefix}-${seq}`;
};

const DEFAULT_TOAST_DURATION_MS = 3800;

export const useDialogStore = create<DialogState>((set, get) => ({
  hostMounted: false,
  activeDialog: null,
  dialogQueue: [],
  activeToast: null,
  toastQueue: [],

  setHostMounted: (mounted) => set({ hostMounted: mounted }),

  openDialog: (request) => {
    const id = nextId('dialog');
    const entry: DialogRequest = {
      id,
      title: request.title,
      message: request.message,
      buttons: request.buttons,
      cancelable: request.cancelable ?? true,
    };
    set((state) =>
      state.activeDialog
        ? { dialogQueue: [...state.dialogQueue, entry] }
        : { activeDialog: entry },
    );
    return id;
  },

  dismissDialog: (invokeCancel = true) => {
    const current = get().activeDialog;
    if (!current) return;
    const cancelButton = invokeCancel
      ? current.buttons.find((btn) => btn.style === 'cancel')
      : undefined;

    set((state) => {
      const [next, ...rest] = state.dialogQueue;
      return {
        activeDialog: next ?? null,
        dialogQueue: rest,
      };
    });

    if (cancelButton?.onPress) {
      void cancelButton.onPress();
    }
  },

  pressDialogButton: (index) => {
    const current = get().activeDialog;
    if (!current) return;
    const button = current.buttons[index];
    if (!button) return;

    set((state) => {
      const [next, ...rest] = state.dialogQueue;
      return {
        activeDialog: next ?? null,
        dialogQueue: rest,
      };
    });

    if (button.onPress) {
      void button.onPress();
    }
  },

  showToast: (toast) => {
    const id = nextId('toast');
    const entry: ToastRequest = {
      id,
      title: toast.title,
      message: toast.message,
      variant: toast.variant ?? 'info',
      durationMs: toast.durationMs ?? DEFAULT_TOAST_DURATION_MS,
    };
    set((state) =>
      state.activeToast
        ? { toastQueue: [...state.toastQueue, entry] }
        : { activeToast: entry },
    );
    return id;
  },

  dismissToast: (id) => {
    set((state) => {
      if (!state.activeToast) return state;
      if (id && state.activeToast.id !== id) {
        return { toastQueue: state.toastQueue.filter((item) => item.id !== id) };
      }
      const [next, ...rest] = state.toastQueue;
      return {
        activeToast: next ?? null,
        toastQueue: rest,
      };
    });
  },

  resetDialogs: () =>
    set({
      activeDialog: null,
      dialogQueue: [],
      activeToast: null,
      toastQueue: [],
    }),
}));
