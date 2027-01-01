import React from 'react';
import { Platform } from 'react-native';
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { CommandPaletteModal } from './CommandPaletteModal';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  __esModule: true,
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));

jest.mock('@/components/useColorScheme', () => ({
  __esModule: true,
  useColorScheme: () => 'dark',
}));

const mockStartRest = jest.fn();
jest.mock('@/src/stores/useTimerStore', () => ({
  __esModule: true,
  useTimerStore: (selector: (s: { startRest: typeof mockStartRest }) => unknown) =>
    selector({ startRest: mockStartRest }),
}));

jest.mock('@/src/stores/useActiveWorkoutStore', () => ({
  __esModule: true,
  useActiveWorkoutStore: (selector: (s: { session: null }) => unknown) =>
    selector({ session: null }),
}));

describe('CommandPaletteModal (SVG icons & ArrowUp/ArrowDown/Enter keyboard nav)', () => {
  const originalOS = Platform.OS;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  afterEach(() => {
    cleanup();
    mockPush.mockClear();
    mockStartRest.mockClear();
    Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
    (globalThis as Record<string, unknown>).window = originalWindow;
  });

  it('navigates items with ArrowDown/ArrowUp and dispatches selected command on Enter without emojis', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    const keyListeners = new Set<(ev: KeyboardEvent) => void>();
    (globalThis as Record<string, unknown>).window = {
      addEventListener: (_type: string, fn: (ev: KeyboardEvent) => void) => keyListeners.add(fn),
      removeEventListener: (_type: string, fn: (ev: KeyboardEvent) => void) =>
        keyListeners.delete(fn),
    };

    const dispatchKey = (key: string) => {
      const event = { key, preventDefault: jest.fn() } as unknown as KeyboardEvent;
      for (const listener of keyListeners) {
        listener(event);
      }
    };

    const onClose = jest.fn();
    const { getByTestId, toJSON } = render(
      <CommandPaletteModal visible onClose={onClose} />,
    );

    // Zero system emojis in rendered tree
    const serialized = JSON.stringify(toJSON());
    expect(serialized).not.toMatch(/[🏠📋📹📈📅✨💾⚙️⏱🔎]/u);

    expect(getByTestId('command-palette-item-home').props.accessibilityState.selected).toBe(true);

    // ArrowDown moves selection from 'home' (index 0) -> 'program' (index 1) -> 'form-check' (index 2)
    act(() => {
      dispatchKey('ArrowDown');
      dispatchKey('ArrowDown');
    });
    expect(getByTestId('command-palette-item-form-check').props.accessibilityState.selected).toBe(
      true,
    );

    // ArrowUp moves back to 'program' (index 1)
    act(() => {
      dispatchKey('ArrowUp');
    });
    expect(getByTestId('command-palette-item-program').props.accessibilityState.selected).toBe(
      true,
    );

    // Enter executes 'program' navigation and closes modal
    act(() => {
      dispatchKey('Enter');
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/(tabs)/program');
  });

  it('filters commands by query and closes on Escape', () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
    const keyListeners = new Set<(ev: KeyboardEvent) => void>();
    (globalThis as Record<string, unknown>).window = {
      addEventListener: (_type: string, fn: (ev: KeyboardEvent) => void) => keyListeners.add(fn),
      removeEventListener: (_type: string, fn: (ev: KeyboardEvent) => void) =>
        keyListeners.delete(fn),
    };

    const onClose = jest.fn();
    const { getByTestId } = render(<CommandPaletteModal visible onClose={onClose} />);

    fireEvent.changeText(getByTestId('command-palette-input'), '180');
    fireEvent.press(getByTestId('command-palette-item-rest-180'));
    expect(mockStartRest).toHaveBeenCalledWith(180);

    act(() => {
      for (const listener of keyListeners) {
        listener({ key: 'Escape', preventDefault: jest.fn() } as unknown as KeyboardEvent);
      }
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
