import type { NormalizedLandmark, PoseFrame } from './types';

/**
 * Subject tracking helpers for multi-pose MediaPipe frames.
 *
 * Gym recordings frequently contain passersby walking across the foreground.
 * A foreground passerby produces a much larger torso (they are physically
 * closer to the camera) and a different hip X / ankle Y than the lifter who
 * stays in the rack for 80-95% of the clip. Everything in this module is pure
 * TypeScript with no external dependencies so it can run in the browser, in a
 * worker, or in tests.
 */

export interface PoseSignature {
  hipX: number;
  hipY: number;
  shoulderX: number;
  shoulderY: number;
  ankleY: number;
  torsoHeight: number;
  confidence: number;
}

export interface RawMultiPoseFrame {
  timestampMs: number;
  videoWidth: number;
  videoHeight: number;
  candidates: NormalizedLandmark[][];
}

/* -------------------------------------------------------------------------- */
/* Landmark indices                                                           */
/* -------------------------------------------------------------------------- */

const MIN_LANDMARK_COUNT = 29;

const LEFT_SHOULDER_INDEX = 11;
const RIGHT_SHOULDER_INDEX = 12;
const LEFT_HIP_INDEX = 23;
const RIGHT_HIP_INDEX = 24;
const LEFT_KNEE_INDEX = 25;
const RIGHT_KNEE_INDEX = 26;
const LEFT_ANKLE_INDEX = 27;
const RIGHT_ANKLE_INDEX = 28;

const SIDE_VISIBILITY_THRESHOLD = 0.45;
const MIN_TORSO_HEIGHT = 0.03;

/* -------------------------------------------------------------------------- */
/* Clustering / gating tuning                                                 */
/* -------------------------------------------------------------------------- */

const CLUSTER_HIP_X_TOLERANCE = 0.14;
const CLUSTER_TORSO_SCALE_TOLERANCE = 0.35;
const CENTER_BIAS_WEIGHT = 0.35;

const ANCHOR_HIP_X_GATE = 0.22;
const ANCHOR_TORSO_SCALE_GATE = 0.45;
const ANCHOR_ANKLE_Y_GATE = 0.25;

const MIN_SCALE_DENOMINATOR = 0.05;
const MAX_STEP_X = 0.22;
const BASE_STEP_X = 0.08;
const STEP_X_PER_SECOND = 0.25;

const COST_HIP_WEIGHT = 2.2;
const COST_SCALE_WEIGHT = 1.5;
const COST_CONTINUITY_WEIGHT = 1.8;
const COST_CONFIDENCE_BONUS = 0.25;

/* -------------------------------------------------------------------------- */
/* Online lock tuning                                                         */
/* -------------------------------------------------------------------------- */

export const LOCK_WARMUP_FRAMES = 8;
const ANCHOR_EMA_ALPHA = 0.02;
const CLEAN_MATCH_CONFIDENCE = 0.5;

/* -------------------------------------------------------------------------- */
/* Internal types + helpers                                                   */
/* -------------------------------------------------------------------------- */

interface SideSample {
  shoulderX: number;
  shoulderY: number;
  hipX: number;
  hipY: number;
  ankleY: number;
  visibility: number;
}

interface SubjectAnchor {
  hipX: number;
  ankleY: number;
  torsoHeight: number;
}

interface CandidateSample {
  landmarks: NormalizedLandmark[];
  sig: PoseSignature;
}

