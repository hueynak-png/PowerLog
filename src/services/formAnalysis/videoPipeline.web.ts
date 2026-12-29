import { analyzePoseFrames } from './analyzers';
import { analyzeBarbellTrack } from './analyzers/barbellTrack';
import type { RgbaFrame } from './barbellTracker';
import { createAsyncBarbellTracker } from './barbellWorker.web';
import {
  captureDiagnosticKeyframes,
  seekVideoToTime,
} from './keyframeCapture.web';
import { createWebPoseLandmarker } from './mediapipeRuntime.web';
import type { WebPoseLandmarkerHandle } from './mediapipeRuntime.web';
import {
  selectPrimarySubjectFrames,
  type RawMultiPoseFrame,
} from './subjectTracker';
import type {
  BarbellSeedPoint,
  BarbellTrackSample,
  CapturedKeyframe,
  FormAnalysisReport,
  FormLiftFamily,
  NormalizedLandmark,
  PlateCalibration,
} from './types';

const DEFAULT_TARGET_FPS = 24;
const DEFAULT_MAX_FRAMES = 720;
const METADATA_TIMEOUT_MS = 8000;
const SEEK_TIMEOUT_MS = 4000;
const FRAME_DATA_TIMEOUT_MS = 2000;
const VIDEO_HAVE_CURRENT_DATA = 2;
const SPEECH_CUE_RATE = 1.05;
const MAX_TRACK_EDGE = 320;

type AnalyzeVideoStage = 'loading_model' | 'analyzing' | 'capturing_keyframes';

export interface AnalyzeVideoOptions {
  liftFamily: FormLiftFamily;
  targetFps?: number;
  maxFrames?: number;
  calibration?: PlateCalibration | null;
  locale?: 'zh' | 'en';
  signal?: AbortSignal;
  onProgress?: (progress: {
    percent: number;
    processedFrames: number;
    totalFrames: number;
    stage: 'loading_model' | 'analyzing' | 'capturing_keyframes';
  }) => void;
}

export interface AnalyzeVideoResult {
  report: FormAnalysisReport;
  keyframes: CapturedKeyframe[];
  videoWidth: number;
  videoHeight: number;
  delegate: 'GPU' | 'CPU';
}

export interface SpeechCueSpeaker {
  speak(text: string, locale: 'zh' | 'en'): void;
  cancel(): void;
}

interface SamplingSchedule {
  fps: number;
  totalFrames: number;
  durationSec: number;
  timeAt(index: number): number;
}

function createAbortError(): Error {
  const error = new Error('Video analysis aborted');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal && signal.aborted) {
    throw createAbortError();
  }
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}

function emitProgress(
  options: AnalyzeVideoOptions,
  percent: number,
  processedFrames: number,
  totalFrames: number,
  stage: AnalyzeVideoStage,
): void {
  const callback = options.onProgress;
  if (!callback) {
    return;
  }
  try {
    callback({
      percent: clampPercent(percent),
      processedFrames,
      totalFrames,
      stage,
    });
  } catch {
    // A faulty progress listener must never break the analysis pipeline.
  }
}

function isMetadataReady(video: HTMLVideoElement): boolean {
  if (!video || video.readyState < 1) {
    return false;
  }
  const duration = video.duration;
  return (
    Number.isFinite(duration) &&
    duration > 0 &&
    video.videoWidth > 0 &&
    video.videoHeight > 0
  );
}

