import { forwardRef, useMemo } from 'react';
import {
  SafeAreaView as RNSafeAreaView,
  type Edge,
  type EdgeMode,
  type Edges,
  type NativeSafeAreaViewInstance,
  type SafeAreaViewProps,
} from 'react-native-safe-area-context';

/**
 * Normalizes `SafeAreaView` `edges` prop into an explicit four-edge record.
 *
 * Workaround for `react-native-safe-area-context@4.12.0` (`SafeAreaView.web.tsx`),
 * where passing a partial edge array such as `['left', 'right']` leaves omitted
 * edges `undefined` and causes Web `SafeAreaView` to fall through to `'additive'`
 * instead of `'off'`.
 */
export function normalizeSafeAreaEdges(edges?: Edges): Record<Edge, EdgeMode> {
  if (edges == null) {
    return { top: 'additive', right: 'additive', bottom: 'additive', left: 'additive' };
  }

  if (Array.isArray(edges)) {
    const edgeSet = new Set(edges);
    return {
      top: edgeSet.has('top') ? 'additive' : 'off',
      right: edgeSet.has('right') ? 'additive' : 'off',
      bottom: edgeSet.has('bottom') ? 'additive' : 'off',
      left: edgeSet.has('left') ? 'additive' : 'off',
    };
  }

  const record = edges as Exclude<Edges, readonly Edge[]>;
  return {
    top: record.top ?? 'off',
    right: record.right ?? 'off',
    bottom: record.bottom ?? 'off',
    left: record.left ?? 'off',
  };
}

/**
 * Drop-in `SafeAreaView` wrapper that normalizes `edges` to explicit `'off'` /
 * `'additive'` / `'maximum'` modes on every edge so omitted edges are never
 * inadvertently applied on Web (`react-native-safe-area-context@4.12.0`).
 */
export const SafeAreaView = forwardRef<NativeSafeAreaViewInstance, SafeAreaViewProps>(
  function SafeAreaView({ edges, ...rest }, ref) {
    const normalizedEdges = useMemo(() => normalizeSafeAreaEdges(edges), [edges]);

    if (ref != null) {
      return <RNSafeAreaView ref={ref} edges={normalizedEdges} {...rest} />;
    }

    return <RNSafeAreaView edges={normalizedEdges} {...rest} />;
  },
);
