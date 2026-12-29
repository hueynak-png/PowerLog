import { describe, expect, it } from '@jest/globals';

import {
  analyzePoseFrames,
  buildSetFormNoteSummary,
  recalculateReportWithCalibration,
} from './analyzers';
import { LiveLiftTracker } from './liveTracker';
import {
  MEDIAPIPE_LANDMARK,
  type NormalizedLandmark,
  type PoseFrame,
} from './types';
import { createPlateCalibration } from './vbt';

const VIDEO_W = 540;
const VIDEO_H = 960;
const FPS = 30;

function makeBlankLandmarks(): NormalizedLandmark[] {
  return Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.1 }));
}

function setPt(
  lms: NormalizedLandmark[],
  idx: number,
  pxX: number,
  pxY: number,
  visibility = 0.95,
): void {
  lms[idx] = { x: pxX / VIDEO_W, y: pxY / VIDEO_H, visibility };
}

function makeSquatFrames(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  // 5 reps: reps 1-3 deep & fast, rep 4 shallow, rep 5 slower concentric + good-morning lean
  const reps = [
    { start: 0.4, bottom: 1.6, end: 2.5, shallow: false, goodMorning: false },
    { start: 2.8, bottom: 4.0, end: 5.0, shallow: false, goodMorning: false },
    { start: 5.3, bottom: 6.5, end: 7.6, shallow: false, goodMorning: false },
    { start: 7.9, bottom: 8.9, end: 10.1, shallow: true, goodMorning: false },
    { start: 10.4, bottom: 11.7, end: 13.4, shallow: false, goodMorning: true },
  ];

  const totalFrames = Math.round(14.0 * FPS);
  for (let i = 0; i <= totalFrames; i += 1) {
    const t = i / FPS;
    let d = 0;
    let shallow = false;
    let extraLeanPx = 0;

    for (const r of reps) {
      if (t >= r.start && t <= r.end) {
        shallow = r.shallow;
        if (t <= r.bottom) {
          const u = (t - r.start) / (r.bottom - r.start);
          d = 0.5 - 0.5 * Math.cos(Math.PI * u);
        } else {
          const u = (t - r.bottom) / (r.end - r.bottom);
          d = 0.5 + 0.5 * Math.cos(Math.PI * u);
          if (r.goodMorning && u < 0.6) {
            extraLeanPx = Math.sin((u / 0.6) * Math.PI) * 58;
          }
        }
        break;
      }
    }

    const effD = shallow ? d * 0.62 : d;
    const ankleX = 270;
    const ankleY = 820;
    const kneeX = ankleX + 6 + 64 * effD;
    const kneeY = ankleY - 150 + 20 * effD;
    // Femur ~150 px; at effD=1 hip drops below knee (+18px), at shallow hip stays ~50px above knee
    const hipX = ankleX - 10 - 80 * effD;
    const hipY = kneeY - 150 + 168 * effD;
    const shoulderX = hipX + 12 + 52 * effD + extraLeanPx;
    const shoulderY = hipY - 170 + 30 * effD + extraLeanPx * 0.4;
    const wristX = shoulderX - 4;
    const wristY = shoulderY + 6;
    const elbowX = shoulderX - 24;
    const elbowY = shoulderY + 54;

    const lms = makeBlankLandmarks();
    setPt(lms, MEDIAPIPE_LANDMARK.NOSE, shoulderX + 10, shoulderY - 35);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_SHOULDER, shoulderX, shoulderY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ELBOW, elbowX, elbowY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_WRIST, wristX, wristY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_HIP, hipX, hipY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_KNEE, kneeX, kneeY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ANKLE, ankleX, ankleY);

    frames.push({
      timestampMs: Math.round(t * 1000),
      videoWidth: VIDEO_W,
      videoHeight: VIDEO_H,
      landmarks: lms,
    });
  }
  return frames;
}