function waitForVideoMetadata(
  video: HTMLVideoElement,
  signal?: AbortSignal,
): Promise<void> {
  if (isMetadataReady(video)) {
    return Promise.resolve();
  }

  if (video.error) {
    return Promise.reject(
      new Error(`Video failed to load (code ${video.error.code})`),
    );
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const events = [
      'loadedmetadata',
      'loadeddata',
      'canplay',
      'durationchange',
    ];

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      for (const event of events) {
        video.removeEventListener(event, handleEvent);
      }
      video.removeEventListener('error', handleError);
      signal?.removeEventListener('abort', handleAbort);
    };

    const finish = (action: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      action();
    };

    const handleEvent = (): void => {
      if (isMetadataReady(video)) {
        finish(resolve);
      }
    };

    const handleError = (): void => {
      finish(() => reject(new Error('Video failed to load metadata')));
    };

    const handleAbort = (): void => {
      finish(() => reject(createAbortError()));
    };

    if (signal?.aborted) {
      finish(() => reject(createAbortError()));
      return;
    }

    for (const event of events) {
      video.addEventListener(event, handleEvent);
    }
    video.addEventListener('error', handleError);
    signal?.addEventListener('abort', handleAbort, { once: true });

    timer = setTimeout(() => {
      finish(() => reject(new Error('Timed out waiting for video metadata')));
    }, METADATA_TIMEOUT_MS);
  });
}

function waitForFrameData(
  video: HTMLVideoElement,
  timeoutMs: number,
): Promise<void> {
  if (video.readyState >= VIDEO_HAVE_CURRENT_DATA) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const events = ['loadeddata', 'canplay', 'seeked', 'progress'];

    const done = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      for (const event of events) {
        video.removeEventListener(event, done);
      }
      resolve();
    };

    for (const event of events) {
      video.addEventListener(event, done);
    }
    timer = setTimeout(done, Math.max(0, timeoutMs));
  });
}

function buildSamplingSchedule(
  durationSec: number,
  targetFpsOption?: number,
  maxFramesOption?: number,
): SamplingSchedule {
  const safeDuration =
    Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;

  const requestedFps =
    typeof targetFpsOption === 'number' &&
    Number.isFinite(targetFpsOption) &&
    targetFpsOption > 0
      ? targetFpsOption
      : DEFAULT_TARGET_FPS;

  const maxFrames =
    typeof maxFramesOption === 'number' &&
    Number.isFinite(maxFramesOption) &&
    maxFramesOption >= 1
      ? Math.floor(maxFramesOption)
      : DEFAULT_MAX_FRAMES;

  let effectiveFps = requestedFps;

  // Long clips (e.g. 60s at 24fps = 1440 frames) would choke mobile Safari.
  // Shrink the sampling rate so the total frame budget is always honoured.
  if (safeDuration > 0 && safeDuration * effectiveFps > maxFrames) {
    effectiveFps = maxFrames / safeDuration;
  }
  effectiveFps = Math.max(effectiveFps, 0.01);

  const rawTotal = Math.round(safeDuration * effectiveFps);
  const totalFrames = Math.max(1, Math.min(maxFrames, rawTotal));
  const stepSec = totalFrames > 1 ? safeDuration / (totalFrames - 1) : 0;

  return {
    fps: effectiveFps,
    totalFrames,
    durationSec: safeDuration,
    timeAt(index: number): number {
      if (totalFrames <= 1) {
        return 0;
      }
      const clamped = Math.min(Math.max(index, 0), totalFrames - 1);
      return clamped * stepSec;
    },
  };
}

