import {
  calculateAngleFromVerticalDeg,
  calculateJointAngleDeg,
  distance2D,
} from '../geometry';
import { applyCalibrationToReps } from '../vbt';
import type {
  BarPathPoint,
  FormAnalysisReport,
  FormAnalysisSource,
  FormLiftFamily,
  FormRepMetric,
  LiftPhase,
  PlateCalibration,
  PoseFrame,
} from '../types';
import {
  median,
  preprocessPoseFrames,
  round1,
  round2,
  segmentBottomUpReps,
  segmentTopDownReps,
} from './shared';
import type { PreprocessedFrame, SegmentedRepWindow } from './shared';

export { analyzeBarbellTrack } from './barbellTrack';

const MIN_PREPROCESSED_FRAMES = 5;
const MIN_REFERENCE_PX = 20;
const BENCH_PAUSE_VELOCITY_THRESHOLD = 22;
const MIN_BENCH_PAUSE_MS = 80;
const SQUAT_SHALLOW_DEPTH_THRESHOLD = -0.04;
const SQUAT_BAR_DRIFT_THRESHOLD = 0.5;
const SQUAT_GOOD_MORNING_DELTA_DEG = 12;
const SQUAT_GOOD_MORNING_MIN_FRAMES = 3;
const BENCH_FOREARM_TILT_THRESHOLD_DEG = 12;
const DEADLIFT_BAR_DRIFT_THRESHOLD = 0.38;
const DEADLIFT_EARLY_HIP_RISE_THRESHOLD_PX = 8;
const DEADLIFT_EARLY_HIP_RISE_RATIO_THRESHOLD = 1.3;
const DEADLIFT_SOFT_LOCKOUT_THRESHOLD_DEG = 162;
const LOW_CONFIDENCE_THRESHOLD = 0.55;

function clampIndex(index: number, length: number): number {
  if (!Number.isFinite(index)) {
    return 0;
  }
  if (index <= 0) {
    return 0;
  }
  if (index >= length) {
    return length - 1;
  }
  return Math.trunc(index);
}

function computeBenchPauseMs(
  frames: PreprocessedFrame[],
  startIdx: number,
  pivotIdx: number,
  endIdx: number,
): number {
  if (frames.length === 0) {
    return 0;
  }

  const start = clampIndex(startIdx, frames.length);
  const pivot = clampIndex(pivotIdx, frames.length);
  const end = clampIndex(endIdx, frames.length);

  // Resolution-independent pause detection: time the barbell stays within 8%
  // of the rep's vertical range around the bottom turning point.
  const pivotY = frames[pivot].joints.barProxy.y;
  const topY = Math.min(
    frames[start].joints.barProxy.y,
    frames[end].joints.barProxy.y,
  );
  const excursion = Math.max(12, pivotY - topY);
  const dwellBandPx = Math.max(4, excursion * 0.08);

  let left = pivot;
  let right = pivot;

  while (
    left > start &&
    pivotY - frames[left - 1].joints.barProxy.y <= dwellBandPx
  ) {
    left -= 1;
  }

  while (
    right < end &&
    pivotY - frames[right + 1].joints.barProxy.y <= dwellBandPx
  ) {
    right += 1;
  }

  const startTs = frames[left]?.timestampMs ?? 0;
  const endTs = frames[right]?.timestampMs ?? startTs;

  return Math.max(0, endTs - startTs);
}

function computePrimaryAngleDeg(
  frame: PreprocessedFrame,
  liftFamily: FormLiftFamily,
): number | null {
  const joints = frame.joints;

  switch (liftFamily) {
    case 'squat':
      return round1(
        calculateJointAngleDeg(joints.hip, joints.knee, joints.ankle),
      );
    case 'bench':
      return round1(
        calculateJointAngleDeg(joints.shoulder, joints.elbow, joints.wrist),
      );
    case 'deadlift':
      return round1(
        calculateJointAngleDeg(joints.shoulder, joints.hip, joints.knee),
      );
    default:
      return null;
  }
}

