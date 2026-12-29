import { analyzePoseFrames } from './analyzers';
import { Point2DOneEuroFilter } from './filters';
import {
  ActiveSideSelector,
  calculateAngleFromVerticalDeg,
  calculateJointAngleDeg,
  distance2D,
  extractSideJoints,
} from './geometry';
import type {
  FormAnalysisReport,
  FormLiftFamily,
  LiftPhase,
  LiveFrameTelemetry,
  PlateCalibration,
  Point2D,
  PoseFrame,
  SmoothedSideJoints,
} from './types';

export const MAX_BUFFERED_FRAMES = 3600;

const FILTER_OPTIONS = { minCutoff: 1.0, beta: 0.05, dCutoff: 1.0 };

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

const MIN_REFERENCE_PX = 20;
const REFERENCE_EMA_ALPHA = 0.1;
const BASELINE_EMA_ALPHA = 0.08;
const ENTRY_SHIFT_FRAC = 0.15;
const RETURN_FRAC = 0.18;
const MIN_EXCURSION_FRAC = 0.32;
const TURN_TRIGGER_FRAC = 0.1;
const MIN_REP_DURATION_MS = 450;
const SQUAT_PARALLEL_TOLERANCE_FRAC = 0.04;
const GOOD_MORNING_DELTA_DEG = 8;
const WARNING_HOLD_MS = 2000;
const DEFAULT_DT_SEC = 1 / 30;

const SHALLOW_DEPTH_WARNING = 'shallow_depth';
const GOOD_MORNING_WARNING = 'good_morning';
const BENCH_DRIFT_WARNING = 'excessive_bar_drift';
const DEADLIFT_HIP_RISE_WARNING = 'hips_rise_early';

function createJointFilters(): Record<JointKey, Point2DOneEuroFilter> {
  const filters = {} as Record<JointKey, Point2DOneEuroFilter>;
  for (const key of JOINT_KEYS) {
    filters[key] = new Point2DOneEuroFilter(FILTER_OPTIONS);
  }
  return filters;
}

function round1(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * 10) / 10;
}

function torsoLeanDeg(joints: SmoothedSideJoints): number {
  return calculateAngleFromVerticalDeg(joints.hip, joints.shoulder);
}

function computeFrameAngles(
  joints: SmoothedSideJoints,
  liftFamily: FormLiftFamily,
): { primaryAngleDeg: number | null; secondaryMetric: number | null } {
  switch (liftFamily) {
    case 'squat':
      return {
        primaryAngleDeg: round1(
          calculateJointAngleDeg(joints.hip, joints.knee, joints.ankle),
        ),
        secondaryMetric: round1(
          calculateAngleFromVerticalDeg(joints.hip, joints.shoulder),
        ),
      };
    case 'bench':
      return {
        primaryAngleDeg: round1(
          calculateJointAngleDeg(joints.shoulder, joints.elbow, joints.wrist),
        ),
        secondaryMetric: round1(
          calculateAngleFromVerticalDeg(joints.elbow, joints.wrist),
        ),
      };
    case 'deadlift':
      return {
        primaryAngleDeg: round1(
          calculateJointAngleDeg(joints.shoulder, joints.hip, joints.knee),
        ),
        secondaryMetric: round1(
          calculateAngleFromVerticalDeg(joints.hip, joints.shoulder),
        ),
      };
    default:
      return { primaryAngleDeg: null, secondaryMetric: null };
  }
}

/**
 * Online, lightweight lift tracker used for live camera feedback.
 *
 * It smooths pose landmarks with per-joint One-Euro filters, buffers raw
 * frames for the post-set report, and runs a hysteresis FSM (IDLE ->
 * ECCENTRIC/BOTTOM/CONCENTRIC for top-down lifts, IDLE -> CONCENTRIC ->
 * LOCKOUT -> ECCENTRIC for bottom-up lifts) to count reps and raise live
 * form warnings without any lookahead.
 */
export class LiveLiftTracker {
  readonly liftFamily: FormLiftFamily;

  private readonly sideSelector = new ActiveSideSelector();
  private readonly jointFilters: Record<JointKey, Point2DOneEuroFilter>;

  private bufferedFrames: PoseFrame[] = [];

  private phase: LiftPhase = 'IDLE';
  private repCount = 0;

  private activeWarning: string | null = null;
  private warningExpiresAtMs: number | null = null;

  private baselineY: number | null = null;
  private referencePx: number | null = null;

  private repStartTimestampMs: number | null = null;
  private extremeY: number | null = null;
  private bottomTimestampMs: number | null = null;
  private bottomTorsoLeanDeg: number | null = null;
  private repCounted = false;