function isUsableLandmarks(
  landmarks: NormalizedLandmark[] | null | undefined,
): landmarks is NormalizedLandmark[] {
  if (!Array.isArray(landmarks) || landmarks.length === 0) {
    return false;
  }

  let validCount = 0;
  for (const landmark of landmarks) {
    if (!landmark) {
      continue;
    }
    if (Number.isFinite(landmark.x) && Number.isFinite(landmark.y)) {
      validCount += 1;
      if (validCount >= 4) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Runs the full browser-side video analysis pipeline:
 * metadata -> model load -> throttled frame sampling -> pose analysis -> keyframes.
 */
export async function analyzeVideoElement(
  video: HTMLVideoElement,
  options: AnalyzeVideoOptions,
): Promise<AnalyzeVideoResult> {
  if (!video) {
    throw new Error('A <video> element is required for video analysis');
  }

  const signal = options.signal;
  throwIfAborted(signal);

  await waitForVideoMetadata(video, signal);
  throwIfAborted(signal);

  const durationSec = Number.isFinite(video.duration) ? video.duration : 0;
  if (!(durationSec > 0)) {
    throw new Error('Video duration is not available');
  }

  const schedule = buildSamplingSchedule(
    durationSec,
    options.targetFps,
    options.maxFrames,
  );
  const totalFrames = schedule.totalFrames;

  emitProgress(options, 5, 0, totalFrames, 'loading_model');

  const wasPaused = video.paused;
  if (!wasPaused) {
    try {
      video.pause();
    } catch {
      // Pausing is best-effort.
    }
  }

  let landmarker: WebPoseLandmarkerHandle | null = null;

  try {
    // Use the higher-accuracy Full model for offline video analysis (essential
    // for supine bench press and oblique gym camera angles).
    landmarker = await createWebPoseLandmarker({ variant: 'full' });
    const activeLandmarker = landmarker;
    throwIfAborted(signal);

    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    const rawMultiFrames: RawMultiPoseFrame[] = [];

    emitProgress(options, 10, 0, totalFrames, 'analyzing');

    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal);

      const timeSec = schedule.timeAt(i);

      await seekVideoToTime(video, timeSec, SEEK_TIMEOUT_MS);
      throwIfAborted(signal);

      if (video.readyState < VIDEO_HAVE_CURRENT_DATA) {
        await waitForFrameData(video, FRAME_DATA_TIMEOUT_MS);
        throwIfAborted(signal);
      }

      const frameTimeMs = Math.round(timeSec * 1000);
      const detectTimestampMs = frameTimeMs + 1;

      const candidates = activeLandmarker
        .detectAllForVideo(video, detectTimestampMs)
        .filter((pose) => isUsableLandmarks(pose));

      if (candidates.length > 0) {
        rawMultiFrames.push({
          timestampMs: frameTimeMs,
          videoWidth,
          videoHeight,
          candidates,
        });
      }

      const ratio = (i + 1) / totalFrames;
      emitProgress(
        options,
        10 + ratio * 80,
        i + 1,
        totalFrames,
        'analyzing',
      );
    }

    const { frames } = selectPrimarySubjectFrames(rawMultiFrames);

    if (frames.length < 5) {
      throw new Error(
        options.locale === 'en'
          ? 'No full-body pose detected in this video. Please record a clear side view with good lighting.'
          : '未在视频中检测到清晰的人体姿态，请确认人物完整入镜且光线充足后重试。',
      );
    }

    throwIfAborted(signal);

    const report = analyzePoseFrames(frames, {
      liftFamily: options.liftFamily,
      source: 'video',
      calibration: options.calibration ?? null,
    });

    throwIfAborted(signal);

    emitProgress(options, 92, totalFrames, totalFrames, 'capturing_keyframes');

    const keyframes = await captureDiagnosticKeyframes(
      video,
      report,
      options.locale ?? 'zh',
    );

    emitProgress(options, 100, totalFrames, totalFrames, 'capturing_keyframes');

    return {
      report,
      keyframes,
      videoWidth,
      videoHeight,
      delegate: activeLandmarker.delegate,
    };
  } finally {
    if (landmarker) {
      try {
        landmarker.close();
      } catch {
        // Closing an already-disposed landmarker must never break teardown.
      }
    }

    if (!wasPaused) {
      try {
        const playResult = video.play();
        if (playResult && typeof playResult.catch === 'function') {
          playResult.catch(() => {
            // Autoplay may be blocked by the browser; ignore.
          });
        }
      } catch {
        // Ignore resume failures.
      }
    }
  }
}

/**
 * Tracks a user-selected barbell plate across the video using a downscaled
 * patch tracker. Pose estimation (MediaPipe) is only loaded when it is actually
 * needed for fusion (squat / deadlift); bench and generic lifts run barbell-only
 * so the pipeline stays fast and resilient.
 */
export async function analyzeVideoWithBarbellTracker(
  video: HTMLVideoElement,
  seed: BarbellSeedPoint,
  options: AnalyzeVideoOptions,
): Promise<AnalyzeVideoResult> {
  if (!video) {
    throw new Error('A <video> element is required for video analysis');
  }
  if (
    !seed ||
    !Number.isFinite(seed.x) ||
    !Number.isFinite(seed.y) ||
    !Number.isFinite(seed.timestampMs)
  ) {
    throw new Error('A valid barbell seed point is required');
  }

  const signal = options.signal;
  throwIfAborted(signal);

  await waitForVideoMetadata(video, signal);
  throwIfAborted(signal);

  const durationSec = Number.isFinite(video.duration) ? video.duration : 0;
  if (!(durationSec > 0)) {
    throw new Error('Video duration is not available');
  }

  const schedule = buildSamplingSchedule(
    durationSec,
    options.targetFps,
    options.maxFrames,
  );
  const totalFrames = schedule.totalFrames;
  const locale: 'zh' | 'en' = options.locale ?? 'zh';

  const wasPaused = video.paused;
  if (!wasPaused) {
    try {
      video.pause();
    } catch {
      // Pausing is best-effort.
    }
  }

  let landmarker: WebPoseLandmarkerHandle | null = null;
  let canvas: HTMLCanvasElement | null = null;

  try {
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;

    // Reusable offscreen canvas downscaled to MAX_TRACK_EDGE for fast tracking.
    const scale = Math.min(1, MAX_TRACK_EDGE / Math.max(videoWidth, videoHeight));
    const trackW = Math.max(32, Math.round(videoWidth * scale));
    const trackH = Math.max(32, Math.round(videoHeight * scale));
    const scaleX = trackW / videoWidth;
    const scaleY = trackH / videoHeight;

    canvas = document.createElement('canvas');
    canvas.width = trackW;
    canvas.height = trackH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Unable to acquire a 2D canvas context for barbell tracking');
    }

    const captureDownscaledFrame = (): RgbaFrame => {
      ctx.drawImage(video, 0, 0, trackW, trackH);
      const imageData = ctx.getImageData(0, 0, trackW, trackH);
      return { width: trackW, height: trackH, data: imageData.data };
    };

    // Scale-aware tracker tuning derived from the selected plate (or defaults).
    const plateRadiusPx =
      seed.plateRadiusPx ??
      (options.calibration
        ? options.calibration.plateDiameterPx * 0.5
        : undefined);

    let patchRadius: number;
    if (
      typeof plateRadiusPx === 'number' &&
      Number.isFinite(plateRadiusPx) &&
      plateRadiusPx > 0
    ) {
      patchRadius = Math.max(
        8,
        Math.min(18, Math.round(plateRadiusPx * scale * 0.65)),
      );
    } else {
      patchRadius = Math.max(
        9,
        Math.min(15, Math.round(Math.min(trackW, trackH) * 0.065)),
      );
    }

    const searchRadius = Math.max(
      20,
      Math.min(34, Math.round(Math.max(trackW, trackH) * 0.095)),
    );

    const tracker = createAsyncBarbellTracker({
      patchRadius,
      searchRadius,
      stride: 2,
      minScore: 0.42,
    });

    try {

    const needPoseFusion =
      options.liftFamily === 'squat' || options.liftFamily === 'deadlift';

    if (needPoseFusion) {
      emitProgress(options, 5, 0, totalFrames, 'loading_model');
      try {
        landmarker = await createWebPoseLandmarker({ variant: 'full' });
      } catch {
        // If MediaPipe fails to load we still deliver barbell-only tracking.
        landmarker = null;
      }
      throwIfAborted(signal);
    } else {
      // bench / generic: skip MediaPipe entirely for a faster pipeline.
      emitProgress(options, 5, 0, totalFrames, 'analyzing');
    }

    // Locate the sampled frame closest to the user's seed timestamp.
    let seedIdx = 0;
    let seedDelta = Infinity;
    for (let i = 0; i < totalFrames; i++) {
      const delta = Math.abs(schedule.timeAt(i) * 1000 - seed.timestampMs);
      if (delta < seedDelta) {
        seedDelta = delta;
        seedIdx = i;
      }
    }

    const seedTimeSec = schedule.timeAt(seedIdx);
    await seekVideoToTime(video, seedTimeSec, SEEK_TIMEOUT_MS);
    throwIfAborted(signal);
    if (video.readyState < VIDEO_HAVE_CURRENT_DATA) {
      await waitForFrameData(video, FRAME_DATA_TIMEOUT_MS);
      throwIfAborted(signal);
    }

    const seedFrame = captureDownscaledFrame();
    const locked = await tracker.initialize(
      seedFrame,
      seed.x * scaleX,
      seed.y * scaleY,
    );
    if (!locked) {
      throw new Error(
        locale === 'en'
          ? 'Could not lock onto the selected plate. Tap the center of a clearly visible plate.'
          : '无法锁定选中的杠铃片，请点击画面内更清晰的杠铃片中心。',
      );
    }

    const samples: Array<BarbellTrackSample | null> = new Array(
      schedule.totalFrames,
    ).fill(null);
    const rawMultiFrames: RawMultiPoseFrame[] = [];
    let mpClockMs = 40;

    const seedTimeMs = Math.round(seedTimeSec * 1000);
    samples[seedIdx] = {
      timestampMs: seedTimeMs,
      x: seed.x,
      y: seed.y,
      confidence: 1,
    };

    if (landmarker) {
      const active = landmarker;
      try {
        const candidates = active
          .detectAllForVideo(video, mpClockMs)
          .filter((pose) => isUsableLandmarks(pose));
        if (candidates.length > 0) {
          rawMultiFrames.push({
            timestampMs: seedTimeMs,
            videoWidth,
            videoHeight,
            candidates,
          });
        }
      } catch {
        // A pose glitch must never abort barbell tracking.
      }
      mpClockMs += 40;
    }

    let processedCount = 1;
    let lastDecodedSec: number | null =
      Number.isFinite(video.currentTime) && video.currentTime >= 0
        ? video.currentTime
        : seedTimeSec;

    const processFrame = async (i: number): Promise<void> => {
      throwIfAborted(signal);

      const timeSec = schedule.timeAt(i);
      await seekVideoToTime(video, timeSec, SEEK_TIMEOUT_MS);
      throwIfAborted(signal);

      if (video.readyState < VIDEO_HAVE_CURRENT_DATA) {
        await waitForFrameData(video, FRAME_DATA_TIMEOUT_MS);
        throwIfAborted(signal);
      }

      const rawCurrentTime = video.currentTime;
      const hasValidActual =
        Number.isFinite(rawCurrentTime) &&
        rawCurrentTime >= 0 &&
        Math.abs(rawCurrentTime - timeSec) <= 0.25;
      const actualSec = hasValidActual ? rawCurrentTime : timeSec;

      // Guard against iOS Safari returning the exact same decoded video frame
      // across consecutive seeks (which would fabricate a fake zero-velocity stall).
      const isDuplicateDecodedFrame =
        hasValidActual &&
        lastDecodedSec !== null &&
        Math.abs(actualSec - lastDecodedSec) < 0.005;

      const frameTimeMs = Math.round(actualSec * 1000);

      if (!isDuplicateDecodedFrame) {
        lastDecodedSec = actualSec;
        const frame = captureDownscaledFrame();
        const res = await tracker.track(frame, frameTimeMs);

        samples[i] = res.occluded
          ? null
          : {
              timestampMs: frameTimeMs,
              x: res.x / scaleX,
              y: res.y / scaleY,
              confidence: res.score,
            };

        if (landmarker) {
          const active = landmarker;
          try {
            const candidates = active
              .detectAllForVideo(video, mpClockMs)
              .filter((pose) => isUsableLandmarks(pose));
            if (candidates.length > 0) {
              rawMultiFrames.push({
                timestampMs: frameTimeMs,
                videoWidth,
                videoHeight,
                candidates,
              });
            }
          } catch {
            // A pose glitch must never abort barbell tracking.
          }
          mpClockMs += 40;
        }
      }

      processedCount += 1;
      const ratio = processedCount / totalFrames;
      emitProgress(
        options,
        10 + ratio * 78,
        processedCount,
        totalFrames,
        'analyzing',
      );
    };

    // Track forward from the seed, then rewind and track backward.
    for (let i = seedIdx + 1; i < totalFrames; i++) {
      await processFrame(i);
    }

    await tracker.resetToSeed();
    lastDecodedSec = seedTimeSec;

    for (let i = seedIdx - 1; i >= 0; i--) {
      await processFrame(i);
    }

    // Collect, sort chronologically, and deduplicate near-identical timestamps
    // so Savitzky-Golay derivative never sees dt <= 0 or seek-quantization spikes.
    const rawNonNullSamples: BarbellTrackSample[] = [];
    for (let i = 0; i < totalFrames; i++) {
      const sample = samples[i];
      if (sample) {
        rawNonNullSamples.push(sample);
      }
    }
    rawNonNullSamples.sort((a, b) => a.timestampMs - b.timestampMs);

    const chronologicalSamples: BarbellTrackSample[] = [];
    for (const sample of rawNonNullSamples) {
      const prev = chronologicalSamples[chronologicalSamples.length - 1];
      if (prev && sample.timestampMs - prev.timestampMs < 12) {
        if (sample.confidence > prev.confidence) {
          chronologicalSamples[chronologicalSamples.length - 1] = sample;
        }
        continue;
      }
      chronologicalSamples.push(sample);
    }

    let confidentCount = 0;
    for (const sample of chronologicalSamples) {
      if (sample.confidence >= 0.35) {
        confidentCount += 1;
      }
    }
    if (confidentCount < 8) {
      throw new Error(
        locale === 'en'
          ? 'Too few tracked plate frames. Try tapping the plate on a clearer frame.'
          : '杠铃片追踪有效帧不足，请换一帧清晰画面重新点击杠铃片。',
      );
    }

    throwIfAborted(signal);

    let poseReport: FormAnalysisReport | null = null;
    if (needPoseFusion && rawMultiFrames.length >= 5) {
      rawMultiFrames.sort((a, b) => a.timestampMs - b.timestampMs);
      const { frames: poseFrames } = selectPrimarySubjectFrames(rawMultiFrames);
      if (poseFrames.length >= 5) {
        poseReport = analyzePoseFrames(poseFrames, {
          liftFamily: options.liftFamily,
          source: 'video',
          calibration: options.calibration ?? null,
        });
      }
    }

    throwIfAborted(signal);

    const report = analyzeBarbellTrack(chronologicalSamples, {
      liftFamily: options.liftFamily,
      source: 'video',
      calibration: options.calibration ?? null,
      poseReport,
    });

    throwIfAborted(signal);

    emitProgress(options, 92, totalFrames, totalFrames, 'capturing_keyframes');

    const keyframes = await captureDiagnosticKeyframes(video, report, locale);

    emitProgress(options, 100, totalFrames, totalFrames, 'capturing_keyframes');

    return {
      report,
      keyframes,
      videoWidth,
      videoHeight,
      delegate: landmarker?.delegate ?? 'CPU',
    };
    } finally {
      tracker.dispose();
    }
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }

    if (landmarker) {
      try {
        landmarker.close();
      } catch {
        // Closing an already-disposed landmarker must never break teardown.
      }
    }

    if (!wasPaused) {
      try {
        const playResult = video.play();
        if (playResult && typeof playResult.catch === 'function') {
          playResult.catch(() => {
            // Autoplay may be blocked by the browser; ignore.
          });
        }
      } catch {
        // Ignore resume failures.
      }
    }
  }
}

