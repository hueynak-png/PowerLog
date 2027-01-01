import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { CalendarRescheduleDialog } from './CalendarRescheduleDialog';
import { WeekAgendaList } from './WeekAgendaList';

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

describe('Phase 3 Wave B Calendar Components', () => {
  afterEach(() => {
    cleanup();
    mockLang = 'en';
  });

  it('WeekAgendaList renders 7 days, status badges in English, and handles date/nav presses', () => {
    mockLang = 'en';
    const onPrevWeek = jest.fn();
    const onNextWeek = jest.fn();
    const onSelectDate = jest.fn();

    const weekDates = [
      '2026-07-06',
      '2026-07-07',
      '2026-07-08',
      '2026-07-09',
      '2026-07-10',
      '2026-07-11',
      '2026-07-12',
    ];

    const screen = render(
      <WeekAgendaList
        weekDates={weekDates}
        weekRangeLabel="07-06 – 07-12"
        weekWorkoutsByDate={{
          '2026-07-06': [
            {
              id: 'w1',
              date: '2026-07-06',
              startedAt: '2026-07-06T09:00:00Z',
              endedAt: '2026-07-06T10:15:00Z',
              durationSeconds: 4500,
              totalVolume: 8250,
            } as any,
          ],
        }}
        weekScheduledByDate={{
          '2026-07-08': [
            {
              id: 'pd1',
              title: 'Heavy Squat Day',
              programName: 'Strength Block',
              programId: 'p1',
              weekNumber: 2,
              dayNumber: 2,
              exerciseCount: 4,
            } as any,
          ],
        }}
        weekRestDates={new Set(['2026-07-09'])}
        selectedDate="2026-07-08"
        today="2026-07-07"
        isRangeMode={false}
        rangeStart={null}
        rangeEnd={null}
        onPrevWeek={onPrevWeek}
        onNextWeek={onNextWeek}
        onSelectDate={onSelectDate}
      />,
    );

    expect(screen.getByText('07-06 – 07-12')).toBeTruthy();
    expect(screen.getByText('1 done · 8,250 kg')).toBeTruthy();
    expect(screen.getByText('Heavy Squat Day')).toBeTruthy();
    expect(screen.getByText('Rest')).toBeTruthy();

    fireEvent.press(screen.getByTestId('week-agenda-day-2026-07-06'));
    expect(onSelectDate).toHaveBeenCalledWith('2026-07-06');

    fireEvent.press(screen.getByLabelText('Previous week'));
    expect(onPrevWeek).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByLabelText('Next week'));
    expect(onNextWeek).toHaveBeenCalledTimes(1);
  });

  it('CalendarRescheduleDialog renders bilingual copy, SheetHeader, SegmentedSlider, and quick shifts', () => {
    mockLang = 'en';
    const onClose = jest.fn();
    const onChangeTargetDate = jest.fn();
    const onChangeScope = jest.fn();
    const onConfirm = jest.fn();

    const screen = render(
      <CalendarRescheduleDialog
        visible={true}
        onClose={onClose}
        dayLabel="Week 2 Day 1 · Squat Focus"
        originalDate="2026-07-08"
        targetDate="2026-07-08"
        onChangeTargetDate={onChangeTargetDate}
        scope="single"
        onChangeScope={onChangeScope}
        trainingDaysPerWeek={4}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.getByText('Reschedule Workout')).toBeTruthy();
    expect(screen.getByText('Original date: 2026-07-08')).toBeTruthy();
    expect(screen.getByText('This Day Only')).toBeTruthy();
    expect(screen.getByText('Shift Following')).toBeTruthy();

    fireEvent.press(screen.getByText('+1 Day'));
    expect(onChangeTargetDate).toHaveBeenCalledWith('2026-07-09');

    fireEvent.press(screen.getByTestId('reschedule-scope-option-cascade'));
    expect(onChangeScope).toHaveBeenCalledWith('cascade');

    fireEvent.press(screen.getByText('Confirm Reschedule'));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId('reschedule-dialog-header-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('CalendarRescheduleDialog renders clean Chinese copy when locale is zh-CN', () => {
    mockLang = 'zh-CN';
    const screen = render(
      <CalendarRescheduleDialog
        visible={true}
        onClose={jest.fn()}
        dayLabel="第 2 周 第 1 天 · 深蹲主项"
        originalDate="2026-07-08"
        targetDate="2026-07-09"
        onChangeTargetDate={jest.fn()}
        scope="cascade"
        onChangeScope={jest.fn()}
        trainingDaysPerWeek={3}
        onConfirm={jest.fn()}
      />,
    );

    expect(screen.getByText('调整训练日期')).toBeTruthy();
    expect(screen.getByText('原定日期：2026-07-08')).toBeTruthy();
    expect(screen.getByText('确认调期')).toBeTruthy();
  });
});
