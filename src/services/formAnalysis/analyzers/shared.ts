import { ActiveSideSelector, extractSideJoints } from '../geometry';
import {
  savitzkyGolayDerivative,
  savitzkyGolaySmooth,
} from '../filters';
import type {
  ActiveSide,
  FormLiftFamily,
  Point2D,
  PoseFrame,
  SmoothedSideJoints,
} from '../types';

const SG_WINDOW = 7;
const DEFAULT_FPS = 30;
const MAX_BACKTRACK_FRAMES = 8;
const END_OF_CLIP_RECOVERY_FRAC = 0.75;
const BASELINE_BAND_RATIO = 0.4;

const JOINT_KEYS = [
  'head',
  'shoulder',
  'elbow',
  'wrist',
  'hip',
  'knee',
  'ankle',
  'barProxy',
] as const;

type JointKey = (typeof JOINT_KEYS)[number];

const MIN_PHASE_FRAMES = 4;

interface SegmentOptions {
  enterFrac?: number;
  exitFrac?: number;
  minExcursionFrac?: number;
  minRepMs?: number;
  maxRepMs?: number;
  minEccentricMs?: number;
  minConcentricMs?: number;
}

/**
 * A single pose frame after side selection, smoothing and velocity derivation.
 * All velocities are expressed in pixels per second with POSITIVE meaning the
 * joint is moving UPWARD (pixel Y increases downward, so v = -d(y)/dt).
 */
export interface PreprocessedFrame {
  timestampMs: number;
  joints: SmoothedSideJoints;
  barVelocityY: number;
  hipVelocityY: number;
  shoulderVelocityY: number;
}

/**
 * A candidate repetition window.
 * - top-down lifts (squat / bench): pivotIdx = deepest bottom position
 * - bottom-up lifts (deadlift): pivotIdx = highest lockout position
 */
