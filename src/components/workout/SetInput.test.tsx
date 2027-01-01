import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react-native';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { Keyboard } from 'react-native';

import { SetInput } from './SetInput';
import type { SetInputPendingUpdates, SetInputProps } from './SetInput';

/* -------------------------------------------------------------------------- */
/* Module mocks                                                               */
/* -------------------------------------------------------------------------- */

jest.mock('react-i18next', () => {
  const translations: Record<string, string> = {
    'common.reps': 'reps',
    'setInput.kg': 'kg',
    'setInput.reps': 'reps',
    'setInput.rpe': 'RPE',
    'setInput.rpeRequired': 'RPE*',
    'setInput.setWeight': 'setWeight',
    'setInput.setReps': 'setReps',
    'setInput.setRpe': 'setRpe',
    'setInput.setComplete': 'setComplete',
    'setInput.setUncomplete': 'setUncomplete',
  };

  return {
    __esModule: true,
    useTranslation: () => ({
      t: (key: string) => translations[key] ?? key,
      i18n: { language: 'zh', changeLanguage: () => Promise.resolve() },
    }),
    initReactI18next: { type: '3rdParty', init: () => undefined },
  };
});

jest.mock('@/components/useColorScheme', () => ({
  __esModule: true,
  useColorScheme: () => 'light',
}));

jest.mock('@/src/theme/colors', () => {
  const colors = new Proxy(
    {},
    {
      get: (_target, prop) =>
        typeof prop === 'string' ? `#${prop}` : undefined,
    },
  );

  return {
    __esModule: true,
    useThemeColors: () => colors,
  };
});

jest.mock('@/src/theme/motion', () => ({
  __esModule: true,
  MOTION_EASE: {
    smooth: 'cubic-bezier(0.22, 1, 0.36, 1)',
    spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  },
  useReducedMotion: () => false,
}));

/* -------------------------------------------------------------------------- */
/* Fixtures & helpers                                                         */
/* -------------------------------------------------------------------------- */

type OnUpdate = (field: string, value: number | null | boolean) => void;
type OnCommitCompletion = (
  nextCompleted: boolean,
  pendingUpdates: SetInputPendingUpdates,
) => void;

const renderSetInput = (overrides: Partial<SetInputProps> = {}) => {
  const onUpdate = jest.fn<OnUpdate>(() => {});
  const onCommitCompletion = jest.fn<OnCommitCompletion>(() => {});

  const props: SetInputProps = {
    setNumber: 1,
    actualWeight: null,
    actualReps: null,
    actualRpe: null,
    completed: false,
    onUpdate,
    onCommitCompletion,
    ...overrides,
  };

  const utils = render(<SetInput {...props} />);

  return { ...utils, onUpdate, onCommitCompletion, props };
};

/* -------------------------------------------------------------------------- */
/* Tests                                                                      */
/* -------------------------------------------------------------------------- */

describe('SetInput atomic completion (P0-3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('commits freshly typed RPE without blur in one atomic call', () => {
    const { getByLabelText, getByRole, onUpdate, onCommitCompletion } =
      renderSetInput({
        actualRpe: null,
        rpeRequired: true,
      });

    // 只输入 RPE，不触发 onBlur
    fireEvent.changeText(getByLabelText('setRpe'), '8');
    fireEvent.press(getByRole('checkbox'));

    expect(onCommitCompletion).toHaveBeenCalledTimes(1);
    expect(onCommitCompletion).toHaveBeenCalledWith(true, { actualRpe: 8 });
    // 不允许并发触发 completed 写入
    expect(onUpdate).not.toHaveBeenCalledWith('completed', true);
    expect(onUpdate).not.toHaveBeenCalledWith('completed', false);
  });

  it('omits untouched inputs from pendingUpdates so external RPE is not clobbered', () => {
    const { getByRole, onCommitCompletion, props, rerender } = renderSetInput();

    // 模拟外部 RpeSelector 直接把 actualRpe 写为 8，用户未触碰 RPE 输入框
    rerender(<SetInput {...props} actualRpe={8} />);

    fireEvent.press(getByRole('checkbox'));

    expect(onCommitCompletion).toHaveBeenCalledTimes(1);

    const calls = onCommitCompletion.mock.calls;
    expect(calls).toHaveLength(1);
    const [nextCompleted, pendingUpdates] = calls[0];

    expect(nextCompleted).toBe(true);
    expect(pendingUpdates).not.toHaveProperty('actualRpe');
    expect(Object.keys(pendingUpdates)).toEqual([]);
    expect(pendingUpdates).toEqual({});
  });

  it('collects weight, reps and RPE into a single atomic payload', () => {
    const { getByLabelText, getByRole, onCommitCompletion } = renderSetInput();

    fireEvent.changeText(getByLabelText('setWeight'), '102.5');
    fireEvent.changeText(getByLabelText('setReps'), '5');
    fireEvent.changeText(getByLabelText('setRpe'), '8.5');
    fireEvent.press(getByRole('checkbox'));

    expect(onCommitCompletion).toHaveBeenCalledTimes(1);
    expect(onCommitCompletion).toHaveBeenCalledWith(true, {
      actualWeight: 102.5,
      actualReps: 5,
      actualRpe: 8.5,
    });
  });

  it('uses theme.primaryText for completed checkmark contrast and opens touch RPE picker without popping keyboard', () => {
    const dismissSpy = jest.spyOn(Keyboard, 'dismiss');
    const onFocusRpe = jest.fn();
    const { getByTestId, getByText } = renderSetInput({
      completed: true,
      actualWeight: 140,
      actualReps: 5,
      actualRpe: 8.5,
      onFocusRpe,
    });

    const checkText = getByText('✓');
    const checkStyles = Array.isArray(checkText.props.style)
      ? Object.assign({}, ...checkText.props.style.filter(Boolean))
      : checkText.props.style;
    expect(checkStyles.color).toBe('#primaryText');

    fireEvent.press(getByTestId('set-input-rpe-trigger-1'));
    expect(dismissSpy).toHaveBeenCalled();
    expect(onFocusRpe).toHaveBeenCalledTimes(1);
    dismissSpy.mockRestore();
  });

  it('supports ±2.5kg / ±1 rep quick-adjust steppers and collapsible IPF plate visualizer on spotlight set', () => {
    const { getByTestId, queryByTestId, onUpdate } = renderSetInput({
      isSpotlight: true,
      plannedWeight: 100,
      plannedReps: 5,
      actualWeight: 100,
      actualReps: 5,
    });

    fireEvent.press(getByTestId('set-input-weight-plus-1'));
    expect(onUpdate).toHaveBeenCalledWith('actualWeight', 102.5);

    fireEvent.press(getByTestId('set-input-weight-minus-1'));
    expect(onUpdate).toHaveBeenCalledWith('actualWeight', 100);

    fireEvent.press(getByTestId('set-input-reps-plus-1'));
    expect(onUpdate).toHaveBeenCalledWith('actualReps', 6);

    fireEvent.press(getByTestId('set-input-reps-minus-1'));
    expect(onUpdate).toHaveBeenCalledWith('actualReps', 5);

    expect(queryByTestId('set-input-plates-panel-1')).toBeNull();
    fireEvent.press(getByTestId('set-input-plates-toggle-1'));
    expect(getByTestId('set-input-plates-panel-1')).toBeTruthy();
  });
});
