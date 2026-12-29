import { MEDIAPIPE_LANDMARK } from './types';
import type {
  ActiveSide,
  FormLiftFamily,
  NormalizedLandmark,
  Point2D,
  PoseFrame,
  SmoothedSideJoints,
} from './types';

const MIN_LANDMARK_COUNT = 29;
const DEFAULT_VISIBILITY = 0.5;
const DEFAULT_MARGIN = 0.12;
const DEFAULT_MIN_HOLD_FRAMES = 10;
const SQUAT_WRIST_VISIBILITY_THRESHOLD = 0.35;
const EPSILON = 1e-9;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Converts a normalized [0,1] landmark into pixel space using the actual
 * frame dimensions so aspect-ratio differences (9:16 vs 16:9) never distort
 * distances or joint angles.
 */
export function toPixelPoint(
  lm: NormalizedLandmark,
  width: number,
  height: number
): Point2D {
  return {
    x: lm.x * width,
    y: lm.y * height,
  };
}

/**
 * Euclidean distance between two points in pixel space.
 */
export function distance2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Interior angle (in degrees, [0, 180]) at `vertex` formed by segments
 * vertex->a and vertex->c. Returns 180 when either segment is degenerate.
 */
export function calculateJointAngleDeg(
  a: Point2D,
  vertex: Point2D,
  c: Point2D
): number {
  const ax = a.x - vertex.x;
  const ay = a.y - vertex.y;
  const cx = c.x - vertex.x;
  const cy = c.y - vertex.y;

  const lenA = Math.hypot(ax, ay);
  const lenC = Math.hypot(cx, cy);

  if (lenA < EPSILON || lenC < EPSILON) {
    return 180;
  }

  const dot = ax * cx + ay * cy;
  const cos = clamp(dot / (lenA * lenC), -1, 1);

  return Math.acos(cos) * RAD_TO_DEG;
}

/**
 * Angle (in degrees, [0, 180]) between the vector base->tip and the upward
 * vertical vector (0, -1) — pixel Y increases downward, so "up" is -Y.
 * Upright torso (shoulder directly above hip) => 0°, horizontal => 90°.
 */
export function calculateAngleFromVerticalDeg(
  base: Point2D,
  tip: Point2D
): number {
  const dx = tip.x - base.x;
  const dy = tip.y - base.y;

  const len = Math.hypot(dx, dy);
  if (len < EPSILON) {
    return 180;
  }

  // Dot product with upward vertical (0, -1) is -dy.
  const cos = clamp(-dy / len, -1, 1);

  return Math.acos(cos) * RAD_TO_DEG;
}

/**
 * Average landmark visibility for the given side across shoulder, hip, knee
 * and ankle. Missing visibility values default to 0.5.
 */
export function computeSideVisibility(
  landmarks: NormalizedLandmark[],
  side: ActiveSide,
  liftFamily?: FormLiftFamily,
): number {
  if (!landmarks || landmarks.length < MIN_LANDMARK_COUNT) {
    return 0;
  }

  const indices =
    liftFamily === 'bench'
      ? side === 'left'
        ? [
            MEDIAPIPE_LANDMARK.LEFT_SHOULDER,
            MEDIAPIPE_LANDMARK.LEFT_ELBOW,
            MEDIAPIPE_LANDMARK.LEFT_WRIST,
          ]
        : [
            MEDIAPIPE_LANDMARK.RIGHT_SHOULDER,
            MEDIAPIPE_LANDMARK.RIGHT_ELBOW,
            MEDIAPIPE_LANDMARK.RIGHT_WRIST,
          ]
      : side === 'left'
        ? [
            MEDIAPIPE_LANDMARK.LEFT_SHOULDER,
            MEDIAPIPE_LANDMARK.LEFT_HIP,
            MEDIAPIPE_LANDMARK.LEFT_KNEE,
            MEDIAPIPE_LANDMARK.LEFT_ANKLE,
          ]
        : [
            MEDIAPIPE_LANDMARK.RIGHT_SHOULDER,
            MEDIAPIPE_LANDMARK.RIGHT_HIP,
            MEDIAPIPE_LANDMARK.RIGHT_KNEE,
            MEDIAPIPE_LANDMARK.RIGHT_ANKLE,
          ];

  let total = 0;
  for (const idx of indices) {
    const lm = landmarks[idx];
    total += lm?.visibility ?? DEFAULT_VISIBILITY;
  }

  return total / indices.length;
}

/**
 * Stateful, hysteresis-based selector that picks which body side is tracked.
 *
 * - First frame: picks whichever side has higher visibility.
 * - Subsequent frames: only switches to the opposite side when it beats the
 *   current side by more than `margin` for `minHoldFrames` consecutive frames.
 */
export class ActiveSideSelector {
  private readonly margin: number;
  private readonly minHoldFrames: number;
  private readonly liftFamily?: FormLiftFamily;

  private currentSide: ActiveSide | null = null;
  private challenger: ActiveSide | null = null;
  private challengerFrames = 0;

  constructor(
    margin: number = DEFAULT_MARGIN,
    minHoldFrames: number = DEFAULT_MIN_HOLD_FRAMES,
    liftFamily?: FormLiftFamily,
  ) {
    this.margin = margin;
    this.minHoldFrames = Math.max(1, Math.floor(minHoldFrames));
    this.liftFamily = liftFamily;
  }

