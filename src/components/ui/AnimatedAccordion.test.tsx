import * as React from 'react';
import { Text } from 'react-native';
import { act, render } from '@testing-library/react-native';

import { AnimatedAccordion } from './AnimatedAccordion';

describe('AnimatedAccordion', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders children when expanded and keeps them mounted when collapsed by default', () => {
    const { getByText, queryByText, rerender } = render(
      <AnimatedAccordion expanded>
        <Text>Accordion content</Text>
      </AnimatedAccordion>,
    );

    expect(getByText('Accordion content')).toBeTruthy();

    rerender(
      <AnimatedAccordion expanded={false}>
        <Text>Accordion content</Text>
      </AnimatedAccordion>,
    );

    expect(queryByText('Accordion content')).toBeTruthy();
  });

  it('mounts and unmounts children when unmountOnCollapse is enabled', () => {
    jest.useFakeTimers();

    const { getByText, queryByText, rerender } = render(
      <AnimatedAccordion expanded={false} unmountOnCollapse>
        <Text>Accordion content</Text>
      </AnimatedAccordion>,
    );

    expect(queryByText('Accordion content')).toBeNull();

    rerender(
      <AnimatedAccordion expanded unmountOnCollapse>
        <Text>Accordion content</Text>
      </AnimatedAccordion>,
    );

    expect(getByText('Accordion content')).toBeTruthy();

    rerender(
      <AnimatedAccordion expanded={false} unmountOnCollapse>
        <Text>Accordion content</Text>
      </AnimatedAccordion>,
    );

    act(() => {
      jest.advanceTimersByTime(500);
    });

    expect(queryByText('Accordion content')).toBeNull();
  });
});
