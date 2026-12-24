import React from 'react';
import { Animated, Text } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import {
  AnimatedSheet,
  ProgressRing,
  ScreenTransition,
  ScrollCollapseHeader,
  SegmentedSlider,
  SlideActionPill,
} from './MotionPrimitives';

jest.mock('@/components/useColorScheme', () => ({
  useColorScheme: () => 'light',
}));

describe('ProgressRing', () => {
  it('renders progressbar with expected percentage value', () => {
    const { getByTestId } = render(
      <ProgressRing progress={0.65} size={48} strokeWidth={4} testID="ring" />,
    );

    const ring = getByTestId('ring');
    expect(ring.props.accessibilityRole).toBe('progressbar');
    expect(ring.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 65 });
  });

  it('clamps out-of-range progress values between 0 and 100', () => {
    const { getByTestId, rerender } = render(
      <ProgressRing progress={-0.4} testID="ring" />,
    );
    expect(getByTestId('ring').props.accessibilityValue.now).toBe(0);

    rerender(<ProgressRing progress={1.75} testID="ring" />);
    expect(getByTestId('ring').props.accessibilityValue.now).toBe(100);
  });
});

describe('SegmentedSlider', () => {
  const options = [
    { value: 'day' as const, label: 'Day' },
    { value: 'week' as const, label: 'Week' },
    { value: 'month' as const, label: 'Month' },
  ];

  it('renders options and updates value when selecting another option', () => {
    const handleChange = jest.fn();

    function ControlledWrapper() {
      const [selected, setSelected] = React.useState<'day' | 'week' | 'month'>('day');
      return (
        <SegmentedSlider
          options={options}
          value={selected}
          onChange={(next) => {
            setSelected(next);
            handleChange(next);
          }}
          testID="range-slider"
        />
      );
    }

    const { getByTestId, getByText } = render(<ControlledWrapper />);

    expect(getByText('Day')).toBeTruthy();
    expect(getByText('Week')).toBeTruthy();
    expect(getByText('Month')).toBeTruthy();
    expect(getByTestId('range-slider-option-day').props.accessibilityState.selected).toBe(true);
    expect(getByTestId('range-slider-option-week').props.accessibilityState.selected).toBe(false);

    fireEvent.press(getByTestId('range-slider-option-week'));

    expect(handleChange).toHaveBeenCalledWith('week');
    expect(getByTestId('range-slider-option-day').props.accessibilityState.selected).toBe(false);
    expect(getByTestId('range-slider-option-week').props.accessibilityState.selected).toBe(true);
  });
});

describe('ScreenTransition', () => {
  it('renders children cleanly across all variants without NavigationContext', () => {
    const variants = ['tab', 'push', 'modal', 'celebrate'] as const;

    for (const variant of variants) {
      const { getByText, unmount } = render(
        <ScreenTransition variant={variant} testID={`transition-${variant}`}>
          <Text>{`Content-${variant}`}</Text>
        </ScreenTransition>,
      );

      expect(getByText(`Content-${variant}`)).toBeTruthy();
      unmount();
    }
  });
});

describe('SlideActionPill', () => {
  it('renders label and triggers onConfirm on accessibility activate action', () => {
    const onConfirm = jest.fn();
    const { getByText, getByTestId, unmount } = render(
      <SlideActionPill
        label="Slide to complete"
        confirmLabel="Completed"
        onConfirm={onConfirm}
        testID="complete-workout-btn"
      />,
    );

    expect(getByText('Slide to complete')).toBeTruthy();

    const pill = getByTestId('complete-workout-btn');
    expect(pill.props.accessibilityState).toEqual({ disabled: false, busy: false });

    fireEvent(pill, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(getByText('Completed')).toBeTruthy();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('respects disabled state and prevents confirmation', () => {
    const onConfirm = jest.fn();
    const { getByText, getByTestId } = render(
      <SlideActionPill
        label="Slide to complete"
        onConfirm={onConfirm}
        disabled
        testID="disabled-slider"
      />,
    );

    expect(getByText('Slide to complete')).toBeTruthy();
    const pill = getByTestId('disabled-slider');
    expect(pill.props.accessibilityState).toEqual({ disabled: true, busy: false });

    fireEvent(pill, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('respects loading state and prevents duplicate confirmation', () => {
    const onConfirm = jest.fn();
    const { getByTestId } = render(
      <SlideActionPill
        label="Saving..."
        onConfirm={onConfirm}
        loading
        testID="loading-slider"
      />,
    );

    const pill = getByTestId('loading-slider');
    expect(pill.props.accessibilityState).toEqual({ disabled: true, busy: true });

    fireEvent(pill, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe('ScrollCollapseHeader', () => {
  it('renders transparent box-none header when scrollY is below 24', () => {
    const { getByTestId, getByText } = render(
      <ScrollCollapseHeader title="Today" scrollY={0} testID="collapse-header" />,
    );

    const root = getByTestId('collapse-header');
    expect(root.props.pointerEvents).toBe('box-none');
    expect(getByText('Today')).toBeTruthy();
  });

  it('activates interactive header and renders rightSlot when scrolled past 24', () => {
    const { getByTestId, getByText } = render(
      <ScrollCollapseHeader
        title="Analytics"
        scrollY={64}
        rightSlot={<Text>Action</Text>}
        testID="collapse-header"
      />,
    );

    const root = getByTestId('collapse-header');
    expect(root.props.pointerEvents).toBe('auto');
    expect(getByText('Analytics')).toBeTruthy();
    expect(getByText('Action')).toBeTruthy();
  });

  it('supports Animated.Value scrollY cleanly', () => {
    const scrollY = new Animated.Value(0);
    const { getByTestId, getByText } = render(
      <ScrollCollapseHeader title="Program" scrollY={scrollY} testID="collapse-header" />,
    );

    expect(getByTestId('collapse-header').props.pointerEvents).toBe('box-none');
    expect(getByText('Program')).toBeTruthy();
  });
});

describe('AnimatedSheet', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders sheet content when visible and unmounts cleanly after exit transition', () => {
    const onClose = jest.fn();
    const { getByText, queryByText, rerender, unmount } = render(
      <AnimatedSheet visible onClose={onClose} testID="sheet">
        <Text>Sheet Body</Text>
      </AnimatedSheet>,
    );

    expect(getByText('Sheet Body')).toBeTruthy();

    rerender(
      <AnimatedSheet visible={false} onClose={onClose} testID="sheet">
        <Text>Sheet Body</Text>
      </AnimatedSheet>,
    );

    act(() => {
      jest.advanceTimersByTime(400);
    });

    expect(queryByText('Sheet Body')).toBeNull();
    unmount();
  });
});
