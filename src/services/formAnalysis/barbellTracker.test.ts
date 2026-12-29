import { BarbellPatchTracker, type RgbaFrame } from './barbellTracker';
import { BARBELL_WORKER_SCRIPT } from './barbellWorker.web';
import { analyzeBarbellTrack } from './analyzers/barbellTrack';
import { selectDiagnosticKeyframeTargets } from './keyframeCapture.web';
import type {
  BarbellTrackSample,
  FormAnalysisReport,
} from './types';

const FRAME_WIDTH = 180;
const FRAME_HEIGHT = 320;
const FPS = 24;
const FRAME_MS = 1000 / FPS;

interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

const asFrame = (buffer: PixelBuffer): RgbaFrame => buffer as unknown as RgbaFrame;

function backgroundBuffer(): PixelBuffer {
  const data = new Uint8ClampedArray(FRAME_WIDTH * FRAME_HEIGHT * 4);
  for (let y = 0; y < FRAME_HEIGHT; y++) {
    for (let x = 0; x < FRAME_WIDTH; x++) {
      const i = (y * FRAME_WIDTH + x) * 4;
      const grain = ((x * 31 + y * 17 + (x >> 2) * 23 + (y >> 3) * 41) % 21) - 10;
      const base = 48 + grain;
      data[i] = base;
      data[i + 1] = base + 2;
      data[i + 2] = base + 5;
      data[i + 3] = 255;
    }
  }
  return { width: FRAME_WIDTH, height: FRAME_HEIGHT, data };
}

function cloneBuffer(buffer: PixelBuffer): PixelBuffer {
  return {
    width: buffer.width,
    height: buffer.height,
    data: new Uint8ClampedArray(buffer.data),
  };
}

/** Red 25 kg bumper plate: 16px radius, 12px inner rim, 4px silver hub. */
function drawPlate(buffer: PixelBuffer, cx: number, cy: number, radius = 16): void {
  const { width, height, data } = buffer;
  const innerRim = radius * 0.75;
  const hub = radius * 0.25;
  const anchorX = Math.round(cx);
  const anchorY = Math.round(cy);
  const minX = Math.max(0, Math.floor(cx - radius) - 1);
  const maxX = Math.min(width - 1, Math.ceil(cx + radius) + 1);
  const minY = Math.max(0, Math.floor(cy - radius) - 1);
  const maxY = Math.min(height - 1, Math.ceil(cy + radius) + 1);

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const r = Math.hypot(dx, dy);
      if (r > radius) continue;
      const i = (y * width + x) * 4;
      const raw = ((x - anchorX) * 11 + (y - anchorY) * 7) % 9;
      const texture = ((raw + 9) % 9) - 4;
      if (r <= hub) {
        data[i] = 198 + texture;
        data[i + 1] = 201 + texture;
        data[i + 2] = 208 + texture;
      } else if (r <= innerRim) {
        data[i] = 124 + texture;
        data[i + 1] = 20 + texture;
        data[i + 2] = 24 + texture;
      } else {
        data[i] = 212 + texture;
        data[i + 1] = 32 + texture;
        data[i + 2] = 38 + texture;
      }
      data[i + 3] = 255;
    }
  }
}

function drawSilhouette(buffer: PixelBuffer, cx: number, cy: number, half = 40): void {
  const { width, height, data } = buffer;
  const minX = Math.max(0, Math.round(cx - half));
  const maxX = Math.min(width - 1, Math.round(cx + half));
  const minY = Math.max(0, Math.round(cy - half));
  const maxY = Math.min(height - 1, Math.round(cy + half));

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const i = (y * width + x) * 4;
      data[i] = 12 + ((x * 7 + y * 11) % 7);
      data[i + 1] = 13 + ((x * 5 + y * 3) % 5);
      data[i + 2] = 14 + ((x * 3 + y * 13) % 6);
      data[i + 3] = 255;
    }
  }
}

interface Segment {
  toY: number;
  durationMs: number;
}

