import React from 'react';
import { StyleSheet } from 'react-native';
import { cleanup, fireEvent, render } from '@testing-library/react-native';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  Big3StrengthCard,
  type Big3StrengthCardProps,
} from './Big3StrengthCard';

const mockGetAthleteSex = jest.fn(() => 'male' as 'male' | 'female');
const mockSetAthleteSex = jest.fn();

jest.mock('@/src/lib/haptics', () => ({
  __esModule: true,
  triggerHapticSelection: jest.fn(),
}));

jest.mock('@/src/lib/strengthScore', () => {
  const actual = jest.requireActual(
    '@/src/lib/strengthScore',
  ) as typeof import('@/src/lib/strengthScore');
  return {
    __esModule: true,
    ...actual,
    getAthleteSex: () => mockGetAthleteSex(),
    setAthleteSex: (sex: 'male' | 'female') => mockSetAthleteSex(sex),
  };
});

jest.mock('@/src/components/charts/LineChart', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { Text, View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    LineChart: ({ title, data }: { title?: string; data: Array<{ value: number }> }) =>
      ReactLib.createElement(
        View,
        { testID: 'mock-line-chart' },
        ReactLib.createElement(Text, null, title ?? ''),
        ReactLib.createElement(Text, { testID: 'mock-line-chart-count' }, String(data.length)),
      ),
  };
});

jest.mock('@/src/components/workout/BarbellPlateVisualizer', () => {
  const ReactLib = jest.requireActual('react') as typeof import('react');
  const { Text, View } = jest.requireActual('react-native') as typeof import('react-native');
  return {
    __esModule: true,
    BarbellPlateVisualizer: ({
      weightKg,
      subtitle,
    }: {
      weightKg: number | null;
      subtitle?: string;
    }) =>
      ReactLib.createElement(
        View,
        { testID: 'mock-plate-visualizer' },
        ReactLib.createElement(Text, { testID: 'mock-plate-weight' }, `${weightKg ?? 0} kg`),
        subtitle
          ? ReactLib.createElement(Text, { testID: 'mock-plate-subtitle' }, subtitle)
          : null,
      ),
  };
});

const createBaseProps = (
  overrides: Partial<Big3StrengthCardProps> = {},
): Big3StrengthCardProps => ({
  liftValues: {
    squat: 180,
    bench: 120,
    deadlift: 220,
  },
  liftTrends: {
    squat: [
      { date: '2026-01-01', e1rm: 170 },
      { date: '2026-01-15', e1rm: 180 },
    ],
    bench: [
      { date: '2026-01-01', e1rm: 115 },
      { date: '2026-01-15', e1rm: 120 },
    ],
    deadlift: [],
  },
  latestBodyweightKg: 80,
  isZh: true,
  noDataLabel: '暂无数据',
  onConfigureMax: jest.fn(),
  ...overrides,
});