  private prevBarY: number | null = null;
  private barVelocityPxPerSec = 0;
  private lastTimestampMs: number | null = null;
  private calibration: PlateCalibration | null = null;
  private repStartBarX: number | null = null;
  private repStartTorsoLeanDeg: number | null = null;

  constructor(liftFamily: FormLiftFamily, calibration: PlateCalibration | null = null) {
    this.liftFamily = liftFamily;
    this.calibration = calibration;
    this.jointFilters = createJointFilters();
  }

  setCalibration(calibration: PlateCalibration | null): void {
    this.calibration = calibration;
  }

  processFrame(frame: PoseFrame): LiveFrameTelemetry {
    const timestampMs = frame.timestampMs;
    const timestampSec = timestampMs / 1000;

    this.bufferFrame(frame);

    const side = this.sideSelector.select(frame.landmarks);
    const rawJoints = extractSideJoints(frame, side, this.liftFamily);

    if (!rawJoints) {
      this.lastTimestampMs = timestampMs;
      return {
        timestampMs,
        activeSide: side,
        confidence: 0,
        phase: this.phase,
        repCount: this.repCount,
        currentRepNumber: this.phase === 'IDLE' ? this.repCount : this.repCount + 1,
        joints: null,
        primaryAngleDeg: null,
        secondaryMetric: null,
        barVelocityPxPerSec: round1(this.barVelocityPxPerSec),
        activeWarning: this.activeWarning,
      };
    }

    const joints = this.filterJoints(rawJoints, timestampSec);

    this.updateReferenceLength(joints);
    this.updateBarVelocity(joints.barProxy.y, timestampMs);
    this.advanceStateMachine(this.getTrackingY(joints), joints, timestampMs);
    this.expireWarning(timestampMs);

    this.lastTimestampMs = timestampMs;

    const { primaryAngleDeg, secondaryMetric } = computeFrameAngles(
      joints,
      this.liftFamily,
    );
    const confidence = Number.isFinite(joints.confidence)
      ? Math.min(1, Math.max(0, joints.confidence))
      : 0;

    return {
      timestampMs,
      activeSide: side,
      confidence,
      phase: this.phase,
      repCount: this.repCount,
      currentRepNumber: this.phase === 'IDLE' ? this.repCount : this.repCount + 1,
      joints,
      primaryAngleDeg,
      secondaryMetric,
      barVelocityPxPerSec: round1(this.barVelocityPxPerSec),
      barVelocityMs:
        this.calibration && Number.isFinite(this.calibration.metersPerPixel)
          ? Math.round(this.barVelocityPxPerSec * this.calibration.metersPerPixel * 100) / 100
          : null,
      activeWarning: this.activeWarning,
    };
  }

  getBufferedFrames(): PoseFrame[] {
    return this.bufferedFrames.slice();
  }

  finalizeReport(calibration: PlateCalibration | null = null): FormAnalysisReport {
    return analyzePoseFrames(this.bufferedFrames.slice(), {
      liftFamily: this.liftFamily,
      source: 'camera',
      calibration: calibration ?? null,
    });
  }

  reset(): void {
    this.bufferedFrames = [];
    this.sideSelector.reset();

    for (const key of JOINT_KEYS) {
      this.jointFilters[key].reset();
    }

    this.phase = 'IDLE';
    this.repCount = 0;
    this.activeWarning = null;
    this.warningExpiresAtMs = null;
    this.baselineY = null;
    this.referencePx = null;
    this.prevBarY = null;
    this.barVelocityPxPerSec = 0;
    this.lastTimestampMs = null;
    this.resetRepTracking();
  }

  private bufferFrame(frame: PoseFrame): void {
    this.bufferedFrames.push(frame);
    if (this.bufferedFrames.length > MAX_BUFFERED_FRAMES) {
      this.bufferedFrames.shift();
    }
  }

  private filterJoints(
    raw: SmoothedSideJoints,
    timestampSec: number,
  ): SmoothedSideJoints {
    return {
      side: raw.side,
      confidence: raw.confidence,
      head: this.filterPoint('head', raw.head, timestampSec),
      shoulder: this.filterPoint('shoulder', raw.shoulder, timestampSec),
      elbow: this.filterPoint('elbow', raw.elbow, timestampSec),
      wrist: this.filterPoint('wrist', raw.wrist, timestampSec),
      hip: this.filterPoint('hip', raw.hip, timestampSec),
      knee: this.filterPoint('knee', raw.knee, timestampSec),
      ankle: this.filterPoint('ankle', raw.ankle, timestampSec),
      barProxy: this.filterPoint('barProxy', raw.barProxy, timestampSec),
    };
  }

  private filterPoint(
    key: JointKey,
    point: Point2D,
    timestampSec: number,
  ): Point2D {
    const filtered = this.jointFilters[key].filter(point, timestampSec);
    return { x: filtered.x, y: filtered.y };
  }

