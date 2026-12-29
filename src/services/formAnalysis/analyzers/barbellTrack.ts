import {
  savitzkyGolayDerivative,
  savitzkyGolaySmooth,
} from '../filters';
import {
  median,
  percentile,
  round1,
  round2,
  segmentBottomUpReps,
  segmentTopDownReps,
} from './shared';
import { applyCalibrationToReps } from '../vbt';
import type {
  ActiveSide,
  BarbellTrackSample,
  BarPathPoint,
  FormAnalysisReport,
  FormAnalysisSource,
  FormLiftFamily,
  FormRepMetric,
  LiftPhase,
  PlateCalibration,
  Point2D,
  SmoothedSideJoints,
} from '../types';

const SG_WINDOW = 7;
const MIN_USABLE_SAMPLES = 8;
const MIN_TRACK_CONFIDENCE = 0.35;
const DEFAULT_FPS = 30;

const BENCH_NO_PAUSE_MS = 80;
const SHALLOW_DEPTH_THRESHOLD = -0.04;

interface RepPhaseInfo {
  repNumber: number;
  startIdx: number;
  eccStartIdx: number;
  pivotIdx: number;
  concentricStartIdx: number;
  concentricEndIdx: number;
  endIdx: number;
  isBottomUp: boolean;
}

interface StickingPointCandidate {
  bestIdx: number;
  bestDropPct: number;
  bestPeakVel: number;
  bestHasRecovery: boolean;
  slowestMidIdx: number;
  slowestMidVel: number;
  cStart: number;
  cEnd: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isFinitePoint(value: unknown): value is Point2D {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const point = value as { x?: unknown; y?: unknown };
  return isFiniteNumber(point.x) && isFiniteNumber(point.y);
}

function clamp(value: number, min: number, max: number): number {
  if (!isFiniteNumber(value)) {
    return min;
  }
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function kneeAngleDeg(hip: Point2D, knee: Point2D, ankle: Point2D): number {
  const v1x = hip.x - knee.x;
  const v1y = hip.y - knee.y;
  const v2x = ankle.x - knee.x;
  const v2y = ankle.y - knee.y;
  const mag1 = Math.hypot(v1x, v1y);
  const mag2 = Math.hypot(v2x, v2y);
  if (mag1 <= 1e-6 || mag2 <= 1e-6) {
    return Number.NaN;
  }
  const dot = v1x * v2x + v1y * v2y;
  const cos = clamp(dot / (mag1 * mag2), -1, 1);
  return (Math.acos(cos) * 180) / Math.PI;
}

function torsoLeanDeg(hip: Point2D, shoulder: Point2D): number {
  const dx = shoulder.x - hip.x;
  const dy = shoulder.y - hip.y;
  if (Math.hypot(dx, dy) <= 1e-6) {
    return Number.NaN;
  }
  // Angle from vertical-up (0,-1) in pixel coordinates (Y increases downward).
  const angle = Math.atan2(dx, -dy);
  return Math.abs((angle * 180) / Math.PI);
}

function findNearestIndex(times: number[], target: number): number {
  const n = times.length;
  if (n === 0) {
    return -1;
  }
  if (target <= times[0]) {
    return 0;
  }
  if (target >= times[n - 1]) {
    return n - 1;
  }

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] === target) {
      return mid;
    }
    if (times[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const right = Math.min(lo, n - 1);
  const left = Math.max(right - 1, 0);
  return Math.abs(times[right] - target) <= Math.abs(times[left] - target)
    ? right
    : left;
}

/**
 * Forward lockout-arrival detection for the concentric end.
 *
 * Scans forward from the concentric start toward the rep peak and returns the
 * FIRST frame at which the bar arrives in the top lockout zone and stops
 * rising. Any subsequent top pause, shrug, or micro-settle (0.5s-3.0s) is
 * completely excluded from the concentric window.
 */
function findConcentricEndIdx(
  smoothY: number[],
  velY: number[],
  concentricStartIdx: number,
  peakIdx: number,
  repExcursion: number,
  velHold: number
): number {
  const lockoutZoneY = smoothY[peakIdx] + Math.max(4, repExcursion * 0.06);

  for (let k = concentricStartIdx + 1; k <= peakIdx; k++) {
    if (smoothY[k] <= lockoutZoneY) {
      if (
        velY[k] < velHold ||
        k === peakIdx ||
        (k + 1 <= peakIdx && smoothY[k + 1] >= smoothY[k] - 0.5)
      ) {
        return k;
      }
    }
  }

  return Math.max(concentricStartIdx + 1, peakIdx);
}

function detectStickingPoint(
  smoothY: number[],
  velY: number[],
  concentricStartIdx: number,
  concentricEndIdx: number,
  mcv: number,
  isBottomUp: boolean
): StickingPointCandidate {
  const travel = Math.max(
    1,
    smoothY[concentricStartIdx] - smoothY[concentricEndIdx]
  );
  const heightFrac = (k: number): number =>
    clamp((smoothY[concentricStartIdx] - smoothY[k]) / travel, 0, 1);

  // Apply a lightweight 3-point binomial filter [0.25, 0.5, 0.25] inside the
  // concentric window so a single-frame seek/quantization dip can never
  // manufacture a bogus -100% sticking point near lockout.
  const span = Math.max(0, concentricEndIdx - concentricStartIdx);
  const smoothVel = new Array<number>(span + 1).fill(0);
  for (let offset = 0; offset <= span; offset++) {
    const k = concentricStartIdx + offset;
    const vCur = isFiniteNumber(velY[k]) ? velY[k] : 0;
    const vPrev =
      offset > 0 && isFiniteNumber(velY[k - 1]) ? velY[k - 1] : vCur;
    const vNext =
      offset < span && isFiniteNumber(velY[k + 1]) ? velY[k + 1] : vCur;
    smoothVel[offset] = 0.25 * vPrev + 0.5 * vCur + 0.25 * vNext;
  }

  // Suffix max velocity from the right, restricted below lockout deceleration.
  const recoveryRomCap = isBottomUp ? 0.88 : 0.92;
  const maxStickingHf = isBottomUp ? 0.70 : 0.74;
  const suffixMaxVel = new Array<number>(span + 1).fill(0);
  let suffixMax = 0;
  for (let offset = span; offset >= 0; offset--) {
    const k = concentricStartIdx + offset;
    const v = smoothVel[offset];
    if (isFiniteNumber(v) && heightFrac(k) <= recoveryRomCap && v > suffixMax) {
      suffixMax = v;
    }
    suffixMaxVel[offset] = suffixMax;
  }

  let runningPeakVel = -Infinity;
  let runningPeakIdx = -1;

  let bestIdx = -1;
  let bestDropPct = 0;
  let bestPeakVel = 0;
  let bestHasRecovery = false;

  let slowestMidIdx = -1;
  let slowestMidVel = Infinity;

  for (let offset = 0; offset <= span; offset++) {
    const k = concentricStartIdx + offset;
    const hf = heightFrac(k);
    const v = smoothVel[offset];

    if (hf >= 0.15 && hf <= 0.65 && v < slowestMidVel) {
      slowestMidVel = v;
      slowestMidIdx = k;
    }

    if (hf <= 0.68 && v > runningPeakVel) {
      runningPeakVel = v;
      runningPeakIdx = k;
    }

    if (
      runningPeakIdx >= concentricStartIdx &&
      k > runningPeakIdx &&
      hf >= 0.12 &&
      hf <= maxStickingHf &&
      runningPeakVel > 1e-3
    ) {
      const curVel = Math.max(0, v);
      const dropPct = ((runningPeakVel - curVel) / runningPeakVel) * 100;

      const postMaxVel =
        offset + 1 <= span ? suffixMaxVel[offset + 1] : 0;
      const recoveryBoost = isBottomUp ? 0.16 : 0.12;
      const hasRecovery =
        postMaxVel >= curVel + runningPeakVel * recoveryBoost &&
        postMaxVel >= mcv * 0.45;

      // Case A: true sticking valley - slows down AND genuinely re-accelerates past it.
      const caseA = hasRecovery && dropPct >= 25;

      // Case B: heavy sustained mid-lift stall well below lockout (>= 35% ROM left).
      const stallThresh = Math.max(mcv * 0.55, runningPeakVel * 0.45);
      const neighborAlsoSlow =
        (offset > 0 && Math.max(0, smoothVel[offset - 1]) <= stallThresh * 1.15) ||
        (offset < span && Math.max(0, smoothVel[offset + 1]) <= stallThresh * 1.15);
      const caseB =
        hf <= 0.65 &&
        dropPct >= 45 &&
        curVel <= stallThresh &&
        neighborAlsoSlow;

      if (caseA || caseB) {
        const isBetter =
          bestIdx < 0 ||
          (hasRecovery && !bestHasRecovery) ||
          (hasRecovery === bestHasRecovery && dropPct > bestDropPct);
        if (isBetter) {
          bestIdx = k;
          bestDropPct = dropPct;
          bestPeakVel = runningPeakVel;
          bestHasRecovery = hasRecovery;
        }
      }
    }
  }

  return {
    bestIdx,
    bestDropPct,
    bestPeakVel,
    bestHasRecovery,
    slowestMidIdx,
    slowestMidVel,
    cStart: concentricStartIdx,
    cEnd: concentricEndIdx,
  };
}

export function analyzeBarbellTrack(
  samples: BarbellTrackSample[],
  options: {
    liftFamily: FormLiftFamily;
    source: FormAnalysisSource;
    calibration?: PlateCalibration | null;
    poseReport?: FormAnalysisReport | null;
  }
): FormAnalysisReport {
  const liftFamily = options.liftFamily;
  const calibration = options.calibration ?? null;
  const poseReport = options.poseReport ?? null;
  const activeSide: ActiveSide = options.poseReport?.activeSide ?? 'left';

  const safeSamples = Array.isArray(samples) ? samples : [];

  const usable: BarbellTrackSample[] = [];
  for (let i = 0; i < safeSamples.length; i++) {
    const sample = safeSamples[i];
    if (!sample) {
      continue;
    }
    if (!isFiniteNumber(sample.confidence) || sample.confidence < MIN_TRACK_CONFIDENCE) {
      continue;
    }
    if (!isFiniteNumber(sample.x) || !isFiniteNumber(sample.y)) {
      continue;
    }
    usable.push(sample);
  }

  if (usable.length < MIN_USABLE_SAMPLES) {
    return {
      liftFamily,
      source: options.source,
      trackingMode: 'barbell',
      activeSide,
      durationMs: 0,
      fps: 0,
      repCount: 0,
      reps: [],
      velocityLossPct: null,
      suggestedRpe: null,
      firstRepMcvMs: null,
      lastRepMcvMs: null,
      depthPassRate: null,
      avgTorsoLeanDeg: null,
      maxBarDriftNorm: null,
      flagSummary: {},
      avgConfidence: 0,
      calibrated: calibration != null,
      calibration,
      barPath: [],
      frameJoints: [],
      warnings: ['insufficient_frames'],
    };
  }

  const n = usable.length;
  const timestampsMs = new Array<number>(n);
  const xsRaw = new Array<number>(n);
  const ysRaw = new Array<number>(n);
  let confidenceSum = 0;

  for (let i = 0; i < n; i++) {
    const sample = usable[i];
    let ts = sample.timestampMs;
    if (!isFiniteNumber(ts)) {
      ts = i === 0 ? 0 : timestampsMs[i - 1] + 1000 / DEFAULT_FPS;
    }
    timestampsMs[i] = ts;
    xsRaw[i] = sample.x;
    ysRaw[i] = sample.y;
    confidenceSum += isFiniteNumber(sample.confidence) ? sample.confidence : 0;
  }

  const avgConfidence = n > 0 ? confidenceSum / n : 0;

  const deltas: number[] = [];
  for (let i = 1; i < n; i++) {
    const dt = timestampsMs[i] - timestampsMs[i - 1];
    if (isFiniteNumber(dt) && dt > 0) {
      deltas.push(dt);
    }
  }
  const medianDt = median(deltas);
  const fps = medianDt > 0 ? clamp(1000 / medianDt, 1, 240) : DEFAULT_FPS;

  const smoothX = savitzkyGolaySmooth(xsRaw, SG_WINDOW);
  const smoothY = savitzkyGolaySmooth(ysRaw, SG_WINDOW);

  const timesSec = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    timesSec[i] = timestampsMs[i] / 1000;
  }

  const rawDerivY = savitzkyGolayDerivative(smoothY, timesSec, SG_WINDOW);
  const velY = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const derivative = rawDerivY[i];
    velY[i] = isFiniteNumber(derivative) ? -derivative : 0;
  }