function buildTrack(
  startY: number,
  segments: Segment[],
  confidence = 0.92,
  curvePx = 8,
): BarbellTrackSample[] {
  const points: Array<{ t: number; y: number }> = [{ t: 0, y: startY }];
  let t = 0;
  let y = startY;

  for (const segment of segments) {
    const frameCount = Math.max(1, Math.round(segment.durationMs / FRAME_MS));
    const segmentStartT = t;
    const segmentStartY = y;
    for (let k = 1; k <= frameCount; k++) {
      const f = k / frameCount;
      points.push({
        t: segmentStartT + f * segment.durationMs,
        y: segmentStartY + (segment.toY - segmentStartY) * f,
      });
    }
    t = segmentStartT + segment.durationMs;
    y = segment.toY;
  }

  return points.map((point) => ({
    timestampMs: Math.round(point.t),
    x: 90 + curvePx * Math.sin(((point.y - startY) / 240) * Math.PI),
    y: point.y,
    confidence,
  }));
}

describe('BarbellPatchTracker', () => {
  it('tracks a moving bumper plate bidirectionally along a bench J-curve', () => {
    const background = backgroundBuffer();
    const center = (index: number) => {
      const phase = ((index - 18) / 36) * Math.PI * 2;
      return { x: 90 + 10 * Math.sin(phase), y: 70 + 30 * (1 + Math.cos(phase)) };
    };

    const frames = Array.from({ length: 37 }, (_, index) => {
      const buffer = cloneBuffer(background);
      const point = center(index);
      drawPlate(buffer, point.x, point.y);
      return asFrame(buffer);
    });

    const tracker = new BarbellPatchTracker({
      patchRadius: 8,
      searchRadius: 12,
      stride: 1,
      minScore: 0.55,
    });

    const seed = center(18);
    expect(tracker.initialize(frames[18], seed.x, seed.y)).toBe(true);

    const observed: Array<{
      index: number;
      x: number;
      y: number;
      score: number;
      occluded: boolean;
    }> = [];

    for (let i = 19; i <= 36; i++) {
      observed.push({ index: i, ...tracker.track(frames[i], Math.round(i * FRAME_MS)) });
    }

    tracker.resetToSeed();

    for (let i = 17; i >= 0; i--) {
      observed.push({ index: i, ...tracker.track(frames[i], Math.round(i * FRAME_MS)) });
    }

    for (const sample of observed) {
      const truth = center(sample.index);
      expect(sample.occluded).toBe(false);
      expect(sample.score).toBeGreaterThan(0.65);
      expect(Math.hypot(sample.x - truth.x, sample.y - truth.y)).toBeLessThan(2.0);
    }
  });

  it('flags three consecutive occluded frames and re-acquires the plate', () => {
    const background = backgroundBuffer();
    const occluded = new Set([6, 7, 8]);
    const center = (index: number) => ({ x: 90, y: 80 + index * 4 });

    const frames = Array.from({ length: 15 }, (_, index) => {
      const buffer = cloneBuffer(background);
      const point = center(index);
      drawPlate(buffer, point.x, point.y);
      if (occluded.has(index)) {
        drawSilhouette(buffer, point.x, point.y);
      }
      return asFrame(buffer);
    });

    const tracker = new BarbellPatchTracker({
      patchRadius: 8,
      searchRadius: 28,
      stride: 1,
      minScore: 0.55,
    });

    expect(tracker.initialize(frames[0], 90, 80)).toBe(true);

    const results: Array<{
      index: number;
      x: number;
      y: number;
      score: number;
      occluded: boolean;
    }> = [];

    for (let i = 1; i < frames.length; i++) {
      results.push({ index: i, ...tracker.track(frames[i], Math.round(i * FRAME_MS)) });
    }

    expect(results.filter((r) => r.occluded).map((r) => r.index)).toEqual([6, 7, 8]);

    const reacquired = results.find((r) => r.index > 8 && !r.occluded);
    expect(reacquired).toBeDefined();
    const reacquiredTruth = center(reacquired!.index);
    expect(Math.hypot(reacquired!.x - reacquiredTruth.x, reacquired!.y - reacquiredTruth.y)).toBeLessThan(3.0);

    const last = results[results.length - 1];
    const lastTruth = center(last.index);
    expect(last.occluded).toBe(false);
    expect(Math.hypot(last.x - lastTruth.x, last.y - lastTruth.y)).toBeLessThan(3.0);
  });

  it('keeps BARBELL_WORKER_SCRIPT in exact parity with BarbellPatchTracker', () => {
    const background = backgroundBuffer();
    const center = (index: number) => ({ x: 86 + index * 2, y: 200 - index * 5 });
    const frames = Array.from({ length: 12 }, (_, index) => {
      const buffer = cloneBuffer(background);
      const pt = center(index);
      drawPlate(buffer, pt.x, pt.y);
      return asFrame(buffer);
    });

    const opts = { patchRadius: 10, searchRadius: 20, stride: 2, minScore: 0.42 };
    const syncTracker = new BarbellPatchTracker(opts);
    const seed = center(0);
    expect(syncTracker.initialize(frames[0], seed.x, seed.y)).toBe(true);

    const mockSelf: {
      onmessage?: (event: { data: Record<string, unknown> }) => void;
      postMessage: (msg: Record<string, unknown>) => void;
      last?: Record<string, unknown>;
    } = {
      postMessage(msg) {
        mockSelf.last = msg;
      },
    };
    new Function('self', BARBELL_WORKER_SCRIPT)(mockSelf);
    mockSelf.onmessage?.({
      data: {
        id: 1,
        type: 'init',
        buffer: frames[0].data.buffer.slice(0),
        width: frames[0].width,
        height: frames[0].height,
        seedX: seed.x,
        seedY: seed.y,
        ...opts,
      },
    });
    expect(mockSelf.last?.ok).toBe(true);

    for (let i = 1; i < frames.length; i++) {
      const syncRes = syncTracker.track(frames[i], Math.round(i * FRAME_MS));
      mockSelf.onmessage?.({
        data: {
          id: i + 1,
          type: 'track',
          buffer: frames[i].data.buffer.slice(0),
          width: frames[i].width,
          height: frames[i].height,
          timeMs: Math.round(i * FRAME_MS),
        },
      });
      const workerRes = mockSelf.last?.result as {
        x: number;
        y: number;
        score: number;
        occluded: boolean;
      };
      expect(workerRes.occluded).toBe(syncRes.occluded);
      expect(workerRes.x).toBeCloseTo(syncRes.x, 5);
      expect(workerRes.y).toBeCloseTo(syncRes.y, 5);
      expect(workerRes.score).toBeCloseTo(syncRes.score, 5);
    }
  });
});