function computeSecondaryMetric(
  frame: PreprocessedFrame,
  liftFamily: FormLiftFamily,
): number | null {
  const joints = frame.joints;

  switch (liftFamily) {
    case 'squat':
      return round1(calculateAngleFromVerticalDeg(joints.hip, joints.shoulder));
    case 'bench':
      return round1(calculateAngleFromVerticalDeg(joints.elbow, joints.wrist));
    case 'deadlift':
      return round1(
        calculateJointAngleDeg(joints.shoulder, joints.hip, joints.knee),
      );
    default:
      return null;
  }
}

function buildFrameAnnotations(
  frames: PreprocessedFrame[],
  windows: SegmentedRepWindow[],
  liftFamily: FormLiftFamily,
): {
  frameJoints: FormAnalysisReport['frameJoints'];
  barPath: BarPathPoint[];
} {
  const count = frames.length;
  const phases = new Array<LiftPhase>(count).fill('IDLE');
  const repNumbers = new Array<number>(count).fill(0);

  for (let r = 0; r < windows.length; r++) {
    const window = windows[r];
    const start = clampIndex(window.startIdx, count);
    const pivot = clampIndex(window.pivotIdx, count);
    const end = clampIndex(window.endIdx, count);

    for (let i = start; i <= end; i++) {
      let phase: LiftPhase;

      if (liftFamily === 'deadlift') {
        if (i < pivot) {
          phase = 'CONCENTRIC';
        } else if (i === pivot) {
          phase = 'LOCKOUT';
        } else {
          phase = 'ECCENTRIC';
        }
      } else {
        if (i < pivot) {
          phase = 'ECCENTRIC';
        } else if (i === pivot) {
          phase = 'BOTTOM';
        } else {
          phase = 'CONCENTRIC';
        }
      }

      phases[i] = phase;
      repNumbers[i] = r + 1;
    }
  }

  const frameJoints = frames.map((frame, index) => ({
    timestampMs: frame.timestampMs,
    joints: frame.joints,
    phase: phases[index] ?? 'IDLE',
    repNumber: repNumbers[index] ?? 0,
    primaryAngleDeg: computePrimaryAngleDeg(frame, liftFamily),
    secondaryMetric: computeSecondaryMetric(frame, liftFamily),
  }));

  const barPath = frames.map((frame, index) => ({
    timestampMs: frame.timestampMs,
    x: frame.joints.barProxy.x,
    y: frame.joints.barProxy.y,
    phase: phases[index] ?? 'IDLE',
    velocityPxPerSec: frame.barVelocityY,
    repNumber: repNumbers[index] ?? 0,
  }));

  return { frameJoints, barPath };
}