  const setRangePx = Math.max(
    20,
    percentile(smoothY, 0.96) - percentile(smoothY, 0.04)
  );

  const isBottomUp = liftFamily === 'deadlift';

  const bottomUpOptions = {
    enterFrac: 0.14,
    exitFrac: 0.22,
    minExcursionFrac: 0.42,
    minRepMs: 600,
    minEccentricMs: 220,
    minConcentricMs: 240,
  };

  const topDownOptions = {
    enterFrac: 0.14,
    exitFrac: 0.18,
    minExcursionFrac: 0.42,
    minRepMs: 600,
    minEccentricMs: 240,
    minConcentricMs: 240,
  };

  const repsWindows = isBottomUp
    ? segmentBottomUpReps(smoothY, timestampsMs, setRangePx, bottomUpOptions)
    : segmentTopDownReps(smoothY, timestampsMs, setRangePx, topDownOptions);

  const usePose =
    (liftFamily === 'squat' || liftFamily === 'deadlift') && poseReport != null;
  const poseFrames =
    poseReport && Array.isArray(poseReport.frameJoints)
      ? poseReport.frameJoints
      : [];

  const rawReps: FormRepMetric[] = [];
  const repPhases: RepPhaseInfo[] = [];
  const stickingCandidates = new Map<number, StickingPointCandidate>();