function makeBenchFrames(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  const reps = [
    { start: 0.4, bottom: 1.5, pauseEnd: 1.85, end: 2.7 },
    { start: 3.0, bottom: 4.1, pauseEnd: 4.4, end: 5.4 },
    { start: 5.7, bottom: 6.7, pauseEnd: 6.95, end: 8.2 },
  ];
  const totalFrames = Math.round(8.8 * FPS);
  for (let i = 0; i <= totalFrames; i += 1) {
    const t = i / FPS;
    let d = 0;
    for (const r of reps) {
      if (t >= r.start && t <= r.end) {
        if (t <= r.bottom) {
          const u = (t - r.start) / (r.bottom - r.start);
          d = 0.5 - 0.5 * Math.cos(Math.PI * u);
        } else if (t <= r.pauseEnd) {
          d = 1;
        } else {
          const u = (t - r.pauseEnd) / (r.end - r.pauseEnd);
          d = 0.5 + 0.5 * Math.cos(Math.PI * u);
        }
        break;
      }
    }
    const shoulderX = 200;
    const shoulderY = 580;
    const wristX = shoulderX + 40 * d;
    const wristY = shoulderY - 210 + 165 * d;
    const elbowX = wristX + 6;
    const elbowY = shoulderY - 95 + 115 * d;

    const lms = makeBlankLandmarks();
    setPt(lms, MEDIAPIPE_LANDMARK.NOSE, 130, 575);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_SHOULDER, shoulderX, shoulderY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ELBOW, elbowX, elbowY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_WRIST, wristX, wristY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_HIP, 340, 585);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_KNEE, 410, 620);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ANKLE, 405, 810);

    frames.push({
      timestampMs: Math.round(t * 1000),
      videoWidth: VIDEO_W,
      videoHeight: VIDEO_H,
      landmarks: lms,
    });
  }
  return frames;
}

function makeDeadliftFrames(): PoseFrame[] {
  const frames: PoseFrame[] = [];
  const reps = [
    { start: 0.5, top: 1.7, end: 2.8, earlyHip: false },
    { start: 3.3, top: 4.6, end: 5.7, earlyHip: false },
    { start: 6.2, top: 7.9, end: 9.1, earlyHip: true },
  ];
  const totalFrames = Math.round(9.6 * FPS);
  for (let i = 0; i <= totalFrames; i += 1) {
    const t = i / FPS;
    let lift = 0; // 0 = floor, 1 = standing lockout
    let earlyHipPx = 0;
    for (const r of reps) {
      if (t >= r.start && t <= r.end) {
        if (t <= r.top) {
          const u = (t - r.start) / (r.top - r.start);
          lift = 0.5 - 0.5 * Math.cos(Math.PI * u);
          if (r.earlyHip && u < 0.55) {
            earlyHipPx = Math.sin((u / 0.55) * Math.PI) * 58;
          }
        } else {
          const u = (t - r.top) / (r.end - r.top);
          lift = 0.5 + 0.5 * Math.cos(Math.PI * u);
        }
        break;
      }
    }

    const ankleX = 275;
    const ankleY = 820;
    const kneeX = ankleX + 40 * (1 - lift);
    const kneeY = ankleY - 145 + 15 * (1 - lift);
    const hipX = ankleX - 10 - 95 * (1 - lift);
    const hipY = kneeY - 145 + 95 * (1 - lift) - earlyHipPx;
    const shoulderX = hipX + 10 + 105 * (1 - lift);
    const shoulderY = (kneeY - 145 + 95 * (1 - lift)) - 170 + 80 * (1 - lift) + earlyHipPx * 0.25;
    const wristX = ankleX + 14;
    const wristY = 760 - 220 * lift;
    const elbowX = (shoulderX + wristX) / 2;
    const elbowY = (shoulderY + wristY) / 2;

    const lms = makeBlankLandmarks();
    setPt(lms, MEDIAPIPE_LANDMARK.NOSE, shoulderX + 18, shoulderY - 30);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_SHOULDER, shoulderX, shoulderY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ELBOW, elbowX, elbowY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_WRIST, wristX, wristY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_HIP, hipX, hipY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_KNEE, kneeX, kneeY);
    setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ANKLE, ankleX, ankleY);

    frames.push({
      timestampMs: Math.round(t * 1000),
      videoWidth: VIDEO_W,
      videoHeight: VIDEO_H,
      landmarks: lms,
    });
  }
  return frames;
}