export interface SegmentedRepWindow {
  startIdx: number;
  pivotIdx: number;
  endIdx: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function numOr(value: number | undefined, fallback: number): number {
  return isFiniteNumber(value) ? value : fallback;
}

function nonNegativeOr(value: number | undefined, fallback: number): number {
  return isFiniteNumber(value) && value >= 0 ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (!isFiniteNumber(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Median of a numeric series. Returns 0 for empty / non-finite-only inputs.
 */
export function median(values: number[]): number {
  return percentile(values, 0.5);
}

/**
 * Linear-interpolated percentile. `p` is clamped to [0, 1].
 */
export function percentile(values: number[], p: number): number {
  if (!Array.isArray(values) || values.length === 0) {
    return 0;
  }

  const clean: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (isFiniteNumber(v)) {
      clean.push(v);
    }
  }

  if (clean.length === 0) {
    return 0;
  }

  clean.sort((a, b) => a - b);

  const clampedP = clamp(isFiniteNumber(p) ? p : 0, 0, 1);
  const index = clampedP * (clean.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);

  if (lower === upper) {
    return clean[lower];
  }

  const frac = index - lower;
  return clean[lower] + (clean[upper] - clean[lower]) * frac;
}

function sanitizeSignal(values: number[]): number[] {
  const n = Array.isArray(values) ? values.length : 0;
  const out = new Array<number>(n);
  let last = 0;
  let hasLast = false;

  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (isFiniteNumber(v)) {
      last = v;
      hasLast = true;
      out[i] = v;
    } else {
      out[i] = hasLast ? last : 0;
    }
  }

  return out;
}

function sanitizeTimestamps(values: number[], length: number): number[] {
  const out = new Array<number>(length);
  const step = 1000 / DEFAULT_FPS;
  let last = 0;

  for (let i = 0; i < length; i++) {
    const raw = Array.isArray(values) ? values[i] : undefined;
    if (isFiniteNumber(raw)) {
      last = raw;
      out[i] = raw;
    } else {
      last = i === 0 ? 0 : last + step;
      out[i] = last;
    }
  }

  return out;
}

/**
 * Runs side selection across all frames, extracts pixel-space side joints,
 * drops unusable frames, smooths every joint coordinate with a
 * Savitzky–Golay filter (window 7) and derives upward joint velocities.
 */
export function preprocessPoseFrames(
  frames: PoseFrame[],
  liftFamily: FormLiftFamily
): {
  activeSide: ActiveSide;
  frames: PreprocessedFrame[];
  avgConfidence: number;
  fps: number;
} {
  const safeFrames = Array.isArray(frames) ? frames : [];
  const selector = new ActiveSideSelector(undefined, undefined, liftFamily);

  const extracted: SmoothedSideJoints[] = [];
  const timestamps: number[] = [];

  const step = 1000 / DEFAULT_FPS;
  let lastTs = 0;

  for (let i = 0; i < safeFrames.length; i++) {
    const frame = safeFrames[i];
    if (!frame || !Array.isArray(frame.landmarks)) {
      continue;
    }

    const side = selector.select(frame.landmarks);
    const joints = extractSideJoints(frame, side, liftFamily);
    if (!joints) {
      continue;
    }

    let ts: number;
    if (isFiniteNumber(frame.timestampMs)) {
      ts = frame.timestampMs;
    } else if (timestamps.length === 0) {
      ts = 0;
    } else {
      ts = lastTs + step;
    }
    lastTs = ts;

    extracted.push(joints);
    timestamps.push(ts);
  }

  const activeSide: ActiveSide = selector.getCurrentSide();

  if (extracted.length === 0) {
    return {
      activeSide,
      frames: [],
      avgConfidence: 0,
      fps: DEFAULT_FPS,
    };
  }

  const count = extracted.length;

  const jointXs: Record<JointKey, number[]> = {
    head: [],
    shoulder: [],
    elbow: [],
    wrist: [],
    hip: [],
    knee: [],
    ankle: [],
    barProxy: [],
  };
  const jointYs: Record<JointKey, number[]> = {
    head: [],
    shoulder: [],
    elbow: [],
    wrist: [],
    hip: [],
    knee: [],
    ankle: [],
    barProxy: [],
  };

  for (let i = 0; i < count; i++) {
    const joints = extracted[i];
    for (let k = 0; k < JOINT_KEYS.length; k++) {
      const key = JOINT_KEYS[k];
      const point = joints[key];
      jointXs[key].push(isFiniteNumber(point?.x) ? point.x : 0);
      jointYs[key].push(isFiniteNumber(point?.y) ? point.y : 0);
    }
  }

  for (let k = 0; k < JOINT_KEYS.length; k++) {
    const key = JOINT_KEYS[k];
    jointXs[key] = savitzkyGolaySmooth(jointXs[key], SG_WINDOW);
    jointYs[key] = savitzkyGolaySmooth(jointYs[key], SG_WINDOW);
  }

  const timestampsSec = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    timestampsSec[i] = timestamps[i] / 1000;
  }

  const negate = (values: number[]): number[] => {
    const out = new Array<number>(values.length);
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      out[i] = isFiniteNumber(v) ? -v : 0;
    }
    return out;
  };

  const barVelocityY = negate(
    savitzkyGolayDerivative(jointYs.barProxy, timestampsSec, SG_WINDOW)
  );
  const hipVelocityY = negate(
    savitzkyGolayDerivative(jointYs.hip, timestampsSec, SG_WINDOW)
  );
  const shoulderVelocityY = negate(
    savitzkyGolayDerivative(jointYs.shoulder, timestampsSec, SG_WINDOW)
  );

  const preprocessed: PreprocessedFrame[] = new Array<PreprocessedFrame>(count);
  let confidenceSum = 0;