describe('Big3StrengthCard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAthleteSex.mockReturnValue('male');
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Big-3 e1RM KPI, SBD total, strength scores, and tabular-nums in Chinese', () => {
    const { getByTestId, getByText } = render(<Big3StrengthCard {...createBaseProps()} />);

    expect(getByText('卧推预估 1RM')).toBeTruthy();
    const heroValue = getByTestId('big3-hero-e1rm');
    expect(heroValue.props.children).toBe('120 kg');
    const heroStyle = StyleSheet.flatten(heroValue.props.style);
    expect(heroStyle.fontVariant).toEqual(['tabular-nums']);

    expect(getByText('+5.0 kg')).toBeTruthy();
    expect(getByText('520 kg')).toBeTruthy();
    expect(getByTestId('big3-strength-scores')).toBeTruthy();
    expect(getByTestId('mock-line-chart')).toBeTruthy();
    expect(getByTestId('mock-plate-weight').props.children).toBe('120 kg');
  });

  it('renders clean English labels via domainLabels when isZh is false', () => {
    const { getByText } = render(
      <Big3StrengthCard {...createBaseProps({ isZh: false, noDataLabel: 'No data' })} />,
    );

    expect(getByText('Bench Est. 1RM')).toBeTruthy();
    expect(getByText('Squat')).toBeTruthy();
    expect(getByText('Bench')).toBeTruthy();
    expect(getByText('Deadlift')).toBeTruthy();
    expect(getByText('Reset')).toBeTruthy();
  });

  it('adjusts plate preview weight with +/-2.5 kg controls and resets when switching lifts', () => {
    const { getByTestId, queryByTestId, getByText } = render(
      <Big3StrengthCard {...createBaseProps()} />,
    );

    expect(getByTestId('big3-offset-reset').props.accessibilityState?.disabled).toBe(true);

    fireEvent.press(getByTestId('big3-offset-plus'));
    expect(getByTestId('mock-plate-weight').props.children).toBe('122.5 kg');
    expect(getByTestId('mock-plate-subtitle').props.children).toBe('+2.5kg');
    expect(getByTestId('big3-offset-reset').props.accessibilityState?.disabled).toBe(false);

    // Switch to squat -> updates hero value and resets weight offset to 0
    fireEvent.press(getByTestId('big3-lift-slider-option-squat'));
    expect(getByText('深蹲预估 1RM')).toBeTruthy();
    expect(getByTestId('big3-hero-e1rm').props.children).toBe('180 kg');
    expect(getByTestId('mock-plate-weight').props.children).toBe('180 kg');
    expect(queryByTestId('mock-plate-subtitle')).toBeNull();

    // Adjust minus and press Reset explicitly
    fireEvent.press(getByTestId('big3-offset-minus'));
    expect(getByTestId('mock-plate-weight').props.children).toBe('177.5 kg');
    fireEvent.press(getByTestId('big3-offset-reset'));
    expect(getByTestId('mock-plate-weight').props.children).toBe('180 kg');
  });

  it('toggles athlete sex formula and updates DOTS / IPF GL scores', () => {
    const { getByTestId } = render(<Big3StrengthCard {...createBaseProps()} />);

    const maleDots = getByTestId('big3-dots-value').props.children;
    fireEvent.press(getByTestId('big3-sex-toggle'));

    expect(mockSetAthleteSex).toHaveBeenCalledWith('female');
    const femaleDots = getByTestId('big3-dots-value').props.children;
    expect(femaleDots).not.toBe(maleDots);
  });

  it('shows empty states and invokes onConfigureMax when 1RMs are unset', () => {
    const onConfigureMax = jest.fn();
    const { getByTestId, getByText } = render(
      <Big3StrengthCard
        {...createBaseProps({
          liftValues: { squat: null, bench: null, deadlift: null },
          liftTrends: { squat: [], bench: [], deadlift: [] },
          isZh: false,
          noDataLabel: 'No data',
          onConfigureMax,
        })}
      />,
    );

    expect(getByText('1RM Not Set')).toBeTruthy();
    expect(getByTestId('big3-trend-empty')).toBeTruthy();
    expect(getByText('No data')).toBeTruthy();

    const configureBtn = getByTestId('big3-configure-max-btn');
    const configureStyle = StyleSheet.flatten(configureBtn.props.style);
    expect(configureStyle.minHeight).toBeGreaterThanOrEqual(44);

    fireEvent.press(configureBtn);
    expect(onConfigureMax).toHaveBeenCalledTimes(1);
  });

  it('enforces >= 44px touch targets on offset buttons and sex toggle (Rule 5)', () => {
    const { getByTestId } = render(<Big3StrengthCard {...createBaseProps()} />);

    for (const id of [
      'big3-offset-minus',
      'big3-offset-reset',
      'big3-offset-plus',
      'big3-sex-toggle',
    ]) {
      const style = StyleSheet.flatten(getByTestId(id).props.style);
      expect(style.minHeight).toBeGreaterThanOrEqual(44);
    }
  });
});