describe('analyzeBarbellTrack', () => {
  it('segments a six-rep bench press with pause, velocity loss and a slow grind', () => {
    const samples = buildTrack(260, [
      { toY: 200, durationMs: 600 }, // unrack from J-hooks
      { toY: 200, durationMs: 400 }, // settle at lockout
      // rep 1: slow pause
      { toY: 440, durationMs: 1100 },
      { toY: 440, durationMs: 450 },
      { toY: 200, durationMs: 900 },
      { toY: 200, durationMs: 250 },
      // rep 2
      { toY: 440, durationMs: 1100 },
      { toY: 440, durationMs: 100 },
      { toY: 200, durationMs: 920 },
      { toY: 200, durationMs: 250 },
      // rep 3
      { toY: 440, durationMs: 1100 },
      { toY: 440, durationMs: 120 },
      { toY: 200, durationMs: 950 },
      { toY: 200, durationMs: 250 },
      // rep 4: slow grind
      { toY: 440, durationMs: 1100 },
      { toY: 440, durationMs: 100 },
      { toY: 200, durationMs: 1700 },
      { toY: 200, durationMs: 300 },
      // rep 5: fast rebound
      { toY: 440, durationMs: 1000 },
      { toY: 440, durationMs: 100 },
      { toY: 200, durationMs: 880 },
      { toY: 200, durationMs: 200 },
      // rep 6 + rack
      { toY: 440, durationMs: 950 },
      { toY: 440, durationMs: 100 },
      { toY: 200, durationMs: 900 },
      { toY: 255, durationMs: 500 },
      { toY: 255, durationMs: 200 },
    ]);

    const report = analyzeBarbellTrack(samples, {
      liftFamily: 'bench',
      source: 'video',
    });

    expect(report.trackingMode).toBe('barbell');
    expect(report.repCount).toBe(6);
    expect(report.reps).toHaveLength(6);
    expect(report.avgTorsoLeanDeg).toBeNull();
    expect(report.depthPassRate).toBeNull();

    for (const rep of report.reps) {
      expect(rep.startTimeMs).toBeLessThan(rep.bottomTimeMs);
      expect(rep.bottomTimeMs).toBeLessThan(rep.endTimeMs);
      expect(rep.maxTorsoLeanDeg).toBeUndefined();
      expect(rep.minKneeAngleDeg).toBeUndefined();
      expect(rep.forearmVerticalDeviationDeg).toBeUndefined();
    }

    const reps = report.reps;

    expect(reps[0].benchPauseMs ?? 0).toBeGreaterThanOrEqual(300);

    for (const rep of reps.slice(0, 3)) {
      expect(rep.velocityLossPct ?? Infinity).toBeLessThan(15);
    }

    expect(reps[3].velocityLossPct ?? 0).toBeGreaterThan(30);
    expect(reps[4].meanConcentricVelocityPxPerSec ?? 0).toBeGreaterThan(
      (reps[3].meanConcentricVelocityPxPerSec ?? 0) * 1.4,
    );
  });

  it('detects mid-concentric sticking point position, trims static holds, and targets exact sticking frame for keyframe capture', () => {
    const samples = buildTrack(200, [
      // initial 1.2s static lockout hold
      { toY: 200, durationMs: 1200 },
      // rep 1: fast crisp rep
      { toY: 440, durationMs: 900 },
      { toY: 440, durationMs: 350 },
      { toY: 200, durationMs: 800 },
      { toY: 200, durationMs: 800 },
      // rep 2: mid-concentric sticking point
      { toY: 440, durationMs: 1000 },
      { toY: 440, durationMs: 150 },
      { toY: 368, durationMs: 200 }, // fast launch: 0% -> 30% ROM
      { toY: 332, durationMs: 650 }, // sticking stall: 30% -> 45% ROM
      { toY: 200, durationMs: 400 }, // re-accelerate: 45% -> 100% ROM
      { toY: 200, durationMs: 600 },
    ]);

    const report = analyzeBarbellTrack(samples, {
      liftFamily: 'bench',
      source: 'video',
    });

    expect(report.repCount).toBe(2);

    const rep1 = report.reps[0];
    expect(rep1.concentricMs).toBeGreaterThanOrEqual(550);
    expect(rep1.concentricMs).toBeLessThanOrEqual(1050);

    const rep2 = report.reps[1];
    expect(rep2.stickingPointTimeMs).toBeDefined();
    expect(rep2.stickingPointTimeMs!).toBeGreaterThanOrEqual(rep2.bottomTimeMs);
    expect(rep2.stickingPointTimeMs!).toBeLessThanOrEqual(rep2.endTimeMs);

    expect(rep2.stickingPointHeightPct).toBeDefined();
    expect(rep2.stickingPointHeightPct!).toBeGreaterThanOrEqual(25);
    expect(rep2.stickingPointHeightPct!).toBeLessThanOrEqual(58);

    expect(rep2.stickingPointVelocityDropPct).toBeDefined();
    expect(rep2.stickingPointVelocityDropPct!).toBeGreaterThanOrEqual(35);

    expect(typeof rep2.stickingPointX).toBe('number');
    expect(Number.isFinite(rep2.stickingPointX ?? Number.NaN)).toBe(true);
    expect(typeof rep2.stickingPointY).toBe('number');
    expect(Number.isFinite(rep2.stickingPointY ?? Number.NaN)).toBe(true);

    expect(rep2.flags).toContain('sticking_point');

    const targets = selectDiagnosticKeyframeTargets(report);
    const stickingTarget = targets.find((target) => target.tag === 'sticking_point');
    expect(stickingTarget).toBeDefined();
    if (!stickingTarget) {
      throw new Error('expected sticking_point keyframe target');
    }

    expect(stickingTarget.tag).toBe('sticking_point');
    expect(stickingTarget.repNumber).toBe(2);
    expect(stickingTarget.heightPct).toBe(rep2.stickingPointHeightPct);
    expect(
      Math.abs(stickingTarget.timestampMs - rep2.stickingPointTimeMs!),
    ).toBeLessThanOrEqual(300);
  });

  it('fuses an optional pose report into barbell-tracked squat reps', () => {
    const samples = buildTrack(
      120,
      [
        { toY: 120, durationMs: 200 },
        { toY: 280, durationMs: 1400 }, // rep 1 eccentric
        { toY: 120, durationMs: 1100 }, // rep 1 concentric
        { toY: 120, durationMs: 400 },
        { toY: 280, durationMs: 1400 }, // rep 2 eccentric
        { toY: 120, durationMs: 1100 }, // rep 2 concentric
        { toY: 120, durationMs: 400 },
      ],
      0.9,
    );

    const frameJoints = samples.map((sample) => {
      const joints = {
        shoulder: { x: 112, y: sample.y, confidence: 0.95 },
        hip: { x: 92, y: sample.y + 110, confidence: 0.95 },
        knee: { x: 130, y: 355, confidence: 0.95 },
        ankle: { x: 100, y: 460, confidence: 0.95 },
        head: { x: 112, y: sample.y - 28, confidence: 0.95 },
        elbow: { x: 128, y: sample.y + 18, confidence: 0.95 },
        wrist: { x: 118, y: sample.y + 38, confidence: 0.95 },
        barProxy: { x: sample.x, y: sample.y, confidence: 0.9 },
      };
      return {
        timestampMs: sample.timestampMs,
        ...joints,
        joints,
      };
    });

    const poseReport = {
      liftFamily: 'squat',
      source: 'video',
      trackingMode: 'pose',
      activeSide: 'left',
      durationMs: 6000,
      fps: FPS,
      repCount: 2,
      reps: [
        {
          repNumber: 1,
          startTimeMs: 200,
          bottomTimeMs: 1600,
          endTimeMs: 2700,
          squatDepthRatio: 0.98,
          minKneeAngleDeg: 87,
          maxTorsoLeanDeg: 24,
          depthPassed: true,
        },
        {
          repNumber: 2,
          startTimeMs: 3100,
          bottomTimeMs: 4500,
          endTimeMs: 5600,
          squatDepthRatio: 0.95,
          minKneeAngleDeg: 92,
          maxTorsoLeanDeg: 27,
          depthPassed: true,
        },
      ],
      velocityLossPct: 3.1,
      suggestedRpe: 8,
      firstRepMcvMs: 0.42,
      lastRepMcvMs: 0.41,
      depthPassRate: 1,
      avgTorsoLeanDeg: 25.5,
      maxBarDriftNorm: 0.05,
      flagSummary: {},
      avgConfidence: 0.9,
      calibrated: true,
      calibration: null,
      barPath: [],
      frameJoints,
      warnings: [],
    } as unknown as FormAnalysisReport;

    const report = analyzeBarbellTrack(samples, {
      liftFamily: 'squat',
      source: 'video',
      calibration: null,
      poseReport,
    });

    expect(report.repCount).toBe(2);
    expect(report.reps).toHaveLength(2);
    expect(report.depthPassRate).toBe(1);

    for (const rep of report.reps) {
      expect(rep.benchPauseMs).toBeUndefined();
      expect(typeof rep.squatDepthRatio).toBe('number');
      expect(typeof rep.minKneeAngleDeg).toBe('number');
      expect(typeof rep.maxTorsoLeanDeg).toBe('number');
    }
  });

  it('counts all 5 deadlift reps including end-of-clip top lockout hold without false sticking point, and warns if misclassified as squat', () => {
    const samples = buildTrack(500, [
      // initial 0.8s static on the floor
      { toY: 500, durationMs: 800 },
      // reps 1-4: pull up, brief lockout hold, lower, floor rest
      { toY: 220, durationMs: 1050 },
      { toY: 220, durationMs: 200 },
      { toY: 500, durationMs: 950 },
      { toY: 500, durationMs: 600 },
      { toY: 220, durationMs: 1050 },
      { toY: 220, durationMs: 200 },
      { toY: 500, durationMs: 950 },
      { toY: 500, durationMs: 600 },
      { toY: 220, durationMs: 1050 },
      { toY: 220, durationMs: 200 },
      { toY: 500, durationMs: 950 },
      { toY: 500, durationMs: 600 },
      { toY: 220, durationMs: 1050 },
      { toY: 220, durationMs: 200 },
      { toY: 500, durationMs: 950 },
      { toY: 500, durationMs: 600 },
      // rep 5: pull to lockout, long top hold with slight settle/shrug, clip ends at lockout
      { toY: 220, durationMs: 1150 },
      { toY: 226, durationMs: 600 },
      { toY: 218, durationMs: 500 },
      { toY: 220, durationMs: 500 },
    ]);

    const deadliftPoseReport = {
      liftFamily: 'deadlift',
      source: 'video',
      trackingMode: 'pose',
      activeSide: 'left',
      durationMs: 20000,
      fps: FPS,
      repCount: 5,
      reps: [],
      velocityLossPct: null,
      suggestedRpe: null,
      firstRepMcvMs: null,
      lastRepMcvMs: null,
      depthPassRate: null,
      avgTorsoLeanDeg: 45,
      maxBarDriftNorm: 0.05,
      flagSummary: {},
      avgConfidence: 0.9,
      calibrated: false,
      calibration: null,
      barPath: [],
      frameJoints: samples.map((sample) => ({
        timestampMs: sample.timestampMs,
        joints: {
          side: 'left' as const,
          confidence: 0.95,
          head: { x: 100, y: 120 },
          shoulder: { x: 100, y: 150 },
          elbow: { x: 100, y: 200 },
          wrist: { x: 100, y: 240 },
          // Hip is always above knee in a deadlift (smaller Y)
          hip: { x: 100, y: 260 },
          knee: { x: 102, y: 370 },
          ankle: { x: 100, y: 480 },
          barProxy: { x: sample.x, y: sample.y },
        },
        phase: 'CONCENTRIC' as const,
        repNumber: 1,
        primaryAngleDeg: null,
        secondaryMetric: null,
      })),
      warnings: [],
    } as unknown as FormAnalysisReport;

    const report = analyzeBarbellTrack(samples, {
      liftFamily: 'deadlift',
      source: 'video',
      poseReport: deadliftPoseReport,
    });

    expect(report.repCount).toBe(5);
    expect(report.reps).toHaveLength(5);
    expect(report.depthPassRate).toBeNull();
    for (const rep of report.reps) {
      expect(rep.squatDepthRatio).toBeUndefined();
      expect(rep.minKneeAngleDeg).toBeUndefined();
      expect(rep.flags).not.toContain('shallow_depth');
    }

    const lastRep = report.reps[4];
    expect(lastRep.concentricMs).toBeGreaterThanOrEqual(800);
    expect(lastRep.concentricMs).toBeLessThanOrEqual(1550);
    expect(lastRep.flags).not.toContain('sticking_point');
    expect(lastRep.stickingPointTimeMs).toBeUndefined();
    expect(report.warnings).not.toContain('lift_direction_mismatch_deadlift');

    const misclassified = analyzeBarbellTrack(samples, {
      liftFamily: 'squat',
      source: 'video',
    });

    expect(misclassified.warnings).toContain('lift_direction_mismatch_deadlift');
  });
});
