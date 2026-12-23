import { Platform, Vibration } from 'react-native';
import {
  triggerHapticImpact,
  triggerHapticSelection,
  triggerHapticSuccess,
  triggerHapticWarning,
} from './haptics';

describe('haptics', () => {
  const originalOS = Platform.OS;
  const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      value: originalOS,
    });
    if (originalNavigatorDescriptor) {
      Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
    jest.restoreAllMocks();
  });

  describe('on web', () => {
    beforeEach(() => {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'web',
      });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          matchMedia: jest.fn(() => ({ matches: false })),
        },
      });
    });

    it('calls navigator.vibrate with expected patterns for all semantic helpers', () => {
      const vibrateMock = jest.fn(() => true);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { vibrate: vibrateMock },
      });

      triggerHapticSelection();
      expect(vibrateMock).toHaveBeenNthCalledWith(1, 8);

      triggerHapticImpact();
      expect(vibrateMock).toHaveBeenNthCalledWith(2, 12);

      triggerHapticImpact('light');
      expect(vibrateMock).toHaveBeenNthCalledWith(3, 12);

      triggerHapticImpact('medium');
      expect(vibrateMock).toHaveBeenNthCalledWith(4, 18);

      triggerHapticSuccess();
      expect(vibrateMock).toHaveBeenNthCalledWith(5, [14, 42, 22]);

      triggerHapticWarning();
      expect(vibrateMock).toHaveBeenNthCalledWith(6, [22, 40, 22]);
    });

    it('never throws when navigator or navigator.vibrate is unavailable', () => {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: undefined,
      });

      expect(() => triggerHapticSelection()).not.toThrow();
      expect(() => triggerHapticImpact('medium')).not.toThrow();
      expect(() => triggerHapticSuccess()).not.toThrow();
      expect(() => triggerHapticWarning()).not.toThrow();

      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: {},
      });

      expect(() => triggerHapticSelection()).not.toThrow();
      expect(() => triggerHapticImpact('light')).not.toThrow();
      expect(() => triggerHapticSuccess()).not.toThrow();
      expect(() => triggerHapticWarning()).not.toThrow();
    });

    it('catches errors thrown by navigator.vibrate safely', () => {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: {
          vibrate: jest.fn(() => {
            throw new Error('Blocked by browser policy');
          }),
        },
      });

      expect(() => triggerHapticSelection()).not.toThrow();
      expect(() => triggerHapticSuccess()).not.toThrow();
    });

    it('skips vibration when prefers-reduced-motion is active on web', () => {
      const vibrateMock = jest.fn(() => true);
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: { vibrate: vibrateMock },
      });
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: {
          matchMedia: jest.fn(() => ({ matches: true })),
        },
      });

      triggerHapticSelection();
      triggerHapticImpact('medium');
      triggerHapticSuccess();
      triggerHapticWarning();

      expect(vibrateMock).not.toHaveBeenCalled();
    });
  });

  describe('on native', () => {
    beforeEach(() => {
      Object.defineProperty(Platform, 'OS', {
        configurable: true,
        value: 'ios',
      });
    });

    it('calls Vibration.vibrate with expected native patterns', () => {
      const vibrateSpy = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => {});

      triggerHapticSelection();
      expect(vibrateSpy).toHaveBeenNthCalledWith(1, 8);

      triggerHapticImpact('light');
      expect(vibrateSpy).toHaveBeenNthCalledWith(2, 12);

      triggerHapticImpact('medium');
      expect(vibrateSpy).toHaveBeenNthCalledWith(3, 18);

      triggerHapticSuccess();
      expect(vibrateSpy).toHaveBeenNthCalledWith(4, [0, 14, 42, 22]);

      triggerHapticWarning();
      expect(vibrateSpy).toHaveBeenNthCalledWith(5, [0, 22, 40, 22]);
    });

    it('never throws if Vibration.vibrate throws', () => {
      jest.spyOn(Vibration, 'vibrate').mockImplementation(() => {
        throw new Error('Hardware unavailable');
      });

      expect(() => triggerHapticSelection()).not.toThrow();
      expect(() => triggerHapticWarning()).not.toThrow();
    });
  });
});