function resolveSpeechSynthesis(): SpeechSynthesis | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const synth = window.speechSynthesis;
    return synth && typeof synth.speak === 'function' ? synth : null;
  } catch {
    return null;
  }
}

function resolveUtteranceConstructor(): typeof SpeechSynthesisUtterance | null {
  if (typeof SpeechSynthesisUtterance === 'function') {
    return SpeechSynthesisUtterance;
  }
  return null;
}

/**
 * Throttled speech cue speaker for live form warnings.
 * Safely degrades to a no-op when speech synthesis is unavailable.
 */
export function createSpeechCueSpeaker(cooldownMs = 2600): SpeechCueSpeaker {
  const cooldown =
    Number.isFinite(cooldownMs) && cooldownMs > 0 ? cooldownMs : 0;
  let lastSpokenAt = 0;

  return {
    speak(text: string, locale: 'zh' | 'en'): void {
      const message = typeof text === 'string' ? text.trim() : '';
      if (message.length === 0) {
        return;
      }

      const synth = resolveSpeechSynthesis();
      const Utterance = resolveUtteranceConstructor();
      if (!synth || !Utterance) {
        return;
      }

      const now = Date.now();
      if (cooldown > 0 && lastSpokenAt > 0 && now - lastSpokenAt < cooldown) {
        return;
      }
      lastSpokenAt = now;

      try {
        // Drop stale cues so the newest warning is announced immediately.
        if (synth.speaking || synth.pending) {
          synth.cancel();
        }

        const utterance = new Utterance(message);
        utterance.lang = locale === 'en' ? 'en-US' : 'zh-CN';
        utterance.rate = SPEECH_CUE_RATE;
        utterance.pitch = 1;
        utterance.volume = 1;

        synth.speak(utterance);
      } catch {
        // Speech synthesis is best-effort; never break the live workout UI.
      }
    },

    cancel(): void {
      lastSpokenAt = 0;

      const synth = resolveSpeechSynthesis();
      if (!synth) {
        return;
      }
      try {
        synth.cancel();
      } catch {
        // Ignore cancellation failures.
      }
    },
  };
}

