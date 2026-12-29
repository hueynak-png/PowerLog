import {
  LOCK_WARMUP_FRAMES,
  OnlineSubjectLock,
  selectPrimarySubjectFrames,
  type RawMultiPoseFrame,
} from './subjectTracker';
import type { NormalizedLandmark } from './types';

const FRAME_MS = 33;
const LIFTER_X = 0.5;
const LIFTER_TORSO = 0.18;
const LIFTER_ANKLE_Y = 0.84;
const PASSERBY_X = 0.76;
const PASSERBY_TORSO = 0.34;
const PASSERBY_ANKLE_Y = 0.94;

function makePose(
  hipX: number,
  torsoHeight: number,
  ankleY: number,
): NormalizedLandmark[] {
  const hipY = 0.55;
  const shoulderY = hipY - torsoHeight;
  const kneeY = (hipY + ankleY) / 2;

  const landmarks: NormalizedLandmark[] = Array.from({ length: 29 }, () => ({
    x: 0.5,
    y: 0.5,
    visibility: 1,
  }));

  const setLandmark = (index: number, x: number, y: number) => {
    landmarks[index] = { x, y, visibility: 1 };
  };

  const sides = [
    { shoulder: 11, hip: 23, knee: 25, ankle: 27 },
    { shoulder: 12, hip: 24, knee: 26, ankle: 28 },
  ];

  for (const side of sides) {
    setLandmark(side.shoulder, hipX, shoulderY);
    setLandmark(side.hip, hipX, hipY);
    setLandmark(side.knee, hipX, kneeY);
    setLandmark(side.ankle, hipX, ankleY);
  }

  return landmarks;
}

function makeFrame(
  index: number,
  candidates: NormalizedLandmark[][],
): RawMultiPoseFrame {
  return {
    timestampMs: index * FRAME_MS,
    videoWidth: 1280,
    videoHeight: 720,
    candidates,
  };
}

function hipXOf(landmarks: NormalizedLandmark[]): number {
  return (landmarks[23].x + landmarks[24].x) / 2;
}

describe('selectPrimarySubjectFrames', () => {
  it('locks onto the lifter for all 40 frames and ignores a foreground passerby', () => {
    const lifter = makePose(LIFTER_X, LIFTER_TORSO, LIFTER_ANKLE_Y);
    const passerby = makePose(
      PASSERBY_X,
      PASSERBY_TORSO,
      PASSERBY_ANKLE_Y,
    );

    const frames: RawMultiPoseFrame[] = [];
    for (let i = 0; i < 40; i += 1) {
      // The passerby is deliberately listed first during the first 10 frames.
      frames.push(
        makeFrame(
          i,
          i < 10 ? [passerby, lifter] : [lifter],
        ),
      );
    }

    const result = selectPrimarySubjectFrames(frames);

    expect(result.frames).toHaveLength(40);
    expect(result.occludedFrameCount).toBe(0);

    const hipXs = result.frames.map((frame) => hipXOf(frame.landmarks));
    expect(hipXs.every((x) => Math.abs(x - LIFTER_X) < 0.01)).toBe(true);
    expect(hipXs.some((x) => Math.abs(x - PASSERBY_X) < 0.05)).toBe(false);
  });

  it('rejects 8 passerby-only occlusion frames and resumes on the lifter', () => {
    const lifter = makePose(LIFTER_X, LIFTER_TORSO, LIFTER_ANKLE_Y);
    const passerby = makePose(
      PASSERBY_X,
      PASSERBY_TORSO,
      PASSERBY_ANKLE_Y,
    );

    const frames: RawMultiPoseFrame[] = [];
    for (let i = 0; i < 40; i += 1) {
      if (i >= 16 && i < 24) {
        frames.push(makeFrame(i, [passerby]));
      } else {
        frames.push(makeFrame(i, [lifter]));
      }
    }

    const result = selectPrimarySubjectFrames(frames);

    expect(result.frames).toHaveLength(32);
    expect(result.occludedFrameCount).toBe(8);
    expect(
      result.frames.every(
        (frame) => Math.abs(hipXOf(frame.landmarks) - LIFTER_X) < 0.01,
      ),
    ).toBe(true);

    // The first frame after occlusion resumes immediately on the lifter.
    const firstAfterOcclusion = result.frames[16];
    expect(firstAfterOcclusion.timestampMs).toBe(24 * FRAME_MS);
    expect(hipXOf(firstAfterOcclusion.landmarks)).toBeCloseTo(LIFTER_X, 2);
  });
});

describe('OnlineSubjectLock', () => {
  it('warms up on the center lifter and does not snap to a foreground passerby', () => {
    const lock = new OnlineSubjectLock();
    const lifter = makePose(LIFTER_X, LIFTER_TORSO, LIFTER_ANKLE_Y);
    const passerby = makePose(
      PASSERBY_X,
      PASSERBY_TORSO,
      PASSERBY_ANKLE_Y,
    );

    for (let i = 0; i < LOCK_WARMUP_FRAMES; i += 1) {
      const selected = lock.select(
        i % 2 === 0 ? [passerby, lifter] : [lifter],
        i * FRAME_MS,
      );
      expect(selected).toBe(lifter);
    }

    expect(lock.isLocked).toBe(true);

    // Passerby alongside the lifter: keep tracking the lifter.
    const alongside = lock.select(
      [passerby, lifter],
      LOCK_WARMUP_FRAMES * FRAME_MS,
    );
    expect(alongside).toBe(lifter);

    // Passerby briefly replaces the lifter: return null instead of snapping.
    const replacement = lock.select(
      [passerby],
      (LOCK_WARMUP_FRAMES + 1) * FRAME_MS,
    );
    expect(replacement).toBeNull();

    // Lifter becomes visible again: tracking recovers cleanly.
    const recovered = lock.select(
      [passerby, lifter],
      (LOCK_WARMUP_FRAMES + 2) * FRAME_MS,
    );
    expect(recovered).toBe(lifter);
  });
});