  private updateReferenceLength(joints: SmoothedSideJoints): void {
    let raw: number;

    switch (this.liftFamily) {
      case 'squat':
      case 'deadlift':
        raw = distance2D(joints.hip, joints.knee);
        break;
      case 'bench':
        raw = distance2D(joints.shoulder, joints.elbow);
        break;
      default:
        raw = distance2D(joints.hip, joints.shoulder);
        break;
    }

    if (!Number.isFinite(raw) || raw <= 0) {
      return;
    }

    const clamped = Math.max(MIN_REFERENCE_PX, raw);

    if (this.referencePx === null) {
      this.referencePx = clamped;
      return;
    }

    this.referencePx = Math.max(
      MIN_REFERENCE_PX,
      this.referencePx + REFERENCE_EMA_ALPHA * (clamped - this.referencePx),
    );
  }

  private getTrackingY(joints: SmoothedSideJoints): number {
    return this.liftFamily === 'squat' ? joints.hip.y : joints.barProxy.y;
  }

  private updateBarVelocity(barY: number, timestampMs: number): void {
    if (this.prevBarY !== null && this.lastTimestampMs !== null) {
      const rawDt = (timestampMs - this.lastTimestampMs) / 1000;
      const dt = Number.isFinite(rawDt) && rawDt > 0 ? rawDt : DEFAULT_DT_SEC;
      const velocity = (this.prevBarY - barY) / dt;
      this.barVelocityPxPerSec = Number.isFinite(velocity)
        ? Math.max(-5000, Math.min(5000, velocity))
        : 0;
    }

    this.prevBarY = barY;
  }

  private advanceStateMachine(
    y: number,
    joints: SmoothedSideJoints,
    timestampMs: number,
  ): void {
    if (this.baselineY === null) {
      this.baselineY = y;
      return;
    }

    const refPx = Math.max(MIN_REFERENCE_PX, this.referencePx ?? MIN_REFERENCE_PX);

    if (this.liftFamily === 'deadlift') {
      this.advanceBottomUp(y, timestampMs, refPx, joints);
    } else {
      this.advanceTopDown(y, joints, timestampMs, refPx);
    }
  }

  private advanceTopDown(
    y: number,
    joints: SmoothedSideJoints,
    timestampMs: number,
    refPx: number,
  ): void {
    const baselineY = this.baselineY ?? y;

    switch (this.phase) {
      case 'IDLE': {
        const downwardShift = y - baselineY;
        if (downwardShift > ENTRY_SHIFT_FRAC * refPx) {
          this.beginRep(timestampMs, y);
          this.phase = 'ECCENTRIC';
        } else {
          this.baselineY =
            baselineY + BASELINE_EMA_ALPHA * (y - baselineY);
        }
        return;
      }

      case 'ECCENTRIC': {
        const extremeY = this.extremeY ?? y;
        if (y >= extremeY) {
          this.extremeY = y;
          this.bottomTimestampMs = timestampMs;
          this.bottomTorsoLeanDeg = torsoLeanDeg(joints);
        } else if (extremeY - y > TURN_TRIGGER_FRAC * refPx) {
          this.phase = 'BOTTOM';
          this.evaluateBottom(joints, timestampMs, refPx);
        }
        return;
      }

      case 'BOTTOM': {
        this.phase = 'CONCENTRIC';
        return;
      }

      case 'CONCENTRIC': {
        this.trackEarlyAscent(joints, timestampMs, baselineY, refPx);
        if (y - baselineY <= RETURN_FRAC * refPx) {
          this.completeTopDownRep(timestampMs, refPx);
        }
        return;
      }

      default:
        return;
    }
  }

  private advanceBottomUp(
    y: number,
    timestampMs: number,
    refPx: number,
    joints?: SmoothedSideJoints,
  ): void {
    const baselineY = this.baselineY ?? y;

    switch (this.phase) {
      case 'IDLE': {
        const upwardShift = baselineY - y;
        if (upwardShift > ENTRY_SHIFT_FRAC * refPx) {
          this.beginRep(timestampMs, y);
          if (joints) {
            this.repStartTorsoLeanDeg = torsoLeanDeg(joints);
          }
          this.phase = 'CONCENTRIC';
        } else {
          this.baselineY =
            baselineY + BASELINE_EMA_ALPHA * (y - baselineY);
        }
        return;
      }

      case 'CONCENTRIC': {
        const extremeY = this.extremeY ?? y;
        if (
          this.liftFamily === 'deadlift' &&
          joints &&
          this.repStartTorsoLeanDeg !== null &&
          torsoLeanDeg(joints) - this.repStartTorsoLeanDeg > GOOD_MORNING_DELTA_DEG + 2
        ) {
          this.setWarning(DEADLIFT_HIP_RISE_WARNING, timestampMs);
        }
        if (y <= extremeY) {
          this.extremeY = y;
          this.bottomTimestampMs = timestampMs;
        } else if (y - extremeY > TURN_TRIGGER_FRAC * refPx) {
          this.phase = 'LOCKOUT';
          this.maybeCountBottomUpRep(refPx);
        }
        return;
      }

      case 'LOCKOUT': {
        this.phase = 'ECCENTRIC';
        return;
      }

      case 'ECCENTRIC': {
        if (y - baselineY <= RETURN_FRAC * refPx) {
          this.maybeCountBottomUpRep(refPx);
          this.phase = 'IDLE';
          this.resetRepTracking();
        }
        return;
      }

      default:
        return;
    }
  }

