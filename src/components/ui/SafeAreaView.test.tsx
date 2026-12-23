import React from 'react';
import { Text } from 'react-native';
import { render } from '@testing-library/react-native';
import { SafeAreaView as RNSafeAreaView } from 'react-native-safe-area-context';

import { SafeAreaView, normalizeSafeAreaEdges } from './SafeAreaView';

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context');
  return {
    ...actual,
    SafeAreaView: jest.fn(({ children }: { children?: React.ReactNode }) => children ?? null),
  };
});

describe('normalizeSafeAreaEdges', () => {
  it('returns additive for all edges when edges is undefined', () => {
    expect(normalizeSafeAreaEdges(undefined)).toEqual({
      top: 'additive',
      right: 'additive',
      bottom: 'additive',
      left: 'additive',
    });
  });

  it("normalizes ['left', 'right'] with omitted edges set to 'off'", () => {
    expect(normalizeSafeAreaEdges(['left', 'right'])).toEqual({
      top: 'off',
      right: 'additive',
      bottom: 'off',
      left: 'additive',
    });
  });

  it("normalizes ['left', 'right', 'bottom'] with top set to 'off'", () => {
    expect(normalizeSafeAreaEdges(['left', 'right', 'bottom'])).toEqual({
      top: 'off',
      right: 'additive',
      bottom: 'additive',
      left: 'additive',
    });
  });

  it("normalizes ['top', 'bottom'] with left and right set to 'off'", () => {
    expect(normalizeSafeAreaEdges(['top', 'bottom'])).toEqual({
      top: 'additive',
      right: 'off',
      bottom: 'additive',
      left: 'off',
    });
  });

  it("normalizes [] with all edges set to 'off'", () => {
    expect(normalizeSafeAreaEdges([])).toEqual({
      top: 'off',
      right: 'off',
      bottom: 'off',
      left: 'off',
    });
  });

  it("normalizes partial edge record { top: 'maximum' } with omitted edges set to 'off'", () => {
    expect(normalizeSafeAreaEdges({ top: 'maximum' })).toEqual({
      top: 'maximum',
      right: 'off',
      bottom: 'off',
      left: 'off',
    });
  });
});

describe('SafeAreaView', () => {
  beforeEach(() => {
    (RNSafeAreaView as unknown as jest.Mock).mockClear();
  });

  it('renders and passes explicit normalized edges to the underlying SafeAreaView', () => {
    const { getByText } = render(
      <SafeAreaView edges={['left', 'right']} testID="safe-area">
        <Text>Content</Text>
      </SafeAreaView>,
    );

    expect(getByText('Content')).toBeTruthy();
    expect(RNSafeAreaView).toHaveBeenCalledTimes(1);
    const [props] = (RNSafeAreaView as unknown as jest.Mock).mock.calls[0];
    expect(props.edges).toEqual({
      top: 'off',
      right: 'additive',
      bottom: 'off',
      left: 'additive',
    });
    expect(props.testID).toBe('safe-area');
  });
});