  for (let i = 0; i < count; i++) {
    const source = extracted[i];
    const smoothedJoints: SmoothedSideJoints = {
      side: source.side,
      confidence: source.confidence,
      head: { x: jointXs.head[i], y: jointYs.head[i] },
      shoulder: { x: jointXs.shoulder[i], y: jointYs.shoulder[i] },
      elbow: { x: jointXs.elbow[i], y: jointYs.elbow[i] },
      wrist: { x: jointXs.wrist[i], y: jointYs.wrist[i] },
      hip: { x: jointXs.hip[i], y: jointYs.hip[i] },
      knee: { x: jointXs.knee[i], y: jointYs.knee[i] },
      ankle: { x: jointXs.ankle[i], y: jointYs.ankle[i] },
      barProxy: { x: jointXs.barProxy[i], y: jointYs.barProxy[i] },
    };

    confidenceSum += isFiniteNumber(source.confidence) ? source.confidence : 0;

    preprocessed[i] = {
      timestampMs: timestamps[i],
      joints: smoothedJoints,
      barVelocityY: barVelocityY[i] ?? 0,
      hipVelocityY: hipVelocityY[i] ?? 0,
      shoulderVelocityY: shoulderVelocityY[i] ?? 0,
    };
  }

  const deltas: number[] = [];
  for (let i = 1; i < count; i++) {
    const delta = timestamps[i] - timestamps[i - 1];
    if (isFiniteNumber(delta) && delta > 0) {
      deltas.push(delta);
    }
  }

  const medianDelta = median(deltas);
  const estimatedFps =
    medianDelta > 0 ? clamp(1000 / medianDelta, 1, 240) : DEFAULT_FPS;

  const avgConfidence = count > 0 ? confidenceSum / count : 0;

  return {
    activeSide,
    frames: preprocessed,
    avgConfidence,
    fps: estimatedFps,
  };
}

/**
 * Segments reps for top-down lifts (squat, bench press) where the implement
 * starts near the highest point (smallest pixel Y) and descends.
 */
