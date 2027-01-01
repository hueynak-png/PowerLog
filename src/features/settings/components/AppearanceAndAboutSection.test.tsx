import { fireEvent, render } from '@testing-library/react-native';

const mockChangeLanguage = jest.fn();
const mockSetMode = jest.fn();

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: {
      language: 'zh-CN',
      resolvedLanguage: 'zh-CN',
      changeLanguage: mockChangeLanguage,
    },
  }),
}));

jest.mock('@/src/stores/useThemeStore', () => ({
  useThemeStore: (selector: (state: { mode: string; setMode: jest.Mock }) => unknown) =>
    selector({ mode: 'system', setMode: mockSetMode }),
}));

jest.mock('./CollapsibleSettingsCard', () => {
  const React = require('react');
  const { Text, View } = require('react-native');
  return {
    CollapsibleSettingsCard: ({
      title,
      badge,
      children,
    }: {
      title: string;
      badge?: string;
      children: unknown;
    }) =>
      React.createElement(
        View,
        null,
        React.createElement(Text, null, title),
        badge ? React.createElement(Text, null, badge) : null,
        children,
      ),
  };
});

import { AppearanceSection } from './AppearanceAndAboutSection';

describe('AppearanceSection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uses SegmentedSlider for both theme mode and language selection', () => {
    const screen = render(<AppearanceSection />);

    expect(screen.getByText('外观与语言')).toBeTruthy();
    expect(screen.getByText('跟随系统 · 中文')).toBeTruthy();
    expect(screen.getByTestId('theme-mode')).toBeTruthy();
    expect(screen.getByTestId('language-mode')).toBeTruthy();

    fireEvent.press(screen.getByTestId('theme-mode-option-dark'));
    expect(mockSetMode).toHaveBeenCalledWith('dark');

    fireEvent.press(screen.getByTestId('language-mode-option-en'));
    expect(mockChangeLanguage).toHaveBeenCalledWith('en');
  });
});