  select(landmarks: NormalizedLandmark[]): ActiveSide {
    const leftVis = computeSideVisibility(landmarks, 'left', this.liftFamily);
    const rightVis = computeSideVisibility(landmarks, 'right', this.liftFamily);

    if (this.currentSide === null) {
      this.currentSide = leftVis >= rightVis ? 'left' : 'right';
      this.challenger = null;
      this.challengerFrames = 0;
      return this.currentSide;
    }

    const currentVis = this.currentSide === 'left' ? leftVis : rightVis;
    const otherSide: ActiveSide = this.currentSide === 'left' ? 'right' : 'left';
    const otherVis = this.currentSide === 'left' ? rightVis : leftVis;

    if (otherVis - currentVis > this.margin) {
      if (this.challenger === otherSide) {
        this.challengerFrames += 1;
      } else {
        this.challenger = otherSide;
        this.challengerFrames = 1;
      }

      if (this.challengerFrames >= this.minHoldFrames) {
        this.currentSide = otherSide;
        this.challenger = null;
        this.challengerFrames = 0;
      }
    } else {
      this.challenger = null;
      this.challengerFrames = 0;
    }

    return this.currentSide;
  }

  getCurrentSide(): ActiveSide {
    return this.currentSide ?? 'left';
  }

  reset(): void {
    this.currentSide = null;
    this.challenger = null;
    this.challengerFrames = 0;
  }
}

/**
 * Extracts the tracked side's joints in pixel space from a pose frame and
 * derives a bar proxy point tailored to the lift family.
 */
export function extractSideJoints(
  frame: PoseFrame,
  side: ActiveSide,
  liftFamily: FormLiftFamily
): SmoothedSideJoints | null {
  const landmarks = frame.landmarks;
  if (!landmarks || landmarks.length < MIN_LANDMARK_COUNT) {
    return null;
  }

  const width = frame.videoWidth;
  const height = frame.videoHeight;

  const idx =
    side === 'left'
      ? {
          shoulder: MEDIAPIPE_LANDMARK.LEFT_SHOULDER,
          elbow: MEDIAPIPE_LANDMARK.LEFT_ELBOW,
          wrist: MEDIAPIPE_LANDMARK.LEFT_WRIST,
          hip: MEDIAPIPE_LANDMARK.LEFT_HIP,
          knee: MEDIAPIPE_LANDMARK.LEFT_KNEE,
          ankle: MEDIAPIPE_LANDMARK.LEFT_ANKLE,
        }
      : {
          shoulder: MEDIAPIPE_LANDMARK.RIGHT_SHOULDER,
          elbow: MEDIAPIPE_LANDMARK.RIGHT_ELBOW,
          wrist: MEDIAPIPE_LANDMARK.RIGHT_WRIST,
          hip: MEDIAPIPE_LANDMARK.RIGHT_HIP,
          knee: MEDIAPIPE_LANDMARK.RIGHT_KNEE,
          ankle: MEDIAPIPE_LANDMARK.RIGHT_ANKLE,
        };

  const noseLm = landmarks[MEDIAPIPE_LANDMARK.NOSE];
  const shoulderLm = landmarks[idx.shoulder];
  const elbowLm = landmarks[idx.elbow];
  const wristLm = landmarks[idx.wrist];
  const hipLm = landmarks[idx.hip];
  const kneeLm = landmarks[idx.knee];
  const ankleLm = landmarks[idx.ankle];

  const head = toPixelPoint(noseLm, width, height);
  const shoulder = toPixelPoint(shoulderLm, width, height);
  const elbow = toPixelPoint(elbowLm, width, height);
  const wrist = toPixelPoint(wristLm, width, height);
  const hip = toPixelPoint(hipLm, width, height);
  const knee = toPixelPoint(kneeLm, width, height);
  const ankle = toPixelPoint(ankleLm, width, height);

  let barProxy: Point2D;
  if (liftFamily === 'squat') {
    // In side-view barbell squats, bumper plates routinely occlude the near wrist;
    // the shoulder sits directly beneath the bar and tracks far more cleanly.
    barProxy = shoulder;
  } else if (liftFamily === 'bench') {
    // In front/oblique bench press angles, averaging both clearly visible wrists
    // tracks the barbell center cleanly even when arms are asymmetric in perspective.
    const lwLm = landmarks[MEDIAPIPE_LANDMARK.LEFT_WRIST];
    const rwLm = landmarks[MEDIAPIPE_LANDMARK.RIGHT_WRIST];
    const lwVis = lwLm?.visibility ?? DEFAULT_VISIBILITY;
    const rwVis = rwLm?.visibility ?? DEFAULT_VISIBILITY;
    const lwPt = toPixelPoint(lwLm, width, height);
    const rwPt = toPixelPoint(rwLm, width, height);
    const bothAboveHips = lwPt.y < hip.y && rwPt.y < hip.y;
    if (lwVis >= 0.5 && rwVis >= 0.5 && bothAboveHips) {
      barProxy = midpoint(lwPt, rwPt);
    } else {
      barProxy = wrist;
    }
  } else {
    barProxy = wrist;
  }

  let confidence = computeSideVisibility(landmarks, side, liftFamily);
  if (liftFamily === 'bench' && wrist.y > hip.y + 15) {
    confidence *= 0.25;
  }

  return {
    side,
    confidence,
    head,
    shoulder,
    elbow,
    wrist,
    hip,
    knee,
    ankle,
    barProxy,
  };
}

/**
 * Normalizes a raw lift name to a supported form-analysis lift family.
 */
export function normalizeLiftFamily(raw?: string | null): FormLiftFamily {
  if (typeof raw !== 'string') {
    return 'generic';
  }

  switch (raw.trim().toLowerCase()) {
    case 'squat':
      return 'squat';
    case 'bench':
      return 'bench';
    case 'deadlift':
      return 'deadlift';
    default:
      return 'generic';
  }
}

function midpoint(a: Point2D, b: Point2D): Point2D {
  return {
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  };
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
