import {
  OneEuroFilter,
  Point2DOneEuroFilter,
  savitzkyGolaySmooth,
  savitzkyGolayDerivative,
} from './filters';
import {
  ActiveSideSelector,
  calculateAngleFromVerticalDeg,
  calculateJointAngleDeg,
  toPixelPoint,
} from './geometry';
import {
  applyCalibrationToReps,
  computeVelocityLossPct,
  createPlateCalibration,
  estimateRpeFromVelocityLoss,
} from './vbt';
import { MEDIAPIPE_LANDMARK } from './types';
import type { FormRepMetric, NormalizedLandmark } from './types';

function makeLandmarks(
  leftVisibility: number,
  rightVisibility: number
): NormalizedLandmark[] {
  const landmarks: NormalizedLandmark[] = Array.from({ length: 29 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 0.5,
  }));

  const leftIndices = [
    MEDIAPIPE_LANDMARK.LEFT_SHOULDER,
    MEDIAPIPE_LANDMARK.LEFT_HIP,
    MEDIAPIPE_LANDMARK.LEFT_KNEE,
    MEDIAPIPE_LANDMARK.LEFT_ANKLE,
  ];
  const rightIndices = [
    MEDIAPIPE_LANDMARK.RIGHT_SHOULDER,
    MEDIAPIPE_LANDMARK.RIGHT_HIP,
    MEDIAPIPE_LANDMARK.RIGHT_KNEE,
    MEDIAPIPE_LANDMARK.RIGHT_ANKLE,
  ];

  for (const idx of leftIndices) {
    landmarks[idx] = { x: 0.5, y: 0.5, visibility: leftVisibility };
  }
  for (const idx of rightIndices) {
    landmarks[idx] = { x: 0.5, y: 0.5, visibility: rightVisibility };
  }

  return landmarks;
}

function makeRep(velocityPxPerSec: number): FormRepMetric {
  return {
    meanConcentricVelocityPxPerSec: velocityPxPerSec,
  } as unknown as FormRepMetric;
}

function rmse(actual: number[], expected: number[]): number {
  const total = actual.reduce(
    (sum, value, index) => sum + (value - expected[index]) ** 2,
    0
  );
  return Math.sqrt(total / actual.length);
}

describe('OneEuroFilter', () => {
  it('suppresses jitter on a noisy stationary signal', () => {
    const filter = new OneEuroFilter();
    const trueValue = 100;
    const rawMaxDeviation = 3;

    let filteredMaxDeviation = 0;

    for (let i = 0; i < 120; i++) {
      const noisy =
        trueValue + (i % 2 === 0 ? rawMaxDeviation : -rawMaxDeviation);
      const output = filter.filter(noisy, i / 60);

      if (i >= 10) {
        filteredMaxDeviation = Math.max(
          filteredMaxDeviation,
          Math.abs(output - trueValue)
        );
      }
    }

    expect(filteredMaxDeviation).toBeLessThan(1);
    expect(filteredMaxDeviation).toBeLessThan(rawMaxDeviation);
  });

  it('tracks a step motion quickly without excessive lag', () => {
    const filter = new OneEuroFilter();

    for (let i = 0; i < 30; i++) {
      filter.filter(0, i / 60);
    }

    const firstAfterStep = filter.filter(100, 30 / 60);
    expect(firstAfterStep).toBeGreaterThan(50);

    let output = firstAfterStep;
    for (let i = 31; i < 45; i++) {
      output = filter.filter(100, i / 60);
    }

    expect(Math.abs(output - 100)).toBeLessThan(0.5);
  });

  it('tracks a ramp motion closely', () => {
    const filter = new OneEuroFilter();
    let maxError = 0;

    for (let i = 0; i < 240; i++) {
      const value = i; // 60 units/sec at 60 FPS
      const output = filter.filter(value, i / 60);

      if (i >= 60) {
        maxError = Math.max(maxError, Math.abs(output - value));
      }
    }

    expect(maxError).toBeLessThan(3);
  });

  it('resets internal state so the next sample is returned raw', () => {
    const filter = new OneEuroFilter();

    expect(filter.filter(10, 0)).toBe(10);
    filter.filter(20, 1 / 60);

    filter.reset();

    expect(filter.filter(5, 0)).toBe(5);
    expect(filter.filter(5, 1 / 60)).toBeCloseTo(5, 12);
  });
});