/**
 * Binary search the analyzed frame joints nearest to `timeMs`.
 * Used by the 60 FPS playback overlay so per-frame sync stays O(log n).
 */
export function findFrameJointsAtTime(
  report: FormAnalysisReport,
  timeMs: number,
): FormAnalysisReport['frameJoints'][number] | null {
  const frames = report?.frameJoints;
  if (!Array.isArray(frames) || frames.length === 0) {
    return null;
  }

  const target = Number.isFinite(timeMs) ? timeMs : 0;
  const first = frames[0];
  const last = frames[frames.length - 1];

  if (!first || !last) {
    return null;
  }

  if (target <= first.timestampMs) {
    return first;
  }
  if (target >= last.timestampMs) {
    return last;
  }

  let low = 0;
  let high = frames.length - 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const frame = frames[mid];
    if (!frame) {
      break;
    }

    const timestampMs = frame.timestampMs;
    if (timestampMs === target) {
      return frame;
    }
    if (timestampMs < target) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  const lowerIndex = Math.min(Math.max(high, 0), frames.length - 1);
  const upperIndex = Math.min(Math.max(low, 0), frames.length - 1);

  const lower = frames[lowerIndex] ?? null;
  const upper = frames[upperIndex] ?? null;

  if (!lower) {
    return upper;
  }
  if (!upper) {
    return lower;
  }

  const lowerDelta = Math.abs(target - lower.timestampMs);
  const upperDelta = Math.abs(upper.timestampMs - target);
  const best = upperDelta <= lowerDelta ? upper : lower;
  const bestDelta = Math.min(lowerDelta, upperDelta);

  // If the nearest tracked frame is far away (e.g. a passerby occluded the
  // lifter during this exact window), return null instead of freezing a stale
  // skeleton onto the foreground passerby.
  return bestDelta <= 220 ? best : null;
}