export function segmentTopDownReps(
  signalY: number[],
  timestampsMs: number[],
  refLengthPx: number,
  options?: {
    enterFrac?: number;
    exitFrac?: number;
    minExcursionFrac?: number;
    minRepMs?: number;
    maxRepMs?: number;
  }
): SegmentedRepWindow[] {
  const reps: SegmentedRepWindow[] = [];

  const n = Array.isArray(signalY) ? signalY.length : 0;
  if (n < 3) {
    return reps;
  }

  const ref = isFiniteNumber(refLengthPx) && refLengthPx > 0 ? refLengthPx : 0;
  if (ref <= 0) {
    return reps;
  }

  const opts: SegmentOptions = options ?? {};
  const enterFrac = Math.max(0, numOr(opts.enterFrac, 0.14));
  const exitFrac = Math.max(0, numOr(opts.exitFrac, 0.16));
  const minExcursionFrac = Math.max(0, numOr(opts.minExcursionFrac, 0.35));
  const minRepMs = nonNegativeOr(opts.minRepMs, 750);
  const maxRepMs = Math.max(minRepMs, nonNegativeOr(opts.maxRepMs, 12000));
  const minEccentricMs = nonNegativeOr(opts.minEccentricMs, 300);
  const minConcentricMs = nonNegativeOr(opts.minConcentricMs, 280);

  const signal = sanitizeSignal(signalY);
  const times = sanitizeTimestamps(timestampsMs, n);

  const topY = percentile(signal, 0.15);
  const enterThresh = enterFrac * ref;
  const exitThresh = exitFrac * ref;
  const minExcursion = minExcursionFrac * ref;
  const baselineBand = enterThresh * BASELINE_BAND_RATIO;

  let active = false;
  let startIdx = -1;
  let pivotIdx = -1;
  let passedExitBand = false;
  let lastEndIdx = -1;

  for (let i = 0; i < n; i++) {
    const y = signal[i];

    if (!active) {
      if (y - topY > enterThresh) {
        const minBack = Math.max(
          lastEndIdx + 1,
          i - MAX_BACKTRACK_FRAMES,
          0
        );

        let s = minBack;
        for (let j = i; j >= minBack; j--) {
          if (signal[j] - topY <= baselineBand) {
            s = j;
            break;
          }
        }

        startIdx = s <= i ? s : i;
        pivotIdx = i;
        passedExitBand = y - topY >= exitThresh;
        active = true;
      }
      continue;
    }

    if (y > signal[pivotIdx]) {
      pivotIdx = i;
    }

    if (y - topY >= exitThresh) {
      passedExitBand = true;
    }

    let endIdx = -1;

    if (passedExitBand && y - topY <= exitThresh) {
      endIdx = i;
    } else if (i === n - 1) {
      const descent = signal[pivotIdx] - topY;
      if (descent > 0) {
        const recovered =
          (descent - (y - topY)) / descent;
        if (recovered >= END_OF_CLIP_RECOVERY_FRAC) {
          endIdx = i;
        }
      }
    }

    if (endIdx >= 0) {
      // Refine startIdx backward from pivotIdx so standing rest/breathing
      // before the actual continuous descent is never counted in eccentricMs.
      const repLocalTop = Math.min(signal[startIdx], topY);
      const repDepth = signal[pivotIdx] - repLocalTop;
      let refinedStart = startIdx;
      if (repDepth > 0) {
        const topReleaseY = repLocalTop + repDepth * 0.12;
        for (let j = pivotIdx - 1; j >= startIdx; j--) {
          if (signal[j] <= topReleaseY) {
            refinedStart = j;
            // Walk up to 3 frames further back to catch the exact crest before descent.
            let backSteps = 0;
            while (
              refinedStart > startIdx &&
              backSteps < 3 &&
              signal[refinedStart - 1] < signal[refinedStart]
            ) {
              refinedStart -= 1;
              backSteps += 1;
            }
            break;
          }
        }
      }

      // Refine endIdx slightly forward (up to 4 frames) if the lifter is still
      // finishing lockout upward past the exit threshold.
      let refinedEnd = endIdx;
      let fwdSteps = 0;
      while (
        refinedEnd + 1 < n &&
        fwdSteps < 4 &&
        signal[refinedEnd + 1] < signal[refinedEnd]
      ) {
        refinedEnd += 1;
        fwdSteps += 1;
      }

      const excursion = signal[pivotIdx] - signal[refinedStart];
      const eccentricMs = times[pivotIdx] - times[refinedStart];
      const concentricMs = times[refinedEnd] - times[pivotIdx];
      const durationMs = times[refinedEnd] - times[refinedStart];

      const valid =
        pivotIdx - refinedStart >= MIN_PHASE_FRAMES &&
        refinedEnd - pivotIdx >= MIN_PHASE_FRAMES &&
        excursion >= minExcursion &&
        eccentricMs >= minEccentricMs &&
        concentricMs >= minConcentricMs &&
        durationMs >= minRepMs &&
        durationMs <= maxRepMs;

      if (valid) {
        reps.push({ startIdx: refinedStart, pivotIdx, endIdx: refinedEnd });
        lastEndIdx = refinedEnd;
      }

      active = false;
      startIdx = -1;
      pivotIdx = -1;
      passedExitBand = false;
    }
  }

  return reps;
}

/**
 * Segments reps for bottom-up lifts (deadlift) where the implement starts on
 * the floor (largest pixel Y) and rises to lockout (smallest pixel Y).
 */