describe('Point2DOneEuroFilter', () => {
  it('suppresses jitter on both axes of a stationary point', () => {
    const filter = new Point2DOneEuroFilter();
    const trueX = 200;
    const trueY = 300;
    const noiseAmplitude = 4;

    let maxXDeviation = 0;
    let maxYDeviation = 0;

    for (let i = 0; i < 120; i++) {
      const noise = i % 2 === 0 ? noiseAmplitude : -noiseAmplitude;
      const output = filter.filter(
        { x: trueX + noise, y: trueY + noise },
        i / 60
      );

      if (i >= 10) {
        maxXDeviation = Math.max(maxXDeviation, Math.abs(output.x - trueX));
        maxYDeviation = Math.max(maxYDeviation, Math.abs(output.y - trueY));
      }
    }

    expect(maxXDeviation).toBeLessThan(2);
    expect(maxYDeviation).toBeLessThan(2);
  });

  it('returns the first point unchanged and resets cleanly', () => {
    const filter = new Point2DOneEuroFilter();

    expect(filter.filter({ x: 1, y: 2 }, 0)).toEqual({ x: 1, y: 2 });

    const filtered = filter.filter({ x: 3, y: 4 }, 1 / 60);
    expect(filtered.x).toBeGreaterThan(1);
    expect(filtered.x).toBeLessThan(3);
    expect(filtered.y).toBeGreaterThan(2);
    expect(filtered.y).toBeLessThan(4);

    filter.reset();

    expect(filter.filter({ x: 10, y: 20 }, 0)).toEqual({ x: 10, y: 20 });
  });
});

describe('savitzkyGolaySmooth', () => {
  it('reduces noise while preserving a peak', () => {
    const clean: number[] = [];

    for (let i = 0; i <= 60; i++) {
      const offset = i - 30;
      clean.push(10 + 50 * Math.exp(-(offset * offset) / (2 * 3 * 3)));
    }

    const noisy = clean.map(
      (value, index) => value + (index % 2 === 0 ? 1.5 : -1.5)
    );
    const smoothed = savitzkyGolaySmooth(noisy, 7);

    const noisyError = rmse(noisy, clean);
    const smoothedError = rmse(smoothed, clean);

    expect(smoothedError).toBeLessThan(noisyError * 0.5);

    const smoothedPeak = Math.max(...smoothed);
    expect(smoothedPeak).toBeGreaterThan(58);
    expect(smoothedPeak).toBeLessThan(61);
  });

  it('preserves constant signals exactly and handles short inputs', () => {
    const constant = new Array<number>(20).fill(12);
    const smoothedConstant = savitzkyGolaySmooth(constant, 7);

    for (const value of smoothedConstant) {
      expect(value).toBeCloseTo(12, 10);
    }

    expect(savitzkyGolaySmooth([], 7)).toEqual([]);
    expect(savitzkyGolaySmooth([1, 2, 3], 7)).toEqual([1, 2, 3]);
  });
});