  for (let r = 0; r < repsWindows.length; r++) {
    const win = repsWindows[r];
    const startIdx = win.startIdx;
    const pivotIdx = win.pivotIdx;
    const endIdx = win.endIdx;

    if (
      startIdx < 0 ||
      pivotIdx < 0 ||
      endIdx <= startIdx ||
      endIdx >= n ||
      pivotIdx < startIdx ||
      (isBottomUp ? pivotIdx > endIdx : pivotIdx >= endIdx)
    ) {
      continue;
    }

    let eccStartIdx = startIdx;
    let concentricStartIdx = pivotIdx;
    let concentricEndIdx = endIdx;
    let concentricMs: number;
    let eccentricMs: number;
    let mcv: number;
    let benchPauseMs: number | null = null;
    let startTimeMs: number;
    let bottomTimeMs: number;
    let endTimeMs: number;

    const repExcursion = isBottomUp
      ? Math.max(1, smoothY[startIdx] - smoothY[pivotIdx])
      : Math.max(1, smoothY[pivotIdx] - smoothY[startIdx]);
    const moveVelThreshPx = Math.max(12, setRangePx * 0.14);
    const staticBandPx = Math.max(3, repExcursion * 0.04);
    const fallbackBand = Math.max(3, repExcursion * 0.05);
    const holdBand = Math.max(3, repExcursion * 0.03);
    const velHold = moveVelThreshPx * 0.5;

    if (isBottomUp) {
      // Concentric start: first frame bar leaves floor with meaningful speed.
      let csi = startIdx;
      let foundCsi = false;
      for (let k = startIdx; k < pivotIdx; k++) {
        if (
          smoothY[startIdx] - smoothY[k] >= staticBandPx &&
          velY[k] >= moveVelThreshPx
        ) {
          csi = Math.max(startIdx, k - 1);
          foundCsi = true;
          break;
        }
      }
      if (!foundCsi) {
        for (let k = startIdx; k < pivotIdx; k++) {
          if (smoothY[startIdx] - smoothY[k] >= fallbackBand) {
            csi = Math.max(startIdx, k - 1);
            break;
          }
        }
      }
      concentricStartIdx = Math.max(startIdx, Math.min(csi, pivotIdx - 1));

      // Concentric end: forward lockout-arrival detection (immune to top pause).
      const foundEndIdx = findConcentricEndIdx(
        smoothY,
        velY,
        concentricStartIdx,
        pivotIdx,
        repExcursion,
        velHold
      );
      concentricEndIdx = Math.min(endIdx, foundEndIdx);
      if (concentricEndIdx <= concentricStartIdx) {
        concentricEndIdx = Math.min(endIdx, concentricStartIdx + 1);
      }

      concentricMs = Math.max(
        120,
        timestampsMs[concentricEndIdx] - timestampsMs[concentricStartIdx]
      );
      eccentricMs =
        endIdx === concentricEndIdx
          ? 0
          : Math.max(
              0,
              timestampsMs[endIdx] - timestampsMs[concentricEndIdx]
            );
      mcv = round1(
        Math.max(
          0,
          (smoothY[concentricStartIdx] - smoothY[concentricEndIdx]) /
            (concentricMs / 1000)
        )
      );
      startTimeMs = timestampsMs[concentricStartIdx];
      bottomTimeMs = timestampsMs[concentricEndIdx];
      endTimeMs = timestampsMs[Math.max(endIdx, concentricEndIdx)];
      eccStartIdx = startIdx;
    } else {
      // Eccentric start: first frame bar descends with meaningful speed.
      let esi = startIdx;
      let foundEsi = false;
      for (let k = startIdx; k < pivotIdx; k++) {
        if (
          smoothY[k] - smoothY[startIdx] >= staticBandPx &&
          -velY[k] >= moveVelThreshPx
        ) {
          esi = Math.max(startIdx, k - 1);
          foundEsi = true;
          break;
        }
      }
      if (!foundEsi) {
        for (let k = startIdx; k < pivotIdx; k++) {
          if (smoothY[k] - smoothY[startIdx] >= fallbackBand) {
            esi = Math.max(startIdx, k - 1);
            break;
          }
        }
      }
      eccStartIdx = Math.max(startIdx, Math.min(esi, pivotIdx - 1));

      // Bottom dwell (bench pause duration) only applies to the bench press.
      if (liftFamily === 'bench') {
        const dwellThreshold = Math.max(3, repExcursion * 0.07);
        let lo = pivotIdx;
        while (
          lo > startIdx &&
          smoothY[pivotIdx] - smoothY[lo - 1] <= dwellThreshold
        ) {
          lo--;
        }
        let hi = pivotIdx;
        while (
          hi < endIdx &&
          smoothY[pivotIdx] - smoothY[hi + 1] <= dwellThreshold
        ) {
          hi++;
        }
        benchPauseMs = Math.max(0, timestampsMs[hi] - timestampsMs[lo]);
      }

      // Concentric start: first frame bar leaves bottom with meaningful speed.
      let csi = pivotIdx;
      let foundCsi = false;
      for (let k = pivotIdx; k <= endIdx; k++) {
        if (
          smoothY[pivotIdx] - smoothY[k] >= staticBandPx &&
          velY[k] >= moveVelThreshPx
        ) {
          csi = Math.max(pivotIdx, k - 1);
          foundCsi = true;
          break;
        }
      }
      if (!foundCsi) {
        // Very slow grind fallback.
        for (let k = pivotIdx; k <= endIdx; k++) {
          if (
            smoothY[pivotIdx] - smoothY[k] >= fallbackBand &&
            velY[k] > moveVelThreshPx * 0.25
          ) {
            csi = Math.max(pivotIdx, k - 1);
            foundCsi = true;
            break;
          }
        }
      }
      if (!foundCsi) {
        // Existing 6% dwell exit.
        const dwellLimit = repExcursion * 0.06;
        let dwellCsi = pivotIdx;
        for (let k = pivotIdx; k <= endIdx; k++) {
          if (smoothY[pivotIdx] - smoothY[k] <= dwellLimit) {
            dwellCsi = k;
          } else {
            break;
          }
        }
        csi = dwellCsi;
      }
      concentricStartIdx = Math.max(pivotIdx, csi);
      if (concentricStartIdx >= endIdx) {
        concentricStartIdx = Math.max(pivotIdx, endIdx - 1);
      }

      // Concentric end: locate top peak then forward lockout-arrival detection.
      let topPeakIdx = concentricStartIdx;
      let minY = smoothY[concentricStartIdx];
      for (let k = concentricStartIdx; k <= endIdx; k++) {
        if (smoothY[k] < minY) {
          minY = smoothY[k];
          topPeakIdx = k;
        }
      }

      const foundEndIdx = findConcentricEndIdx(
        smoothY,
        velY,
        concentricStartIdx,
        topPeakIdx,
        repExcursion,
        velHold
      );
      concentricEndIdx = Math.min(endIdx, foundEndIdx);
      if (concentricEndIdx <= concentricStartIdx) {
        concentricEndIdx = Math.min(endIdx, concentricStartIdx + 1);
      }

      eccentricMs = Math.max(
        120,
        timestampsMs[pivotIdx] - timestampsMs[eccStartIdx]
      );
      concentricMs = Math.max(
        120,
        timestampsMs[concentricEndIdx] - timestampsMs[concentricStartIdx]
      );
      mcv = round1(
        Math.max(
          0,
          (smoothY[concentricStartIdx] - smoothY[concentricEndIdx]) /
            (concentricMs / 1000)
        )
      );
      startTimeMs = timestampsMs[eccStartIdx];
      bottomTimeMs = timestampsMs[pivotIdx];
      endTimeMs = timestampsMs[concentricEndIdx];
    }

    // Horizontal bar drift across the active movement window.
    const activeStartIdx = isBottomUp ? concentricStartIdx : eccStartIdx;
    const activeEndIdx = isBottomUp ? endIdx : concentricEndIdx;

    let minX = Infinity;
    let maxX = -Infinity;
    for (let k = activeStartIdx; k <= activeEndIdx; k++) {
      const xv = smoothX[k];
      if (xv < minX) minX = xv;
      if (xv > maxX) maxX = xv;
    }
    const barDriftNorm = round2(
      Number.isFinite(maxX) && Number.isFinite(minX)
        ? (maxX - minX) / setRangePx
        : 0
    );

    const flags: string[] = [];

    if (
      liftFamily === 'bench' &&
      benchPauseMs != null &&
      benchPauseMs < BENCH_NO_PAUSE_MS
    ) {
      flags.push('no_pause');
    }

    let squatDepthRatio: number | null = null;
    let minKneeAngleDeg: number | null = null;
    let maxTorsoLeanDeg: number | null = null;
    let lockoutHipAngleDeg: number | null = null;

    if (usePose && poseFrames.length > 0) {
      for (let pfi = 0; pfi < poseFrames.length; pfi++) {
        const pf = poseFrames[pfi];
        if (!pf) {
          continue;
        }
        const t = pf.timestampMs;
        if (!isFiniteNumber(t) || t < startTimeMs || t > endTimeMs) {
          continue;
        }
        const j = pf.joints;
        if (!j) {
          continue;
        }
        const hip = j.hip;
        const knee = j.knee;
        const ankle = j.ankle;
        const shoulder = j.shoulder;

        if (
          liftFamily === 'squat' &&
          isFinitePoint(hip) &&
          isFinitePoint(knee) &&
          isFinitePoint(ankle)
        ) {
          const angle = kneeAngleDeg(hip, knee, ankle);
          if (isFiniteNumber(angle)) {
            minKneeAngleDeg =
              minKneeAngleDeg == null ? angle : Math.min(minKneeAngleDeg, angle);
          }
        }

        if (isFinitePoint(hip) && isFinitePoint(shoulder)) {
          const lean = torsoLeanDeg(hip, shoulder);
          if (isFiniteNumber(lean)) {
            maxTorsoLeanDeg =
              maxTorsoLeanDeg == null ? lean : Math.max(maxTorsoLeanDeg, lean);
          }

          if (liftFamily === 'squat') {
            const torsoLen = Math.hypot(
              shoulder.x - hip.x,
              shoulder.y - hip.y
            );
            if (torsoLen > 1e-6 && isFinitePoint(knee)) {
              // Positive when hip crease drops below the knee (deep squat).
              const ratio = (hip.y - knee.y) / torsoLen;
              if (isFiniteNumber(ratio)) {
                squatDepthRatio =
                  squatDepthRatio == null
                    ? ratio
                    : Math.max(squatDepthRatio, ratio);
              }
            }
          }
        }
      }

      if (
        liftFamily === 'deadlift' &&
        isFiniteNumber(timestampsMs[concentricEndIdx])
      ) {
        const lockoutTargetMs = timestampsMs[concentricEndIdx];
        let nearestFrame: (typeof poseFrames)[number] | null = null;
        let nearestDist = Infinity;
        for (let pfi = 0; pfi < poseFrames.length; pfi++) {
          const pf = poseFrames[pfi];
          if (!pf || !isFiniteNumber(pf.timestampMs)) {
            continue;
          }
          const d = Math.abs(pf.timestampMs - lockoutTargetMs);
          if (d < nearestDist) {
            nearestDist = d;
            nearestFrame = pf;
          }
        }
        if (nearestFrame && nearestFrame.joints) {
          const j = nearestFrame.joints;
          if (
            isFinitePoint(j.shoulder) &&
            isFinitePoint(j.hip) &&
            isFinitePoint(j.knee)
          ) {
            const angle = kneeAngleDeg(j.shoulder, j.hip, j.knee);
            if (isFiniteNumber(angle)) {
              lockoutHipAngleDeg = round1(angle);
            }
          }
        }
      }

      if (
        liftFamily === 'squat' &&
        squatDepthRatio != null &&
        squatDepthRatio < SHALLOW_DEPTH_THRESHOLD
      ) {
        flags.push('shallow_depth');
      }
      if (
        liftFamily === 'deadlift' &&
        lockoutHipAngleDeg != null &&
        lockoutHipAngleDeg < 162
      ) {
        flags.push('soft_lockout');
      }

      if (minKneeAngleDeg != null) {
        minKneeAngleDeg = round1(minKneeAngleDeg);
      }
      if (maxTorsoLeanDeg != null) {
        maxTorsoLeanDeg = round1(maxTorsoLeanDeg);
      }
      if (squatDepthRatio != null) {
        squatDepthRatio = round2(squatDepthRatio);
      }
    }

    const repNumber = rawReps.length + 1;

    const rep: FormRepMetric = {
      repNumber,
      startTimeMs,
      bottomTimeMs,
      endTimeMs,
      eccentricMs,
      concentricMs,
      meanConcentricVelocityPxPerSec: mcv,
      velocityLossPct: 0,
      barDriftNorm,
      flags,
    };

    if (liftFamily === 'bench' && benchPauseMs != null) {
      rep.benchPauseMs = benchPauseMs;
    }
    if (squatDepthRatio != null) {
      rep.squatDepthRatio = squatDepthRatio;
    }
    if (minKneeAngleDeg != null) {
      rep.minKneeAngleDeg = minKneeAngleDeg;
    }
    if (maxTorsoLeanDeg != null) {
      rep.maxTorsoLeanDeg = maxTorsoLeanDeg;
    }
    if (lockoutHipAngleDeg != null) {
      rep.lockoutHipAngleDeg = lockoutHipAngleDeg;
    }

    rawReps.push(rep);

    stickingCandidates.set(
      repNumber,
      detectStickingPoint(
        smoothY,
        velY,
        concentricStartIdx,
        concentricEndIdx,
        mcv,
        isBottomUp
      )
    );

    repPhases.push({
      repNumber,
      startIdx,
      eccStartIdx,
      pivotIdx,
      concentricStartIdx,
      concentricEndIdx,
      endIdx,
      isBottomUp,
    });
  }

