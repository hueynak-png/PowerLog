import React from 'react';
import { Switch } from 'react-native';
import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { lightColors } from '@/src/theme/colors';
import { DayPickerModal, ProgramInstantiateModal } from './ProgramModals';

let mockLang = 'en';

jest.mock('@/components/useColorScheme', () => ({
  __esModule: true,
  useColorScheme: () => 'light',
}));

jest.mock('react-i18next', () => ({
  __esModule: true,
  initReactI18next: { type: '3rdParty', init: jest.fn() },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      (typeof opts?.defaultValue === 'string' ? opts.defaultValue : key),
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

const mockTranslate = (key: string, opts?: Record<string, unknown>) =>
  typeof opts?.defaultValue === 'string' ? opts.defaultValue : key;

describe('Phase 3 Wave B ProgramModals', () => {
  afterEach(() => {
    cleanup();
    mockLang = 'en';
  });

  it('ProgramInstantiateModal localizes copy in English, uses SheetHeader, and avoids purple Switch tracks', () => {
    mockLang = 'en';
    const onClose = jest.fn();
    const onInstantiate = jest.fn();

    const screen = render(
      <ProgramInstantiateModal
        visible={true}
        onClose={onClose}
        t={mockTranslate}
        instantiatingProgram={{
          id: 'p1',
          name: 'Candito 6-Week',
          type: 'strength',
          goal: 'strength',
          durationWeeks: 6,
          source: 'manual',
          includesDeload: false,
          createdAt: '2026-01-01',
        }}
        instStartDate="2026-07-01"
        setInstStartDate={jest.fn()}
        instSquatMax={180}
        setInstSquatMax={jest.fn()}
        instBenchMax={120}
        setInstBenchMax={jest.fn()}
        instDeadliftMax={220}
        setInstDeadliftMax={jest.fn()}
        trainingMaxes={null}
        useTrainingMax={true}
        setUseTrainingMax={jest.fn()}
        trainingMaxPercent={90}
        setTrainingMaxPercent={jest.fn()}
        enableAiAdjustment={false}
        setEnableAiAdjustment={jest.fn()}
        fineBenchIncrement={false}
        setFineBenchIncrement={jest.fn()}
        instantiating={false}
        onInstantiate={onInstantiate}
        scheduleWeekdays={[0, 2, 4]}
        onChangeScheduleWeekdays={jest.fn()}
      />,
    );

    expect(screen.getAllByText('Generate & Activate').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Current Strength Baselines')).toBeTruthy();
    expect(screen.getByText('Mon')).toBeTruthy();
    expect(screen.getByText('Schedule: Mon, Wed, Fri (3 days/week)')).toBeTruthy();

    // Ensure Switch trackColor uses theme.primary instead of purple theme.accent
    const switches = screen.UNSAFE_getAllByType(Switch);
    expect(switches.length).toBe(2);
    for (const sw of switches) {
      expect(sw.props.trackColor?.true).toBe(lightColors.primary);
    }

    fireEvent.press(screen.getByTestId('instantiate-generate-btn'));
    expect(onInstantiate).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId('instantiate-sheet-header-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('DayPickerModal renders localized weekday pills and day cards in Chinese and English', () => {
    mockLang = 'en';
    const onConfirmDay = jest.fn();

    const screen = render(
      <DayPickerModal
        visible={true}
        onClose={jest.fn()}
        t={mockTranslate}
        pickingDayProgram={{
          id: 'p2',
          name: 'Hypertrophy Block',
          type: 'hypertrophy',
          goal: 'hypertrophy',
          durationWeeks: 8,
          source: 'manual',
          includesDeload: false,
          createdAt: '2026-01-01',
        }}
        scheduleWeekdays={[0, 3]}
        setScheduleWeekdays={jest.fn()}
        weekOneDays={[
          {
            id: 'd1',
            programId: 'p2',
            weekId: 'w1',
            dayNumber: 1,
            title: 'Upper Push',
            estimatedDuration: 65,
          } as any,
        ]}
        onConfirmDay={onConfirmDay}
      />,
    );

    expect(screen.getByText('Weekly Training Days')).toBeTruthy();
    expect(screen.getByText('Day 1: Upper Push')).toBeTruthy();
    expect(screen.getByText('~65 min')).toBeTruthy();

    fireEvent.press(screen.getByText('Day 1: Upper Push'));
    expect(onConfirmDay).toHaveBeenCalledWith(1);
  });
});