export function segmentBottomUpReps(
  signalY: number[],
  timestampsMs: number[],
  refLengthPx: number,
  options?: {
    enterFrac?: number;
    exitFrac?: number;
    minExcursionFrac?: number;
    minRepMs?: number;
    maxRepMs?: number;
    minEccentricMs?: number;
    minConcentricMs?: number;
  }
): SegmentedRepWindow[] {
  const reps: SegmentedRepWindow[] = [];

  const n = Array.isArray(signalY) ? signalY.length : 0;
  if (n < 3) {
    return reps;
  }

  const ref = isFiniteNumber(refLengthPx) && refLengthPx > 0 ? refLengthPx : 0;
  if (ref <= 0) {
    return reps;
  }

  const opts: SegmentOptions = options ?? {};
  const enterFrac = Math.max(0, numOr(opts.enterFrac, 0.14));
  const exitFrac = Math.max(0, numOr(opts.exitFrac, 0.18));
  const minExcursionFrac = Math.max(0, numOr(opts.minExcursionFrac, 0.35));
  const minRepMs = nonNegativeOr(opts.minRepMs, 500);
  const maxRepMs = Math.max(minRepMs, nonNegativeOr(opts.maxRepMs, 12000));
  const minConcentricMs = nonNegativeOr(opts.minConcentricMs, 0);
  const minEccentricMs = nonNegativeOr(opts.minEccentricMs, 0);

  const signal = sanitizeSignal(signalY);
  const times = sanitizeTimestamps(timestampsMs, n);

  const floorY = percentile(signal, 0.9);
  const enterThresh = enterFrac * ref;
  const exitThresh = exitFrac * ref;
  const minExcursion = minExcursionFrac * ref;
  const baselineBand = enterThresh * BASELINE_BAND_RATIO;

  let active = false;
  let startIdx = -1;
  let pivotIdx = -1;
  let passedExitBand = false;
  let lastEndIdx = -1;

  for (let i = 0; i < n; i++) {
    const y = signal[i];

    if (!active) {
      if (floorY - y > enterThresh) {
        const minBack = Math.max(
          lastEndIdx + 1,
          i - MAX_BACKTRACK_FRAMES,
          0
        );

        let s = minBack;
        for (let j = i; j >= minBack; j--) {
          if (floorY - signal[j] <= baselineBand) {
            s = j;
            break;
          }
        }

        startIdx = s <= i ? s : i;
        pivotIdx = i;
        passedExitBand = floorY - y >= exitThresh;
        active = true;
      }
      continue;
    }

    if (y < signal[pivotIdx]) {
      pivotIdx = i;
    }

    if (floorY - y >= exitThresh) {
      passedExitBand = true;
    }

    let endIdx = -1;
    let endOfClip = false;

    if (passedExitBand && floorY - y <= exitThresh) {
      endIdx = i;
    } else if (i === n - 1) {
      endIdx = i;
      endOfClip = true;
    }

    if (endIdx >= 0) {
      const excursion = signal[startIdx] - signal[pivotIdx];
      const concentricMs = times[pivotIdx] - times[startIdx];
      const eccentricMs = times[endIdx] - times[pivotIdx];
      const durationMs = times[endIdx] - times[startIdx];

      const orderOk = endOfClip
        ? pivotIdx > startIdx && endIdx >= pivotIdx
        : pivotIdx > startIdx && endIdx > pivotIdx;

      const valid =
        orderOk &&
        excursion >= minExcursion &&
        concentricMs >= minConcentricMs &&
        (endOfClip || eccentricMs >= minEccentricMs) &&
        durationMs >= minRepMs &&
        durationMs <= maxRepMs;

      if (valid) {
        reps.push({ startIdx, pivotIdx, endIdx });
        lastEndIdx = endIdx;
      }

      active = false;
      startIdx = -1;
      pivotIdx = -1;
      passedExitBand = false;
    }
  }

  return reps;
}

/**
 * Rounds to one decimal place, guarding against NaN/Infinity and -0.
 */
export function round1(v: number): number {
  if (!isFiniteNumber(v)) {
    return 0;
  }
  const rounded = Math.round(v * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Rounds to two decimal places, guarding against NaN/Infinity and -0.
 */
export function round2(v: number): number {
  if (!isFiniteNumber(v)) {
    return 0;
  }
  const rounded = Math.round(v * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}