describe('savitzkyGolayDerivative', () => {
  it('matches the analytical derivative of a synthetic sine wave within 5%', () => {
    const sampleRate = 30;
    const durationSec = 4;
    const sampleCount = sampleRate * durationSec + 1;

    const timestamps: number[] = [];
    const values: number[] = [];
    const analytical: number[] = [];

    for (let i = 0; i < sampleCount; i++) {
      const t = i / sampleRate;
      timestamps.push(t);
      values.push(100 * Math.sin(2 * Math.PI * 0.5 * t));
      analytical.push(
        100 * 2 * Math.PI * 0.5 * Math.cos(2 * Math.PI * 0.5 * t)
      );
    }

    const derivativeAmplitude = 100 * 2 * Math.PI * 0.5;

    for (const windowSize of [5, 7]) {
      const derivative = savitzkyGolayDerivative(
        values,
        timestamps,
        windowSize
      );

      expect(derivative).toHaveLength(sampleCount);

      for (let i = 5; i <= sampleCount - 6; i++) {
        const absoluteError = Math.abs(derivative[i] - analytical[i]);
        expect(absoluteError).toBeLessThan(0.05 * derivativeAmplitude);

        if (Math.abs(analytical[i]) > 0.5 * derivativeAmplitude) {
          const relativeError = absoluteError / Math.abs(analytical[i]);
          expect(relativeError).toBeLessThan(0.05);
        }
      }
    }
  });

  it('computes exact derivatives for a linear ramp in interior points', () => {
    const timestamps = Array.from({ length: 20 }, (_, i) => i / 30);
    const values = timestamps.map((t) => 3 * t + 2);

    const derivative = savitzkyGolayDerivative(values, timestamps, 7);

    for (let i = 5; i <= 14; i++) {
      expect(derivative[i]).toBeCloseTo(3, 5);
    }
  });

  it('handles empty and single-sample inputs', () => {
    expect(savitzkyGolayDerivative([], [], 7)).toEqual([]);
    expect(savitzkyGolayDerivative([42], [0], 7)).toEqual([0]);
  });
});

describe('geometry', () => {
  it('corrects aspect ratio for a 9:16 portrait video right angle', () => {
    const videoWidth = 540;
    const videoHeight = 960;

    const vertexNorm = { x: 0.5, y: 0.5 };
    const aNorm = { x: 420 / videoWidth, y: 630 / videoHeight };
    const cNorm = { x: 120 / videoWidth, y: 630 / videoHeight };

    const vertexPx = toPixelPoint(vertexNorm, videoWidth, videoHeight);
    const aPx = toPixelPoint(aNorm, videoWidth, videoHeight);
    const cPx = toPixelPoint(cNorm, videoWidth, videoHeight);

    expect(vertexPx.x).toBeCloseTo(270, 6);
    expect(vertexPx.y).toBeCloseTo(480, 6);
    expect(aPx.x).toBeCloseTo(420, 6);
    expect(aPx.y).toBeCloseTo(630, 6);
    expect(cPx.x).toBeCloseTo(120, 6);
    expect(cPx.y).toBeCloseTo(630, 6);

    const correctedAngle = calculateJointAngleDeg(aPx, vertexPx, cPx);
    expect(correctedAngle).toBeCloseTo(90, 5);

    const naiveNormalizedAngle = calculateJointAngleDeg(
      aNorm,
      vertexNorm,
      cNorm
    );
    expect(Math.abs(naiveNormalizedAngle - 90)).toBeGreaterThan(15);
  });

  it('calculates angle from vertical for upright, 45-degree lean and horizontal', () => {
    const base = { x: 100, y: 100 };

    expect(
      calculateAngleFromVerticalDeg(base, { x: 100, y: 40 })
    ).toBeCloseTo(0, 5);

    expect(
      calculateAngleFromVerticalDeg(base, { x: 160, y: 40 })
    ).toBeCloseTo(45, 5);

    expect(
      calculateAngleFromVerticalDeg(base, { x: 160, y: 100 })
    ).toBeCloseTo(90, 5);
  });

  it('does not flip ActiveSideSelector on 1-5 noisy frames', () => {
    const selector = new ActiveSideSelector();

    expect(selector.select(makeLandmarks(0.9, 0.5))).toBe('left');

    for (let i = 0; i < 5; i++) {
      expect(selector.select(makeLandmarks(0.65, 0.95))).toBe('left');
    }
  });

  it('flips ActiveSideSelector after 10 consecutive frames with > 0.12 margin', () => {
    const selector = new ActiveSideSelector();

    expect(selector.select(makeLandmarks(0.9, 0.5))).toBe('left');

    // A frame where the current side is still stronger resets the challenger.
    for (let i = 0; i < 5; i++) {
      expect(selector.select(makeLandmarks(0.65, 0.95))).toBe('left');
    }
    expect(selector.select(makeLandmarks(0.9, 0.5))).toBe('left');

    for (let i = 0; i < 9; i++) {
      expect(selector.select(makeLandmarks(0.65, 0.95))).toBe('left');
    }

    expect(selector.select(makeLandmarks(0.65, 0.95))).toBe('right');
    expect(selector.getCurrentSide()).toBe('right');
  });

  it('respects the hysteresis margin threshold', () => {
    const selector = new ActiveSideSelector();

    expect(selector.select(makeLandmarks(0.8, 0.7))).toBe('left');

    for (let i = 0; i < 20; i++) {
      expect(selector.select(makeLandmarks(0.8, 0.9))).toBe('left');
    }
  });

  it('resets ActiveSideSelector to initial selection behavior', () => {
    const selector = new ActiveSideSelector();

    selector.select(makeLandmarks(0.9, 0.5));
    selector.reset();

    expect(selector.select(makeLandmarks(0.3, 0.7))).toBe('right');
  });
});