describe('SBD form analyzers and LiveLiftTracker', () => {
  it('analyzes 5-rep squat with depth, good-morning, VBT, calibration, and summary note', () => {
    const frames = makeSquatFrames();
    const report = analyzePoseFrames(frames, {
      liftFamily: 'squat',
      source: 'video',
    });

    expect(report.repCount).toBe(5);
    expect(report.activeSide).toBe('right');
    expect(report.velocityLossPct).not.toBeNull();
    expect(report.velocityLossPct!).toBeGreaterThan(10);
    expect(report.suggestedRpe).not.toBeNull();
    for (const r of report.reps) {
      expect(r.startTimeMs).toBeGreaterThanOrEqual(0);
      expect(r.bottomTimeMs).toBeGreaterThan(r.startTimeMs);
      expect(r.endTimeMs).toBeGreaterThan(r.bottomTimeMs);
    }
    expect(report.reps[3].flags).toContain('shallow_depth');
    expect(report.reps[4].flags).toContain('good_morning');
    expect(report.depthPassRate).toBeCloseTo(0.8, 2);

    const cal = createPlateCalibration(64, 450);
    const calibrated = recalculateReportWithCalibration(report, cal);
    expect(calibrated.calibrated).toBe(true);
    expect(calibrated.firstRepMcvMs).toBeGreaterThan(0);
    expect(calibrated.lastRepMcvMs).toBeGreaterThan(0);
    expect(calibrated.velocityLossPct).toBe(report.velocityLossPct);

    const note = buildSetFormNoteSummary(calibrated, 5, 'zh');
    expect(note.startsWith('[Form]')).toBe(true);
    expect(note).toContain('5');
  });

  it('analyzes 3-rep bench press with pause and forearm metrics', () => {
    const report = analyzePoseFrames(makeBenchFrames(), {
      liftFamily: 'bench',
      source: 'video',
    });

    expect(report.repCount).toBe(3);
    expect(report.reps[0].forearmVerticalDeviationDeg).toBeDefined();
    expect(report.reps[0].benchPauseMs).toBeGreaterThanOrEqual(80);
  });

  it('analyzes 3-rep bottom-up deadlift and flags early hip rise on rep 3', () => {
    const report = analyzePoseFrames(makeDeadliftFrames(), {
      liftFamily: 'deadlift',
      source: 'video',
    });

    expect(report.repCount).toBe(3);
    expect(report.reps[2].flags).toContain('early_hip_rise');
    expect((report.reps[2].deadliftHipRiseRatio ?? 0)).toBeGreaterThan(1.3);
  });

  it('tracks squat live via LiveLiftTracker and finalizes full 5-rep report', () => {
    const frames = makeSquatFrames();
    const tracker = new LiveLiftTracker('squat');
    let lastTelemetry = null;
    for (const frame of frames) {
      lastTelemetry = tracker.processFrame(frame);
    }

    expect(lastTelemetry).not.toBeNull();
    expect(lastTelemetry!.repCount).toBeGreaterThanOrEqual(3);
    const finalReport = tracker.finalizeReport();
    expect(finalReport.source).toBe('camera');
    expect(finalReport.repCount).toBe(5);
  });

  it('returns safe empty report when given fewer than 5 frames', () => {
    const report = analyzePoseFrames([], { liftFamily: 'squat', source: 'video' });
    expect(report.repCount).toBe(0);
    expect(report.warnings).toContain('insufficient_frames');
  });
});

describe('real-video regression guards', () => {
  it('excludes long standing rest before a squat rep from eccentricMs and ignores wrist occlusion jitter', () => {
    const frames: PoseFrame[] = [];
    // 0.0-1.5s rep 1, 1.5-6.5s standing rest with slight knee bend (5s rest), 6.5-8.9s rep 2
    const totalFrames = Math.round(9.5 * FPS);
    for (let i = 0; i <= totalFrames; i += 1) {
      const t = i / FPS;
      let d = 0;
      if (t >= 0.3 && t <= 2.3) {
        const u = t <= 1.3 ? (t - 0.3) / 1.0 : (t - 1.3) / 1.0;
        d = t <= 1.3 ? 0.5 - 0.5 * Math.cos(Math.PI * u) : 0.5 + 0.5 * Math.cos(Math.PI * u);
      } else if (t > 2.3 && t < 6.5) {
        // Slight standing dip (18% depth) while catching breath for 4.2s
        d = 0.16;
      } else if (t >= 6.5 && t <= 8.9) {
        const u = t <= 7.8 ? (t - 6.5) / 1.3 : (t - 7.8) / 1.1;
        d = t <= 7.8 ? 0.5 - 0.5 * Math.cos(Math.PI * u) : 0.5 + 0.5 * Math.cos(Math.PI * u);
      }

      const ankleX = 270;
      const ankleY = 820;
      const kneeX = ankleX + 6 + 60 * d;
      const kneeY = ankleY - 150 + 18 * d;
      const hipX = ankleX - 10 - 75 * d;
      const hipY = kneeY - 150 + 165 * d;
      const shoulderX = hipX + 12 + 48 * d;
      const shoulderY = hipY - 170 + 28 * d;
      // Inject extreme plate-occlusion jitter on wrist that should NOT affect squat velocity or bar drift
      const noisyWristX = shoulderX + (i % 2 === 0 ? 110 : -110);
      const noisyWristY = shoulderY + (i % 3 === 0 ? 90 : -90);

      const lms = makeBlankLandmarks();
      setPt(lms, MEDIAPIPE_LANDMARK.NOSE, shoulderX + 10, shoulderY - 35);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_SHOULDER, shoulderX, shoulderY);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ELBOW, shoulderX - 24, shoulderY + 54);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_WRIST, noisyWristX, noisyWristY, 0.9);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_HIP, hipX, hipY);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_KNEE, kneeX, kneeY);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ANKLE, ankleX, ankleY);

      frames.push({
        timestampMs: Math.round(t * 1000),
        videoWidth: VIDEO_W,
        videoHeight: VIDEO_H,
        landmarks: lms,
      });
    }

    const report = analyzePoseFrames(frames, { liftFamily: 'squat', source: 'video' });
    expect(report.repCount).toBe(2);
    // Standing rest must NOT be absorbed into Rep 2 eccentric duration!
    expect(report.reps[1].eccentricMs).toBeLessThan(2200);
    // Noisy occluded wrist must NOT trigger false bar_drift
    expect(report.reps[0].flags).not.toContain('bar_drift');
    expect(report.reps[1].flags).not.toContain('bar_drift');
  });
});