  // Build phase / repNumber maps over the full barbell timeline.
  const phases = new Array<LiftPhase>(n).fill('IDLE');
  const repNumbers = new Array<number>(n).fill(0);

  for (let p = 0; p < repPhases.length; p++) {
    const info = repPhases[p];
    const {
      repNumber,
      eccStartIdx,
      pivotIdx,
      concentricStartIdx,
      concentricEndIdx,
      endIdx,
      isBottomUp: bottomUp,
    } = info;

    if (bottomUp) {
      for (let i = concentricStartIdx; i <= endIdx; i++) {
        repNumbers[i] = repNumber;
        if (i < pivotIdx) {
          phases[i] = 'CONCENTRIC';
        } else if (i === pivotIdx) {
          phases[i] = 'LOCKOUT';
        } else {
          phases[i] = 'ECCENTRIC';
        }
      }
    } else {
      for (let i = eccStartIdx; i <= concentricEndIdx; i++) {
        repNumbers[i] = repNumber;
        if (i < pivotIdx) {
          phases[i] = 'ECCENTRIC';
        } else if (i < concentricStartIdx) {
          phases[i] = 'BOTTOM';
        } else if (i < concentricEndIdx) {
          phases[i] = 'CONCENTRIC';
        } else {
          phases[i] = 'LOCKOUT';
        }
      }
    }
  }