function readNumberField(rep: FormRepMetric, key: string): number | null {
  const value = (rep as unknown as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readFlags(rep: FormRepMetric): string[] {
  const value = (rep as unknown as { flags?: unknown }).flags;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function summarizeFlags(reps: FormRepMetric[]): Record<string, number> {
  const summary: Record<string, number> = {};

  for (const rep of reps) {
    for (const flag of readFlags(rep)) {
      summary[flag] = (summary[flag] ?? 0) + 1;
    }
  }

  return summary;
}

function getTopFlag(flagSummary: Record<string, number>): string | null {
  const entries = Object.entries(flagSummary);
  if (entries.length === 0) {
    return null;
  }

  entries.sort((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return a[0].localeCompare(b[0]);
  });

  return entries[0][0];
}

function createInsufficientFramesReport(
  options: {
    liftFamily: FormLiftFamily;
    source: FormAnalysisSource;
    calibration?: PlateCalibration | null;
  },
  preprocessed: ReturnType<typeof preprocessPoseFrames>,
): FormAnalysisReport {
  const calibration = options.calibration ?? null;

  return {
    liftFamily: options.liftFamily,
    source: options.source,
    activeSide: preprocessed.activeSide,
    durationMs: 0,
    fps: preprocessed.fps,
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
    avgConfidence: preprocessed.avgConfidence,
    calibrated: Boolean(calibration),
    calibration,
    barPath: [],
    frameJoints: [],
    warnings: ['insufficient_frames'],
  };
}

export function analyzePoseFrames(
  frames: PoseFrame[],
  options: {
    liftFamily: FormLiftFamily;
    source: FormAnalysisSource;
    calibration?: PlateCalibration | null;
  },
): FormAnalysisReport {
  const liftFamily = options.liftFamily;
  const calibration = options.calibration ?? null;

  const preprocessed = preprocessPoseFrames(frames, liftFamily);
  const preprocessedFrames = preprocessed.frames;

  if (preprocessedFrames.length < MIN_PREPROCESSED_FRAMES) {
    return createInsufficientFramesReport(options, preprocessed);
  }

  const count = preprocessedFrames.length;
  const timestampsMs = preprocessedFrames.map((frame) => frame.timestampMs);
  const hipYs = preprocessedFrames.map((frame) => frame.joints.hip.y);
  const barYs = preprocessedFrames.map((frame) => frame.joints.barProxy.y);

  const femurPx = Math.max(
    MIN_REFERENCE_PX,
    median(
      preprocessedFrames.map((frame) =>
        distance2D(frame.joints.hip, frame.joints.knee),
      ),
    ),
  );

  const upperArmPx = Math.max(
    MIN_REFERENCE_PX,
    median(
      preprocessedFrames.map((frame) =>
        distance2D(frame.joints.shoulder, frame.joints.elbow),
      ),
    ),
  );

  const torsoPx = Math.max(
    MIN_REFERENCE_PX,
    median(
      preprocessedFrames.map((frame) =>
        distance2D(frame.joints.hip, frame.joints.shoulder),
      ),
    ),
  );

  let windows: SegmentedRepWindow[] = [];

  if (liftFamily === 'squat') {
    windows = segmentTopDownReps(hipYs, timestampsMs, femurPx, {
      minExcursionFrac: 0.35,
    });
  } else if (liftFamily === 'bench') {
    windows = segmentTopDownReps(barYs, timestampsMs, upperArmPx, {
      minExcursionFrac: 0.3,
    });
  } else if (liftFamily === 'deadlift') {
    windows = segmentBottomUpReps(barYs, timestampsMs, femurPx, {
      minExcursionFrac: 0.35,
    });
  } else {
    windows = segmentTopDownReps(barYs, timestampsMs, torsoPx, {
      minExcursionFrac: 0.25,
    });
  }

  const rawReps: FormRepMetric[] = [];

  for (let r = 0; r < windows.length; r++) {
    const window = windows[r];
    const startIdx = clampIndex(window.startIdx, count);
    const pivotIdx = clampIndex(window.pivotIdx, count);
    const endIdx = clampIndex(window.endIdx, count);

    const startFrame = preprocessedFrames[startIdx];
    const pivotFrame = preprocessedFrames[pivotIdx];
    const endFrame = preprocessedFrames[endIdx];

    if (!startFrame || !pivotFrame || !endFrame) {
      continue;
    }

    const repNumber = r + 1;
    const startTimeMs = timestampsMs[startIdx];
    const endTimeMs = timestampsMs[endIdx];
    const bottomTimeMs =
      liftFamily === 'deadlift' ? startTimeMs : timestampsMs[pivotIdx];
    const flags: NonNullable<FormRepMetric['flags']> = [];

    let rep: FormRepMetric;

    if (liftFamily === 'squat') {
      const eccentricMs = Math.max(
        1,
        timestampsMs[pivotIdx] - timestampsMs[startIdx],
      );
      const concentricMs = Math.max(
        1,
        timestampsMs[endIdx] - timestampsMs[pivotIdx],
      );

      const bottomHip = pivotFrame.joints.hip;
      const bottomKnee = pivotFrame.joints.knee;
      const bottomShoulder = pivotFrame.joints.shoulder;

      const squatDepthRatio = round2(
        (bottomHip.y - bottomKnee.y) / femurPx,
      );

      if (squatDepthRatio < SQUAT_SHALLOW_DEPTH_THRESHOLD) {
        flags.push('shallow_depth');
      }

      let minKnee = Number.POSITIVE_INFINITY;
      for (let i = startIdx; i <= endIdx; i++) {
        const joints = preprocessedFrames[i].joints;
        minKnee = Math.min(
          minKnee,
          calculateJointAngleDeg(joints.hip, joints.knee, joints.ankle),
        );
      }
      const minKneeAngleDeg = round1(
        Number.isFinite(minKnee) ? minKnee : 180,
      );

      let maxTorso = Number.NEGATIVE_INFINITY;
      for (let i = startIdx; i <= endIdx; i++) {
        const joints = preprocessedFrames[i].joints;
        maxTorso = Math.max(
          maxTorso,
          calculateAngleFromVerticalDeg(joints.hip, joints.shoulder),
        );
      }
      const maxTorsoLeanDeg = round1(
        Number.isFinite(maxTorso) ? maxTorso : 0,
      );

      const bottomTorso = calculateAngleFromVerticalDeg(
        bottomHip,
        bottomShoulder,
      );

      const midIdx = Math.min(
        endIdx,
        pivotIdx +
          Math.max(1, Math.round((endIdx - pivotIdx) * 0.6)),
      );

      let goodMorningStreak = 0;
      let hasGoodMorning = false;
      for (let i = pivotIdx; i <= midIdx; i++) {
        const joints = preprocessedFrames[i].joints;
        const torsoLean = calculateAngleFromVerticalDeg(
          joints.hip,
          joints.shoulder,
        );
        if (torsoLean - bottomTorso > SQUAT_GOOD_MORNING_DELTA_DEG) {
          goodMorningStreak += 1;
          if (goodMorningStreak >= SQUAT_GOOD_MORNING_MIN_FRAMES) {
            hasGoodMorning = true;
            break;
          }
        } else {
          goodMorningStreak = 0;
        }
      }

      if (hasGoodMorning) {
        flags.push('good_morning');
      }

      const startShoulderX = startFrame.joints.shoulder.x;
      let maxDriftPx = 0;
      for (let i = startIdx; i <= endIdx; i++) {
        const shoulderX = preprocessedFrames[i].joints.shoulder.x;
        maxDriftPx = Math.max(
          maxDriftPx,
          Math.abs(shoulderX - startShoulderX),
        );
      }

      const barDriftNorm = round2(maxDriftPx / femurPx);
      if (barDriftNorm > SQUAT_BAR_DRIFT_THRESHOLD) {
        flags.push('bar_drift');
      }

      const hipDeltaY = Math.max(
        0,
        pivotFrame.joints.hip.y - endFrame.joints.hip.y,
      );
      const shoulderDeltaY = Math.max(
        0,
        pivotFrame.joints.shoulder.y - endFrame.joints.shoulder.y,
      );
      const verticalTravelPx =
        shoulderDeltaY > 0 && hipDeltaY > 0
          ? 0.5 * hipDeltaY + 0.5 * shoulderDeltaY
          : Math.max(hipDeltaY, shoulderDeltaY);

      const meanConcentricVelocityPxPerSec = round1(
        verticalTravelPx / Math.max(0.1, concentricMs / 1000),
      );

      rep = {
        repNumber,
        startTimeMs,
        bottomTimeMs,
        endTimeMs,
        eccentricMs,
        concentricMs,
        squatDepthRatio,
        minKneeAngleDeg,
        maxTorsoLeanDeg,
        barDriftNorm,
        meanConcentricVelocityPxPerSec,
        velocityLossPct: 0,
        flags,
      };
    } else if (liftFamily === 'bench') {
      const eccentricMs = Math.max(
        1,
        timestampsMs[pivotIdx] - timestampsMs[startIdx],
      );
      const concentricMs = Math.max(
        1,
        timestampsMs[endIdx] - timestampsMs[pivotIdx],
      );

      const benchPauseMs = computeBenchPauseMs(
        preprocessedFrames,
        startIdx,
        pivotIdx,
        endIdx,
      );

      if (benchPauseMs < MIN_BENCH_PAUSE_MS) {
        flags.push('no_pause');
      }

      const bottomElbow = pivotFrame.joints.elbow;
      const bottomWrist = pivotFrame.joints.wrist;
      const rawForearmDeg = round1(
        calculateAngleFromVerticalDeg(bottomElbow, bottomWrist),
      );
      // In a real bench press the wrist is above the elbow (angle < 75°).
      // Values > 75° indicate an inverted/collapsed pose glitch rather than real tilt.
      const forearmVerticalDeviationDeg =
        rawForearmDeg <= 75 ? rawForearmDeg : undefined;

      if (
        forearmVerticalDeviationDeg !== undefined &&
        forearmVerticalDeviationDeg > BENCH_FOREARM_TILT_THRESHOLD_DEG
      ) {
        flags.push('forearm_tilt');
      }

      let minBarX = Number.POSITIVE_INFINITY;
      let maxBarX = Number.NEGATIVE_INFINITY;
      for (let i = startIdx; i <= endIdx; i++) {
        const barX = preprocessedFrames[i].joints.barProxy.x;
        minBarX = Math.min(minBarX, barX);
        maxBarX = Math.max(maxBarX, barX);
      }

      const barDriftNorm = round2(
        (Number.isFinite(maxBarX) && Number.isFinite(minBarX)
          ? maxBarX - minBarX
          : 0) / upperArmPx,
      );

      const pivotBarY = pivotFrame.joints.barProxy.y;
      const endBarY = endFrame.joints.barProxy.y;
      const meanConcentricVelocityPxPerSec = round1(
        Math.max(
          0,
          (pivotBarY - endBarY) / Math.max(0.1, concentricMs / 1000),
        ),
      );

      rep = {
        repNumber,
        startTimeMs,
        bottomTimeMs,
        endTimeMs,
        eccentricMs,
        concentricMs,
        benchPauseMs,
        forearmVerticalDeviationDeg,
        barDriftNorm,
        meanConcentricVelocityPxPerSec,
        velocityLossPct: 0,
        flags,
      };
    } else if (liftFamily === 'deadlift') {
      const concentricMs = Math.max(
        1,
        timestampsMs[pivotIdx] - timestampsMs[startIdx],
      );
      const eccentricMs = Math.max(
        0,
        timestampsMs[endIdx] - timestampsMs[pivotIdx],
      );

      const startHipY = startFrame.joints.hip.y;
      const startShoulderY = startFrame.joints.shoulder.y;
      const windowStartIdx = Math.min(
        pivotIdx,
        startIdx + Math.max(1, Math.round((pivotIdx - startIdx) * 0.15)),
      );
      const windowEndIdx = Math.min(
        pivotIdx,
        startIdx + Math.max(1, Math.round((pivotIdx - startIdx) * 0.45)),
      );

      let maxHipRiseRatio = 0;
      let peakHipRise = 0;
      for (let i = windowStartIdx; i <= windowEndIdx; i++) {
        const hipRise = Math.max(0, startHipY - preprocessedFrames[i].joints.hip.y);
        const shoulderRise = Math.max(1, startShoulderY - preprocessedFrames[i].joints.shoulder.y);
        if (hipRise > DEADLIFT_EARLY_HIP_RISE_THRESHOLD_PX) {
          const ratio = hipRise / shoulderRise;
          if (ratio > maxHipRiseRatio) {
            maxHipRiseRatio = ratio;
            peakHipRise = hipRise;
          }
        }
      }
      const deadliftHipRiseRatio = round2(maxHipRiseRatio);

      if (
        peakHipRise > DEADLIFT_EARLY_HIP_RISE_THRESHOLD_PX &&
        deadliftHipRiseRatio > DEADLIFT_EARLY_HIP_RISE_RATIO_THRESHOLD
      ) {
        flags.push('early_hip_rise');
      }

      let maxDriftPx = 0;
      for (let i = startIdx; i <= pivotIdx; i++) {
        const joints = preprocessedFrames[i].joints;
        maxDriftPx = Math.max(
          maxDriftPx,
          Math.abs(joints.barProxy.x - joints.ankle.x),
        );
      }

      const barDriftNorm = round2(maxDriftPx / femurPx);
      if (barDriftNorm > DEADLIFT_BAR_DRIFT_THRESHOLD) {
        flags.push('bar_drift');
      }

      const lockoutJoints = pivotFrame.joints;
      const lockoutHipAngleDeg = round1(
        calculateJointAngleDeg(
          lockoutJoints.shoulder,
          lockoutJoints.hip,
          lockoutJoints.knee,
        ),
      );

      if (lockoutHipAngleDeg < DEADLIFT_SOFT_LOCKOUT_THRESHOLD_DEG) {
        flags.push('soft_lockout');
      }

      const startBarY = startFrame.joints.barProxy.y;
      const pivotBarY = pivotFrame.joints.barProxy.y;
      const meanConcentricVelocityPxPerSec = round1(
        Math.max(
          0,
          (startBarY - pivotBarY) / Math.max(0.1, concentricMs / 1000),
        ),
      );

      rep = {
        repNumber,
        startTimeMs,
        bottomTimeMs,
        endTimeMs,
        eccentricMs,
        concentricMs,
        deadliftHipRiseRatio,
        barDriftNorm,
        lockoutHipAngleDeg,
        meanConcentricVelocityPxPerSec,
        velocityLossPct: 0,
        flags,
      };
    } else {
      const eccentricMs = Math.max(
        1,
        timestampsMs[pivotIdx] - timestampsMs[startIdx],
      );
      const concentricMs = Math.max(
        1,
        timestampsMs[endIdx] - timestampsMs[pivotIdx],
      );

      let minBarX = Number.POSITIVE_INFINITY;
      let maxBarX = Number.NEGATIVE_INFINITY;
      for (let i = startIdx; i <= endIdx; i++) {
        const barX = preprocessedFrames[i].joints.barProxy.x;
        minBarX = Math.min(minBarX, barX);
        maxBarX = Math.max(maxBarX, barX);
      }

      const barDriftNorm = round2(
        (Number.isFinite(maxBarX) && Number.isFinite(minBarX)
          ? maxBarX - minBarX
          : 0) / torsoPx,
      );

      const pivotBarY = pivotFrame.joints.barProxy.y;
      const endBarY = endFrame.joints.barProxy.y;
      const meanConcentricVelocityPxPerSec = round1(
        Math.max(
          0,
          (pivotBarY - endBarY) / Math.max(0.1, concentricMs / 1000),
        ),
      );

      rep = {
        repNumber,
        startTimeMs,
        bottomTimeMs,
        endTimeMs,
        eccentricMs,
        concentricMs,
        barDriftNorm,
        meanConcentricVelocityPxPerSec,
        velocityLossPct: 0,
        flags,
      };
    }

    rawReps.push(rep);
  }

  const calibrationResult = applyCalibrationToReps(
    rawReps,
    calibration,
    liftFamily,
  );
  const reps = calibrationResult.reps;
  const repCount = reps.length;

  const flagSummary = summarizeFlags(reps);

  let depthPassRate: number | null = null;
  if (liftFamily === 'squat') {
    const depthReps = reps.filter(
      (rep) => readNumberField(rep, 'squatDepthRatio') != null,
    );

    if (depthReps.length > 0) {
      const passed = depthReps.filter(
        (rep) => !readFlags(rep).includes('shallow_depth'),
      ).length;
      depthPassRate = round2(passed / depthReps.length);
    }
  }

  const torsoLeanValues = reps
    .map((rep) => readNumberField(rep, 'maxTorsoLeanDeg'))
    .filter((value): value is number => value != null);

  const avgTorsoLeanDeg =
    torsoLeanValues.length > 0
      ? round1(
          torsoLeanValues.reduce((sum, value) => sum + value, 0) /
            torsoLeanValues.length,
        )
      : null;

  const barDriftValues = reps
    .map((rep) => readNumberField(rep, 'barDriftNorm'))
    .filter((value): value is number => value != null);

  const maxBarDriftNorm =
    barDriftValues.length > 0
      ? round2(Math.max(...barDriftValues))
      : null;

  const warnings: string[] = [];
  if (preprocessed.avgConfidence < LOW_CONFIDENCE_THRESHOLD) {
    warnings.push('low_confidence');
  }
  if (repCount === 0) {
    warnings.push('no_reps_detected');
  }

  const { frameJoints, barPath } = buildFrameAnnotations(
    preprocessedFrames,
    windows,
    liftFamily,
  );

  const durationMs = Math.max(
    0,
    timestampsMs[count - 1] - timestampsMs[0],
  );

  return {
    liftFamily,
    source: options.source,
    activeSide: preprocessed.activeSide,
    durationMs,
    fps: preprocessed.fps,
    repCount,
    reps,
    velocityLossPct: calibrationResult.velocityLossPct,
    suggestedRpe: calibrationResult.suggestedRpe,
    firstRepMcvMs: calibrationResult.firstRepMcvMs,
    lastRepMcvMs: calibrationResult.lastRepMcvMs,
    depthPassRate,
    avgTorsoLeanDeg,
    maxBarDriftNorm,
    flagSummary,
    avgConfidence: preprocessed.avgConfidence,
    calibrated: Boolean(calibration),
    calibration,
    barPath,
    frameJoints,
    warnings,
  };
}

export function recalculateReportWithCalibration(
  report: FormAnalysisReport,
  calibration: PlateCalibration | null,
): FormAnalysisReport {
  const calibrationResult = applyCalibrationToReps(
    report.reps,
    calibration,
    report.liftFamily,
  );

  return {
    ...report,
    repCount: calibrationResult.reps.length,
    reps: calibrationResult.reps,
    velocityLossPct: calibrationResult.velocityLossPct,
    suggestedRpe: calibrationResult.suggestedRpe,
    firstRepMcvMs: calibrationResult.firstRepMcvMs,
    lastRepMcvMs: calibrationResult.lastRepMcvMs,
    calibrated: Boolean(calibration),
    calibration: calibration ?? null,
  };
}

export function buildSetFormNoteSummary(
  report: FormAnalysisReport,
  repOverride?: number,
  locale: 'zh' | 'en' = 'zh',
): string {
  const repCount =
    typeof repOverride === 'number' && Number.isFinite(repOverride)
      ? Math.max(0, Math.round(repOverride))
      : report.repCount;

  const parts: string[] = [];

  if (locale === 'en') {
    parts.push(`${repCount} ${repCount === 1 ? 'rep' : 'reps'}`);

    if (report.depthPassRate != null) {
      parts.push(`depth ${Math.round(report.depthPassRate * 100)}%`);
    }
    if (report.avgTorsoLeanDeg != null) {
      parts.push(`torso ${round1(report.avgTorsoLeanDeg)}°`);
    }
    if (report.maxBarDriftNorm != null) {
      parts.push(`drift ${round2(report.maxBarDriftNorm)}`);
    }
    if (report.velocityLossPct != null) {
      parts.push(`VL ${round1(report.velocityLossPct)}%`);
    }
    if (report.suggestedRpe != null) {
      parts.push(`RPE ${round1(report.suggestedRpe)}`);
    }

    const topFlag = getTopFlag(report.flagSummary);
    if (topFlag) {
      parts.push(`flag ${topFlag}`);
    }

    if (parts.length === 1 && report.warnings.length > 0) {
      parts.push(report.warnings[0]);
    }

    return `[Form] ${parts.join(' | ')}`;
  }

  parts.push(`${repCount} 次`);

  if (report.depthPassRate != null) {
    parts.push(`深度 ${Math.round(report.depthPassRate * 100)}%`);
  }
  if (report.avgTorsoLeanDeg != null) {
    parts.push(`躯干 ${round1(report.avgTorsoLeanDeg)}°`);
  }
  if (report.maxBarDriftNorm != null) {
    parts.push(`漂移 ${round2(report.maxBarDriftNorm)}`);
  }
  if (report.velocityLossPct != null) {
    parts.push(`掉速 ${round1(report.velocityLossPct)}%`);
  }
  if (report.suggestedRpe != null) {
    parts.push(`RPE ${round1(report.suggestedRpe)}`);
  }

  const topFlag = getTopFlag(report.flagSummary);
  if (topFlag) {
    parts.push(`问题 ${topFlag}`);
  }

  if (parts.length === 1 && report.warnings.length > 0) {
    parts.push(report.warnings[0]);
  }

  return `[Form] ${parts.join(' | ')}`;
}