function landmarkVisibility(landmark: NormalizedLandmark): number {
  const value = landmark.visibility;
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function isUsableLandmark(landmark: NormalizedLandmark | undefined): landmark is NormalizedLandmark {
  return !!landmark && Number.isFinite(landmark.x) && Number.isFinite(landmark.y);
}

function sampleSide(
  landmarks: NormalizedLandmark[],
  shoulderIndex: number,
  hipIndex: number,
  kneeIndex: number,
  ankleIndex: number,
): SideSample | null {
  const shoulder = landmarks[shoulderIndex];
  const hip = landmarks[hipIndex];
  const knee = landmarks[kneeIndex];
  const ankle = landmarks[ankleIndex];

  if (
    !isUsableLandmark(shoulder) ||
    !isUsableLandmark(hip) ||
    !isUsableLandmark(knee) ||
    !isUsableLandmark(ankle)
  ) {
    return null;
  }

  const visibility =
    (landmarkVisibility(shoulder) +
      landmarkVisibility(hip) +
      landmarkVisibility(knee) +
      landmarkVisibility(ankle)) /
    4;

  return {
    shoulderX: shoulder.x,
    shoulderY: shoulder.y,
    hipX: hip.x,
    hipY: hip.y,
    ankleY: ankle.y,
    visibility,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function torsoScaleDelta(sig: PoseSignature, anchor: SubjectAnchor): number {
  return (
    Math.abs(sig.torsoHeight - anchor.torsoHeight) /
    Math.max(MIN_SCALE_DENOMINATOR, anchor.torsoHeight)
  );
}

/**
 * Hard passerby rejection gate. A foreground passerby is much bigger in frame
 * (torso scale) and stands on a different vertical line, so both the scale and
 * position gates reject them outright.
 */
function passesAnchorGate(sig: PoseSignature, anchor: SubjectAnchor): boolean {
  if (Math.abs(sig.hipX - anchor.hipX) > ANCHOR_HIP_X_GATE) return false;
  if (torsoScaleDelta(sig, anchor) > ANCHOR_TORSO_SCALE_GATE) return false;
  if (Math.abs(sig.ankleY - anchor.ankleY) > ANCHOR_ANKLE_Y_GATE) return false;
  return true;
}

/**
 * Per-frame continuity gate: the subject's hip cannot teleport horizontally
 * between consecutive analysed frames.
 */
function passesStepGate(
  sig: PoseSignature,
  prevSig: PoseSignature | null,
  prevTimeMs: number | null,
  timestampMs: number,
): boolean {
  if (!prevSig || prevTimeMs == null) return true;
  const dtSeconds = Math.max(0, (timestampMs - prevTimeMs) / 1000);
  const maxStep = Math.min(MAX_STEP_X, BASE_STEP_X + STEP_X_PER_SECOND * dtSeconds);
  return Math.abs(sig.hipX - prevSig.hipX) <= maxStep;
}

function computeMatchCost(
  sig: PoseSignature,
  anchor: SubjectAnchor,
  prevSig: PoseSignature | null,
): number {
  let cost =
    COST_HIP_WEIGHT * Math.abs(sig.hipX - anchor.hipX) +
    COST_SCALE_WEIGHT * torsoScaleDelta(sig, anchor) -
    COST_CONFIDENCE_BONUS * sig.confidence;

  if (prevSig) {
    cost +=
      COST_CONTINUITY_WEIGHT *
      Math.hypot(sig.hipX - prevSig.hipX, sig.hipY - prevSig.hipY);
  }

  return cost;
}

function isCleanAnchorMatch(sig: PoseSignature, anchor: SubjectAnchor): boolean {
  return (
    sig.confidence >= CLEAN_MATCH_CONFIDENCE &&
    Math.abs(sig.hipX - anchor.hipX) <= ANCHOR_HIP_X_GATE * 0.5 &&
    torsoScaleDelta(sig, anchor) <= ANCHOR_TORSO_SCALE_GATE * 0.5 &&
    Math.abs(sig.ankleY - anchor.ankleY) <= ANCHOR_ANKLE_Y_GATE * 0.5
  );
}

/* -------------------------------------------------------------------------- */
/* Signature extraction                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Collapses one MediaPipe pose landmark array into a compact, comparable
 * signature describing where the person is (hip X/Y, shoulder X/Y, ankle Y)
 * and how big they are in frame (torso height), plus a confidence score.
 *
 * Returns `null` when the pose is unusable (too few landmarks, missing joints,
 * or a degenerate torso).
 */
export function computePoseSignature(
  landmarks: NormalizedLandmark[],
): PoseSignature | null {
  if (!landmarks || landmarks.length < MIN_LANDMARK_COUNT) return null;

  const left = sampleSide(
    landmarks,
    LEFT_SHOULDER_INDEX,
    LEFT_HIP_INDEX,
    LEFT_KNEE_INDEX,
    LEFT_ANKLE_INDEX,
  );
  const right = sampleSide(
    landmarks,
    RIGHT_SHOULDER_INDEX,
    RIGHT_HIP_INDEX,
    RIGHT_KNEE_INDEX,
    RIGHT_ANKLE_INDEX,
  );

  if (!left && !right) return null;

  let chosen: SideSample;

  if (
    left &&
    right &&
    left.visibility >= SIDE_VISIBILITY_THRESHOLD &&
    right.visibility >= SIDE_VISIBILITY_THRESHOLD
  ) {
    // Both sides are clearly visible: average them for a stable torso axis.
    chosen = {
      shoulderX: (left.shoulderX + right.shoulderX) / 2,
      shoulderY: (left.shoulderY + right.shoulderY) / 2,
      hipX: (left.hipX + right.hipX) / 2,
      hipY: (left.hipY + right.hipY) / 2,
      ankleY: (left.ankleY + right.ankleY) / 2,
      visibility: (left.visibility + right.visibility) / 2,
    };
  } else if (left && right) {
    chosen = left.visibility >= right.visibility ? left : right;
  } else if (left) {
    chosen = left;
  } else if (right) {
    chosen = right;
  } else {
    return null;
  }

  const torsoHeight = Math.hypot(
    chosen.shoulderX - chosen.hipX,
    chosen.shoulderY - chosen.hipY,
  );

  if (!Number.isFinite(torsoHeight) || torsoHeight < MIN_TORSO_HEIGHT) return null;

  return {
    hipX: chosen.hipX,
    hipY: chosen.hipY,
    shoulderX: chosen.shoulderX,
    shoulderY: chosen.shoulderY,
    ankleY: chosen.ankleY,
    torsoHeight,
    confidence: chosen.visibility,
  };
}

/* -------------------------------------------------------------------------- */
/* Pass 1: persistent lifter anchor                                           */
/* -------------------------------------------------------------------------- */

interface SignatureCluster {
  seed: PoseSignature;
  members: PoseSignature[];
}

function findPersistentAnchor(signatures: PoseSignature[]): SubjectAnchor | null {
  const clusters: SignatureCluster[] = [];

  // Deterministic greedy spatial-scale clustering in (hipX, torsoHeight).
  for (const sig of signatures) {
    let matched: SignatureCluster | null = null;

    for (const cluster of clusters) {
      const reference = cluster.seed;
      const hipDelta = Math.abs(sig.hipX - reference.hipX);
      const scaleDelta =
        Math.abs(sig.torsoHeight - reference.torsoHeight) /
        Math.max(MIN_SCALE_DENOMINATOR, reference.torsoHeight);

      if (
        hipDelta <= CLUSTER_HIP_X_TOLERANCE &&
        scaleDelta <= CLUSTER_TORSO_SCALE_TOLERANCE
      ) {
        matched = cluster;
        break;
      }
    }

    if (matched) {
      matched.members.push(sig);
    } else {
      clusters.push({ seed: sig, members: [sig] });
    }
  }

  if (clusters.length === 0) return null;

  // The winner is whoever shows up for the most frames; the center-frame term
  // is only a gentle tiebreaker.
  let bestCluster: SignatureCluster | null = null;
  let bestScore = -Infinity;

  for (const cluster of clusters) {
    const medianHipX = median(cluster.members.map((member) => member.hipX));
    const score =
      cluster.members.length *
      (1 - CENTER_BIAS_WEIGHT * Math.abs(medianHipX - 0.5));

    if (score > bestScore) {
      bestScore = score;
      bestCluster = cluster;
    }
  }

  if (!bestCluster) return null;

  return {
    hipX: median(bestCluster.members.map((member) => member.hipX)),
    ankleY: median(bestCluster.members.map((member) => member.ankleY)),
    torsoHeight: median(bestCluster.members.map((member) => member.torsoHeight)),
  };
}

/* -------------------------------------------------------------------------- */
/* Pass 2: per-frame gated matching                                           */
/* -------------------------------------------------------------------------- */

/**
 * Filters a multi-pose recording down to the single subject who stays in frame
 * the longest (the lifter), rejecting foreground passersby instead of snapping
 * onto them.
 */
export function selectPrimarySubjectFrames(rawFrames: RawMultiPoseFrame[]): {
  frames: PoseFrame[];
  occludedFrameCount: number;
} {
  const sourceFrames = Array.isArray(rawFrames) ? rawFrames : [];

  /* ----------------------------- Pass 1 ---------------------------------- */

  const allSignatures: PoseSignature[] = [];

  for (const frame of sourceFrames) {
    const candidates = frame?.candidates ?? [];
    for (const candidate of candidates) {
      const sig = computePoseSignature(candidate);
      if (sig) allSignatures.push(sig);
    }
  }

  if (allSignatures.length === 0) {
    return { frames: [], occludedFrameCount: 0 };
  }

  const anchor = findPersistentAnchor(allSignatures);
  if (!anchor) {
    return { frames: [], occludedFrameCount: 0 };
  }

  /* ----------------------------- Pass 2 ---------------------------------- */

  const frames: PoseFrame[] = [];
  let occludedFrameCount = 0;

  let prevSig: PoseSignature | null = null;
  let prevTimeMs: number | null = null;

  for (const frame of sourceFrames) {
    const candidates = frame?.candidates ?? [];

    let bestLandmarks: NormalizedLandmark[] | null = null;
    let bestSig: PoseSignature | null = null;
    let bestCost = Infinity;

    for (const candidate of candidates) {
      const sig = computePoseSignature(candidate);
      if (!sig) continue;
      if (!passesAnchorGate(sig, anchor)) continue;
      if (!passesStepGate(sig, prevSig, prevTimeMs, frame.timestampMs)) continue;

      const cost = computeMatchCost(sig, anchor, prevSig);
      if (cost < bestCost) {
        bestCost = cost;
        bestSig = sig;
        bestLandmarks = candidate;
      }
    }

    if (bestLandmarks && bestSig) {
      frames.push({
        timestampMs: frame.timestampMs,
        videoWidth: frame.videoWidth,
        videoHeight: frame.videoHeight,
        landmarks: bestLandmarks,
      });
      prevSig = bestSig;
      prevTimeMs = frame.timestampMs;
    } else if (candidates.length > 0) {
      // People were detected, but none passed the gates: a passerby was
      // rejected rather than the tracker snapping onto them.
      occludedFrameCount += 1;
    }
  }

  return { frames, occludedFrameCount };
}

/* -------------------------------------------------------------------------- */
/* Real-time lock                                                             */
/* -------------------------------------------------------------------------- */

interface WarmupSample {
  sig: PoseSignature;
  timestampMs: number;
}

/**
 * Stateful lock for live camera mode (`numPoses: 3`).
 *
 * The first `LOCK_WARMUP_FRAMES` frames pick the center-most pose to establish
 * an anchor. Once locked, every frame runs the same spatial + scale gate used
 * for recorded video and returns `null` when only a foreground passerby is
 * visible.
 */
export class OnlineSubjectLock {
  private warmupSamples: WarmupSample[] = [];
  private anchor: SubjectAnchor | null = null;
  private prevSig: PoseSignature | null = null;
  private prevTimeMs: number | null = null;

  get isLocked(): boolean {
    return this.anchor !== null;
  }

  select(
    candidates: NormalizedLandmark[][],
    timestampMs: number,
  ): NormalizedLandmark[] | null {
    const list = Array.isArray(candidates) ? candidates : [];

    const usable: CandidateSample[] = [];
    for (const candidate of list) {
      const sig = computePoseSignature(candidate);
      if (sig) usable.push({ landmarks: candidate, sig });
    }

    if (usable.length === 0) return null;

    if (!this.anchor) {
      return this.handleWarmup(usable, timestampMs);
    }

    return this.handleLocked(usable, timestampMs);
  }

  reset(): void {
    this.warmupSamples = [];
    this.anchor = null;
    this.prevSig = null;
    this.prevTimeMs = null;
  }

  private handleWarmup(
    usable: CandidateSample[],
    timestampMs: number,
  ): NormalizedLandmark[] | null {
    let best = usable[0];
    let bestCenterDelta = Math.abs(best.sig.hipX - 0.5);

    for (let i = 1; i < usable.length; i += 1) {
      const centerDelta = Math.abs(usable[i].sig.hipX - 0.5);
      if (centerDelta < bestCenterDelta) {
        bestCenterDelta = centerDelta;
        best = usable[i];
      }
    }

    this.warmupSamples.push({ sig: best.sig, timestampMs });

    if (this.warmupSamples.length >= LOCK_WARMUP_FRAMES) {
      const samples = this.warmupSamples;
      this.anchor = {
        hipX: median(samples.map((sample) => sample.sig.hipX)),
        ankleY: median(samples.map((sample) => sample.sig.ankleY)),
        torsoHeight: median(samples.map((sample) => sample.sig.torsoHeight)),
      };

      const last = samples[samples.length - 1];
      this.prevSig = last.sig;
      this.prevTimeMs = last.timestampMs;
    }

    return best.landmarks;
  }

  private handleLocked(
    usable: CandidateSample[],
    timestampMs: number,
  ): NormalizedLandmark[] | null {
    const anchor = this.anchor;
    if (!anchor) return null;

    let best: CandidateSample | null = null;
    let bestCost = Infinity;
    let passingCount = 0;

    for (const item of usable) {
      const sig = item.sig;
      if (!passesAnchorGate(sig, anchor)) continue;
      if (!passesStepGate(sig, this.prevSig, this.prevTimeMs, timestampMs)) {
        continue;
      }

      passingCount += 1;

      const cost = computeMatchCost(sig, anchor, this.prevSig);
      if (cost < bestCost) {
        bestCost = cost;
        best = item;
      }
    }

    if (!best) return null;

    this.prevSig = best.sig;
    this.prevTimeMs = timestampMs;

    // Drift the anchor very slowly, and only when exactly one clean candidate
    // matched on this frame (no ambiguity, no crowd).
    if (passingCount === 1 && isCleanAnchorMatch(best.sig, anchor)) {
      anchor.hipX += ANCHOR_EMA_ALPHA * (best.sig.hipX - anchor.hipX);
      anchor.ankleY += ANCHOR_EMA_ALPHA * (best.sig.ankleY - anchor.ankleY);
      anchor.torsoHeight +=
        ANCHOR_EMA_ALPHA * (best.sig.torsoHeight - anchor.torsoHeight);
    }

    return best.landmarks;
  }
}