describe('bench press regression guards', () => {
  it('rejects brief 200ms tracking glitches so they cannot poison set VL% and measures resolution-independent pause', () => {
    const frames: PoseFrame[] = [];
    // 3 real bench reps (~1.0s down, 0.3s pause, 0.9-1.2s up) + 1 brief 220ms glitch spike at t=9.0s
    const reps = [
      { start: 0.4, bottom: 1.4, pauseEnd: 1.75, end: 2.65 },
      { start: 3.1, bottom: 4.1, pauseEnd: 4.45, end: 5.5 },
      { start: 6.0, bottom: 7.0, pauseEnd: 7.35, end: 8.6 },
    ];
    const totalFrames = Math.round(10.0 * FPS);
    for (let i = 0; i <= totalFrames; i += 1) {
      const t = i / FPS;
      let d = 0;
      for (const r of reps) {
        if (t >= r.start && t <= r.end) {
          if (t <= r.bottom) {
            d = 0.5 - 0.5 * Math.cos(Math.PI * ((t - r.start) / (r.bottom - r.start)));
          } else if (t <= r.pauseEnd) {
            d = 1;
          } else {
            d = 0.5 + 0.5 * Math.cos(Math.PI * ((t - r.pauseEnd) / (r.end - r.pauseEnd)));
          }
          break;
        }
      }
      // Inject brief 220ms downward/upward glitch spike between 9.0s and 9.22s
      if (t >= 9.0 && t <= 9.22) {
        d = Math.sin(((t - 9.0) / 0.22) * Math.PI);
      }

      const shoulderX = 200;
      const shoulderY = 580;
      const wristX = shoulderX + 36 * d;
      const wristY = shoulderY - 210 + 165 * d;
      const elbowX = wristX + 4;
      const elbowY = shoulderY - 95 + 115 * d;

      const lms = makeBlankLandmarks();
      setPt(lms, MEDIAPIPE_LANDMARK.NOSE, 130, 575);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_SHOULDER, shoulderX, shoulderY, 0.95);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ELBOW, elbowX, elbowY, 0.95);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_WRIST, wristX, wristY, 0.95);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_HIP, 340, 585, 0.7);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_KNEE, 410, 620, 0.7);
      setPt(lms, MEDIAPIPE_LANDMARK.RIGHT_ANKLE, 405, 810, 0.7);

      frames.push({
        timestampMs: Math.round(t * 1000),
        videoWidth: VIDEO_W,
        videoHeight: VIDEO_H,
        landmarks: lms,
      });
    }

    const report = analyzePoseFrames(frames, { liftFamily: 'bench', source: 'video' });
    expect(report.repCount).toBe(3);
    expect(report.velocityLossPct).not.toBeNull();
    expect(report.velocityLossPct!).toBeLessThan(50);
    expect(report.reps[0].benchPauseMs).toBeGreaterThanOrEqual(250);
    expect(report.reps[0].flags).not.toContain('no_pause');
  });
});