  const calibrationResult = applyCalibrationToReps(
    rawReps,
    calibration,
    liftFamily
  );
  const finalReps = calibrationResult.reps;

  // Sticking-point post-pass (after velocityLossPct is computed).
  for (let i = 0; i < finalReps.length; i++) {
    const rep = finalReps[i];
    const cand = stickingCandidates.get(rep.repNumber);
    if (!cand) {
      continue;
    }

    const travel = Math.max(1, smoothY[cand.cStart] - smoothY[cand.cEnd]);

    if (cand.bestIdx >= 0) {
      rep.stickingPointTimeMs = timestampsMs[cand.bestIdx];
      rep.stickingPointHeightPct = round1(
        clamp(
          ((smoothY[cand.cStart] - smoothY[cand.bestIdx]) / travel) * 100,
          0,
          100
        )
      );
      rep.stickingPointVelocityDropPct = round1(clamp(cand.bestDropPct, 0, 100));
      rep.stickingPointX = round1(smoothX[cand.bestIdx]);
      rep.stickingPointY = round1(smoothY[cand.bestIdx]);

      if (
        cand.bestDropPct >= 30 ||
        (rep.velocityLossPct >= 15 && cand.bestDropPct >= 25)
      ) {
        if (!rep.flags.includes('sticking_point')) {
          rep.flags.push('sticking_point');
        }
      }
    } else if (
      rep.velocityLossPct >= 15 &&
      cand.slowestMidIdx >= 0 &&
      cand.slowestMidVel <= rep.meanConcentricVelocityPxPerSec * 0.65
    ) {
      rep.stickingPointTimeMs = timestampsMs[cand.slowestMidIdx];
      rep.stickingPointHeightPct = round1(
        clamp(
          ((smoothY[cand.cStart] - smoothY[cand.slowestMidIdx]) / travel) * 100,
          0,
          100
        )
      );
      rep.stickingPointVelocityDropPct = round1(
        clamp(Math.max(cand.bestDropPct, rep.velocityLossPct), 0, 100)
      );
      rep.stickingPointX = round1(smoothX[cand.slowestMidIdx]);
      rep.stickingPointY = round1(smoothY[cand.slowestMidIdx]);
      if (!rep.flags.includes('sticking_point')) {
        rep.flags.push('sticking_point');
      }
    }
  }