describe('vbt', () => {
  it('computeVelocityLossPct is scale-invariant between px/s and m/s', () => {
    const fastPx = 1000;
    const currentPx = 750;
    const lossPx = computeVelocityLossPct(fastPx, currentPx);

    expect(lossPx).toBe(25);
    expect(computeVelocityLossPct(fastPx * 0.001, currentPx * 0.001)).toBe(
      lossPx
    );
    expect(computeVelocityLossPct(fastPx * 0.000438, currentPx * 0.000438)).toBe(
      lossPx
    );
  });

  it('computeVelocityLossPct clamps and handles invalid values', () => {
    expect(computeVelocityLossPct(100, 100)).toBe(0);
    expect(computeVelocityLossPct(100, 120)).toBe(0);
    expect(computeVelocityLossPct(100, -50)).toBe(100);
    expect(computeVelocityLossPct(0, 50)).toBe(0);
    expect(computeVelocityLossPct(Number.NaN, 50)).toBe(0);
  });

  it('estimateRpeFromVelocityLoss returns null for single rep', () => {
    expect(estimateRpeFromVelocityLoss(25, 'squat', 1)).toBeNull();
    expect(estimateRpeFromVelocityLoss(25, 'squat', 0)).toBeNull();
    expect(estimateRpeFromVelocityLoss(null, 'squat', 5)).toBeNull();
    expect(estimateRpeFromVelocityLoss(Number.NaN, 'squat', 5)).toBeNull();
  });

  it('maps squat velocity loss percentages to expected RPE bands', () => {
    const squatBands: Array<[number, number]> = [
      [0, 6.0],
      [5.9, 6.0],
      [6, 6.5],
      [10.9, 6.5],
      [11, 7.0],
      [15.9, 7.0],
      [16, 7.5],
      [20, 7.5],
      [21, 8.0],
      [25.9, 8.0],
      [26, 8.5],
      [30.9, 8.5],
      [31, 9.0],
      [35.9, 9.0],
      [36, 9.5],
      [41.9, 9.5],
      [42, 10.0],
      [55, 10.0],
    ];

    for (const [velocityLossPct, expectedRpe] of squatBands) {
      expect(estimateRpeFromVelocityLoss(velocityLossPct, 'squat', 5)).toBe(
        expectedRpe
      );
    }
  });

  it('createPlateCalibration(64, 450) computes meters per pixel', () => {
    const calibration = createPlateCalibration(64, 450);

    expect(calibration).not.toBeNull();
    expect(calibration!.plateDiameterPx).toBe(64);
    expect(calibration!.plateDiameterMm).toBe(450);
    expect(calibration!.metersPerPixel).toBeCloseTo(450 / 1000 / 64, 10);
    expect(calibration!.metersPerPixel).toBeCloseTo(0.00703125, 10);

    expect(createPlateCalibration(5, 450)).toBeNull();
    expect(createPlateCalibration(64, 0)).toBeNull();
    expect(createPlateCalibration(Number.NaN, 450)).toBeNull();
  });

  it('applyCalibrationToReps toggles meanConcentricVelocityMs and computes multi-rep metrics', () => {
    const calibration = createPlateCalibration(64, 450)!;
    const reps = [makeRep(100), makeRep(90), makeRep(80)];

    const calibrated = applyCalibrationToReps(reps, calibration, 'squat');

    expect(calibrated.reps).toHaveLength(3);
    expect(calibrated.reps[0].meanConcentricVelocityMs).toBeCloseTo(0.7, 2);
    expect(calibrated.reps[1].meanConcentricVelocityMs).toBeCloseTo(0.63, 2);
    expect(calibrated.reps[2].meanConcentricVelocityMs).toBeCloseTo(0.56, 2);

    expect(calibrated.reps[0].velocityLossPct).toBe(0);
    expect(calibrated.reps[1].velocityLossPct).toBe(10);
    expect(calibrated.reps[2].velocityLossPct).toBe(20);

    expect(calibrated.firstRepMcvMs).toBeCloseTo(0.7, 2);
    expect(calibrated.lastRepMcvMs).toBeCloseTo(0.56, 2);
    expect(calibrated.velocityLossPct).toBe(20);
    expect(calibrated.suggestedRpe).toBe(7.5);

    const uncalibrated = applyCalibrationToReps(reps, null, 'squat');

    for (const rep of uncalibrated.reps) {
      expect('meanConcentricVelocityMs' in rep).toBe(false);
      expect(
        (rep as Partial<FormRepMetric>).meanConcentricVelocityMs
      ).toBeUndefined();
    }

    expect(uncalibrated.firstRepMcvMs).toBeNull();
    expect(uncalibrated.lastRepMcvMs).toBeNull();
    expect(uncalibrated.velocityLossPct).toBe(20);
    expect(uncalibrated.suggestedRpe).toBe(7.5);

    const toggledOff = applyCalibrationToReps(
      calibrated.reps,
      null,
      'squat'
    );

    for (const rep of toggledOff.reps) {
      expect('meanConcentricVelocityMs' in rep).toBe(false);
    }
  });

  it('estimates single-rep RPE from calibrated MCV but not when uncalibrated', () => {
    const calibration = createPlateCalibration(64, 450)!;
    const singleRep = [makeRep(100)];

    const uncalibrated = applyCalibrationToReps(singleRep, null, 'squat');
    expect(uncalibrated.suggestedRpe).toBeNull();
    expect(uncalibrated.firstRepMcvMs).toBeNull();
    expect(uncalibrated.lastRepMcvMs).toBeNull();
    expect(uncalibrated.velocityLossPct).toBe(0);

    const calibrated = applyCalibrationToReps(
      singleRep,
      calibration,
      'squat'
    );
    expect(calibrated.reps[0].meanConcentricVelocityMs).toBeCloseTo(0.7, 2);
    expect(calibrated.lastRepMcvMs).toBeCloseTo(0.7, 2);
    expect(calibrated.suggestedRpe).toBe(6.5);

    const fasterSingleRep = applyCalibrationToReps(
      [makeRep(60)],
      calibration,
      'squat'
    );
    expect(fasterSingleRep.lastRepMcvMs).toBeCloseTo(0.42, 2);
    expect(fasterSingleRep.suggestedRpe).toBe(9.0);
  });
});
