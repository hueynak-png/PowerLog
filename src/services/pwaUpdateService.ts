import { Platform } from 'react-native';

type UpdateListener = () => void;

const listeners = new Set<UpdateListener>();
let updateAvailable = false;

const notify = () => {
  updateAvailable = true;
  listeners.forEach((listener) => listener());
};

if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.addEventListener('powerlog:update-available', notify);
}

export const hasPwaUpdateAvailable = (): boolean => updateAvailable;

export const subscribeToPwaUpdates = (listener: UpdateListener): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const reloadForPwaUpdate = () => {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;

  let dispatched = false;
  try {
    window.dispatchEvent(new CustomEvent('powerlog:apply-update'));
    dispatched = true;
  } catch {
    dispatched = false;
  }

  if (!dispatched) {
    window.location.reload();
    return;
  }

  // Fallback reload if no waiting SW controllerchange fires within 600ms
  setTimeout(() => {
    window.location.reload();
  }, 600);
};