  // Aggregate metrics.
  const flagSummary: Record<string, number> = {};
  let depthTotal = 0;
  let depthPass = 0;
  let leanSum = 0;
  let leanCount = 0;
  let maxBarDriftNorm: number | null = null;

  for (let i = 0; i < finalReps.length; i++) {
    const rep = finalReps[i];

    for (let f = 0; f < rep.flags.length; f++) {
      const flag = rep.flags[f];
      flagSummary[flag] = (flagSummary[flag] ?? 0) + 1;
    }

    if (rep.squatDepthRatio != null) {
      depthTotal += 1;
      if (rep.squatDepthRatio >= SHALLOW_DEPTH_THRESHOLD) {
        depthPass += 1;
      }
    }

    if (rep.maxTorsoLeanDeg != null) {
      leanSum += rep.maxTorsoLeanDeg;
      leanCount += 1;
    }

    if (rep.barDriftNorm != null) {
      maxBarDriftNorm =
        maxBarDriftNorm == null
          ? rep.barDriftNorm
          : Math.max(maxBarDriftNorm, rep.barDriftNorm);
    }
  }

  if (maxBarDriftNorm != null) {
    maxBarDriftNorm = round2(maxBarDriftNorm);
  }

  const depthPassRate =
    depthTotal > 0 ? round2(depthPass / depthTotal) : null;
  const avgTorsoLeanDeg =
    leanCount > 0 ? round1(leanSum / leanCount) : null;

