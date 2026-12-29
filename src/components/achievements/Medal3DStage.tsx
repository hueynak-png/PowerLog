/**
 * Medal3DStage — React Native (iOS/Android) counterpart of `Medal3DStage.web.tsx`.
 *
 * Renders an `AchievementMedalArt` on a perspective stage that can be spun by a
 * horizontal pan gesture or by bumping the `flipTrigger` prop. Each trigger
 * smoothly flips the medal 180° (`0.5` turns) to the opposite face, with the
 * front/back artwork swapping as the medal passes through edge-on.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  type PanResponderGestureState,
} from 'react-native';
import { AchievementMedalArt } from './AchievementMedalArt';
import type { MedalDesignSpec } from './medalThemes';

/** Which face of the medal is currently visible. */
export type MedalFacing = 'front' | 'back';

export interface Medal3DStageProps {
  spec: MedalDesignSpec;
  unlocked: boolean;
  size?: number;
  isDark?: boolean;
  achievedDate?: string | null;
  formattedValue?: string;
  progressPct?: number;
  verifiedLabel?: string;
  lockedLabel?: string;
  flipTrigger?: number;
  onFacingChange?: (facing: 'front' | 'back') => void;
}

const DEFAULT_SIZE = 220;
const PERSPECTIVE = 1000;
const FLIP_DURATION_MS = 780;
/** Logical pixels of horizontal drag that make up one full 360° turn. */
const DRAG_PIXELS_PER_TURN = 280;
/** Fling projection window (ms) applied on release. */
const FLING_PROJECTION_MS = 160;
/** Rest positions: half turns — 0 === front, 0.5 === back, 1 === front, … */
const SNAP_STEP = 0.5;
/** Minimum horizontal travel before the stage claims the gesture. */
const DRAG_SLOP = 6;

/** Fractional part of a turn value, safe for negative rotations. */
function fractionalTurn(value: number): number {
  return value - Math.floor(value);
}

/**
 * Front is visible for the outer half of each turn and back for the inner half,
 * i.e. the face changes at 90° (0.25 turns) and 270° (0.75 turns) — exactly
 * where the medal is edge-on. Works for both spin directions.
 */
function facingForTurn(value: number): MedalFacing {
  const frac = fractionalTurn(value);
  return frac >= 0.25 && frac < 0.75 ? 'back' : 'front';
}