  private beginRep(timestampMs: number, y: number): void {
    this.repStartTimestampMs = timestampMs;
    this.extremeY = y;
    this.bottomTimestampMs = timestampMs;
    this.bottomTorsoLeanDeg = null;
    this.repCounted = false;
  }

  private evaluateBottom(
    joints: SmoothedSideJoints,
    timestampMs: number,
    refPx: number,
  ): void {
    this.bottomTorsoLeanDeg = torsoLeanDeg(joints);

    if (this.liftFamily !== 'squat') {
      return;
    }

    const femurPx = Math.max(MIN_REFERENCE_PX, refPx);
    const reachedParallel =
      joints.hip.y >= joints.knee.y - SQUAT_PARALLEL_TOLERANCE_FRAC * femurPx;

    if (!reachedParallel) {
      this.setWarning(SHALLOW_DEPTH_WARNING, timestampMs);
    }
  }

  private trackEarlyAscent(
    joints: SmoothedSideJoints,
    timestampMs: number,
    baselineY: number,
    refPx: number,
  ): void {
    if (this.liftFamily === 'bench') {
      if (this.repStartBarX === null) {
        this.repStartBarX = joints.barProxy.x;
      } else if (
        refPx >= MIN_REFERENCE_PX &&
        Math.abs(joints.barProxy.x - this.repStartBarX) > refPx * 0.55
      ) {
        this.setWarning(BENCH_DRIFT_WARNING, timestampMs);
      }
      return;
    }

    if (this.liftFamily !== 'squat') {
      return;
    }
    if (this.bottomTorsoLeanDeg === null) {
      return;
    }

    const extremeY = this.extremeY ?? baselineY;
    const excursion = extremeY - baselineY;
    const lowerHalf = extremeY - baselineY - (joints.hip.y - baselineY);

    if (excursion <= 0 || lowerHalf < excursion * 0.5) {
      return;
    }

    if (joints.hip.y - baselineY < ENTRY_SHIFT_FRAC * refPx) {
      return;
    }

    if (torsoLeanDeg(joints) - this.bottomTorsoLeanDeg > GOOD_MORNING_DELTA_DEG) {
      this.setWarning(GOOD_MORNING_WARNING, timestampMs);
    }
  }

  private completeTopDownRep(timestampMs: number, refPx: number): void {
    const baselineY = this.baselineY ?? 0;
    const extremeY = this.extremeY ?? baselineY;
    const excursion = extremeY - baselineY;
    const startedAt = this.repStartTimestampMs ?? timestampMs;
    const durationMs = timestampMs - startedAt;

    if (
      excursion >= MIN_EXCURSION_FRAC * refPx &&
      durationMs >= MIN_REP_DURATION_MS
    ) {
      this.repCount += 1;
      this.repCounted = true;
    }

    this.phase = 'IDLE';
    this.resetRepTracking();
  }

  private maybeCountBottomUpRep(refPx: number): void {
    if (this.repCounted) {
      return;
    }

    const baselineY = this.baselineY ?? 0;
    const extremeY = this.extremeY ?? baselineY;
    const excursion = baselineY - extremeY;

    if (excursion >= MIN_EXCURSION_FRAC * refPx) {
      this.repCount += 1;
      this.repCounted = true;
    }
  }

  private resetRepTracking(): void {
    this.repStartTimestampMs = null;
    this.extremeY = null;
    this.bottomTimestampMs = null;
    this.bottomTorsoLeanDeg = null;
    this.repStartBarX = null;
    this.repStartTorsoLeanDeg = null;
    this.repCounted = false;
  }

  private setWarning(code: string, timestampMs: number): void {
    this.activeWarning = code;
    this.warningExpiresAtMs = timestampMs + WARNING_HOLD_MS;
  }

  private expireWarning(timestampMs: number): void {
    if (
      this.activeWarning !== null &&
      this.warningExpiresAtMs !== null &&
      timestampMs > this.warningExpiresAtMs
    ) {
      this.activeWarning = null;
      this.warningExpiresAtMs = null;
    }
  }
}