  // Bar path points.
  const barPath: BarPathPoint[] = new Array<BarPathPoint>(n);
  for (let i = 0; i < n; i++) {
    barPath[i] = {
      timestampMs: timestampsMs[i],
      x: smoothX[i],
      y: smoothY[i],
      phase: phases[i],
      velocityPxPerSec: round1(velY[i] ?? 0),
      repNumber: repNumbers[i],
    };
  }

  // Frame joints: fuse pose report (squat/deadlift) or barbell-only frames.
  const fusePose = usePose && poseFrames.length > 0;
  const frameJoints: FormAnalysisReport['frameJoints'] = [];

  if (fusePose) {
    for (let pfi = 0; pfi < poseFrames.length; pfi++) {
      const pf = poseFrames[pfi];
      if (!pf) {
        continue;
      }
      const idx = findNearestIndex(timestampsMs, pf.timestampMs);
      if (idx < 0) {
        continue;
      }
      const fusedJoints: SmoothedSideJoints = {
        ...pf.joints,
        barProxy: { x: smoothX[idx], y: smoothY[idx] },
      };
      frameJoints.push({
        timestampMs: pf.timestampMs,
        joints: fusedJoints,
        phase: phases[idx],
        repNumber: repNumbers[idx],
        primaryAngleDeg: pf.primaryAngleDeg ?? null,
        secondaryMetric: pf.secondaryMetric ?? null,
      });
    }
  } else {
    for (let i = 0; i < n; i++) {
      const barPoint: Point2D = { x: smoothX[i], y: smoothY[i] };
      const joints: SmoothedSideJoints = {
        side: activeSide,
        confidence: usable[i].confidence,
        head: { x: barPoint.x, y: barPoint.y },
        shoulder: { x: barPoint.x, y: barPoint.y },
        elbow: { x: barPoint.x, y: barPoint.y },
        wrist: { x: barPoint.x, y: barPoint.y },
        hip: { x: barPoint.x, y: barPoint.y },
        knee: { x: barPoint.x, y: barPoint.y },
        ankle: { x: barPoint.x, y: barPoint.y },
        barProxy: { x: barPoint.x, y: barPoint.y },
      };
      frameJoints.push({
        timestampMs: timestampsMs[i],
        joints,
        phase: phases[i],
        repNumber: repNumbers[i],
        primaryAngleDeg: null,
        secondaryMetric: null,
      });
    }
  }

