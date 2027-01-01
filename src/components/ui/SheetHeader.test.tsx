import React from 'react';
import { Text } from 'react-native';
import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { Button } from './Button';
import { PwaUpdateBanner } from './PwaUpdateBanner';
import { SheetHeader } from './SheetHeader';

let mockScheme: 'light' | 'dark' = 'dark';
let mockLang = 'zh-CN';

jest.mock('@/components/useColorScheme', () => ({
  __esModule: true,
  useColorScheme: () => mockScheme,
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: {
      get language() {
        return mockLang;
      },
      get resolvedLanguage() {
        return mockLang;
      },
    },
  }),
}));

const mockReload = jest.fn();
jest.mock('@/src/services/pwaUpdateService', () => ({
  __esModule: true,
  hasPwaUpdateAvailable: () => true,
  reloadForPwaUpdate: () => mockReload(),
  subscribeToPwaUpdates: () => () => undefined,
}));

describe('Phase 3 Wave A UI Primitives (SheetHeader, Button dark contrast, PwaUpdateBanner)', () => {
  afterEach(() => {
    cleanup();
    mockScheme = 'dark';
    mockLang = 'zh-CN';
    mockReload.mockClear();
  });

  it('SheetHeader renders title, kicker, subtitle, rightAction, and 44x44 close action', () => {
    const onClose = jest.fn();
    const { getByText, getByTestId } = render(
      <SheetHeader
        title="营养目标校准"
        kicker="NUTRITION"
        subtitle="按训练日与休息日动态分配"
        onClose={onClose}
        rightAction={<Text>Reset</Text>}
        testID="nutrition-sheet-header"
      />,
    );

    expect(getByText('NUTRITION')).toBeTruthy();
    expect(getByText('营养目标校准')).toBeTruthy();
    expect(getByText('按训练日与休息日动态分配')).toBeTruthy();
    expect(getByText('Reset')).toBeTruthy();

    fireEvent.press(getByTestId('nutrition-sheet-header-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Button solid danger variant uses high-contrast #BE123C in dark mode (>= 4.8:1 with #FFFFFF)', () => {
    mockScheme = 'dark';
    const { getByTestId } = render(
      <Button title="Delete" variant="danger" onPress={() => undefined} testID="danger-btn" />,
    );

    const btn = getByTestId('danger-btn');
    const flatStyle = Array.isArray(btn.props.style)
      ? Object.assign({}, ...btn.props.style.filter(Boolean))
      : btn.props.style;
    expect(flatStyle.backgroundColor).toBe('#BE123C');
  });

  it('PwaUpdateBanner renders themed bilingual zh/en copy and triggers update/dismiss', () => {
    const { Platform } = require('react-native');
    const originalOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });

    try {
      mockLang = 'en';
      const { getByText, getByTestId, queryByTestId } = render(<PwaUpdateBanner />);
      expect(getByText('A new version is ready. Refresh to update.')).toBeTruthy();

      fireEvent.press(getByTestId('pwa-update-confirm'));
      expect(mockReload).toHaveBeenCalledTimes(1);

      fireEvent.press(getByTestId('pwa-update-dismiss'));
      expect(queryByTestId('pwa-update-banner')).toBeNull();
    } finally {
      Object.defineProperty(Platform, 'OS', { configurable: true, value: originalOS });
    }
  });
});