export function Medal3DStage({
  spec,
  unlocked,
  size = DEFAULT_SIZE,
  isDark = false,
  achievedDate = null,
  formattedValue,
  progressPct,
  verifiedLabel,
  lockedLabel,
  flipTrigger = 0,
  onFacingChange,
}: Medal3DStageProps): React.ReactElement {
  // Rotation expressed in turns: 1 === one full 360° revolution.
  const spin = useRef(new Animated.Value(0)).current;
  const spinValueRef = useRef<number>(0);
  const dragOriginRef = useRef<number>(0);

  const [facing, setFacing] = useState<MedalFacing>('front');
  const facingRef = useRef<MedalFacing>('front');

  const onFacingChangeRef = useRef<Medal3DStageProps['onFacingChange']>(onFacingChange);
  useEffect(() => {
    onFacingChangeRef.current = onFacingChange;
  }, [onFacingChange]);

  const applyFacing = useCallback((next: MedalFacing): void => {
    if (facingRef.current === next) {
      return;
    }
    facingRef.current = next;
    setFacing(next);
    const handler = onFacingChangeRef.current;
    if (handler) {
      handler(next);
    }
  }, []);

  const syncFacing = useCallback(
    (value: number): void => {
      applyFacing(facingForTurn(value));
    },
    [applyFacing],
  );

  // Mirror the animated value into JS so gestures and the facing swap can read
  // it synchronously. Listener updates arrive even under the native driver.
  useEffect(() => {
    const listenerId = spin.addListener(({ value }) => {
      spinValueRef.current = value;
      syncFacing(value);
    });
    return () => {
      spin.removeListener(listenerId);
    };
  }, [spin, syncFacing]);

  // Reset the stage whenever a different medal is mounted into it.
  useEffect(() => {
    spin.stopAnimation();
    spin.setValue(0);
    spinValueRef.current = 0;
    applyFacing('front');
  }, [spec.id, spin, applyFacing]);

  /** Smoothly flip 180° (`0.5` turns) between the front and back faces. */
  const runFlip = useCallback((): void => {
    spin.stopAnimation();
    const from = spinValueRef.current;
    const target = from + SNAP_STEP;

    Animated.timing(spin, {
      toValue: target,
      duration: FLIP_DURATION_MS,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished) {
        return;
      }
      spinValueRef.current = target;
      syncFacing(target);
    });
  }, [spin, syncFacing]);

  const lastFlipTriggerRef = useRef<number>(flipTrigger);
  useEffect(() => {
    if (lastFlipTriggerRef.current === flipTrigger) {
      return;
    }
    lastFlipTriggerRef.current = flipTrigger;
    if (flipTrigger > 0) {
      runFlip();
    }
  }, [flipTrigger, runFlip]);

  const settleDrag = useCallback(
    (gesture: PanResponderGestureState): void => {
      const projected =
        dragOriginRef.current +
        (gesture.dx + gesture.vx * FLING_PROJECTION_MS) / DRAG_PIXELS_PER_TURN;
      const snapped = Math.round(projected / SNAP_STEP) * SNAP_STEP;

      Animated.spring(spin, {
        toValue: snapped,
        friction: 9,
        tension: 60,
        overshootClamping: true,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) {
          return;
        }
        spinValueRef.current = snapped;
        syncFacing(snapped);
      });
    },
    [spin, syncFacing],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dx) > DRAG_SLOP &&
          Math.abs(gesture.dx) > Math.abs(gesture.dy),
        onPanResponderGrant: () => {
          spin.stopAnimation();
          dragOriginRef.current = spinValueRef.current;
        },
        onPanResponderMove: (_event, gesture) => {
          const next = dragOriginRef.current + gesture.dx / DRAG_PIXELS_PER_TURN;
          spin.setValue(next);
        },
        onPanResponderRelease: (_event, gesture) => {
          settleDrag(gesture);
        },
        onPanResponderTerminate: (_event, gesture) => {
          settleDrag(gesture);
        },
        onPanResponderTerminationRequest: () => true,
      }),
    [spin, settleDrag],
  );

  // 0deg → 360deg map for the full turn range; `extend` keeps multi-turn drags
  // and flips rotating in the correct direction instead of clamping.
  const rotateY = useMemo(
    () =>
      spin.interpolate({
        inputRange: [0, 1],
        outputRange: ['0deg', '360deg'],
        extrapolate: 'extend',
      }),
    [spin],
  );

  const accessibilityLabel = `${unlocked ? 'Unlocked' : 'Locked'} milestone medal, ${
    facing === 'front' ? 'front' : 'back'
  } face`;

  return (
    <View style={[styles.stage, { width: size, height: size }]} {...panResponder.panHandlers}>
      <Pressable
        onPress={runFlip}
        style={styles.pressArea}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint="Drag horizontally to spin the medal"
      >
        <Animated.View
          style={[
            styles.medal,
            {
              width: size,
              height: size,
              transform: [{ perspective: PERSPECTIVE }, { rotateY }],
            },
          ]}
        >
          <AchievementMedalArt
            spec={spec}
            unlocked={unlocked}
            side={facing}
            mode="3d"
            size={size}
            isDark={isDark}
            achievedDate={achievedDate}
            formattedValue={formattedValue}
            progressPct={progressPct}
            verifiedLabel={verifiedLabel}
            lockedLabel={lockedLabel}
            uidPrefix="stage3d"
          />
        </Animated.View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  medal: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default Medal3DStage;