  const warnings: string[] = [];
  if (finalReps.length === 0) {
    warnings.push('no_reps_detected');
  }

  // Auto-detect lift direction mismatch warnings.
  const p05 = percentile(smoothY, 0.05);
  const p95 = percentile(smoothY, 0.95);
  const span = Math.max(20, p95 - p05);
  const startY = median(smoothY.slice(0, Math.min(10, n)));
  const medY = median(smoothY);
  const normStart = (startY - p05) / span;
  const normMed = (medY - p05) / span;

  if (!isBottomUp && normStart >= 0.72 && normMed >= 0.42) {
    warnings.push('lift_direction_mismatch_deadlift');
  }
  if (isBottomUp && normStart <= 0.28 && normMed <= 0.58) {
    warnings.push('lift_direction_mismatch_topdown');
  }

  const durationMs =
    n > 1 ? Math.max(0, timestampsMs[n - 1] - timestampsMs[0]) : 0;

  return {
    liftFamily,
    source: options.source,
    trackingMode: 'barbell',
    activeSide,
    durationMs,
    fps,
    repCount: finalReps.length,
    reps: finalReps,
    velocityLossPct: calibrationResult.velocityLossPct,
    suggestedRpe: calibrationResult.suggestedRpe,
    firstRepMcvMs: calibrationResult.firstRepMcvMs,
    lastRepMcvMs: calibrationResult.lastRepMcvMs,
    depthPassRate,
    avgTorsoLeanDeg,
    maxBarDriftNorm,
    flagSummary,
    avgConfidence,
    calibrated: calibration != null,
    calibration,
    barPath,
    frameJoints,
    warnings,
  };
}
