import type { NormalizedLandmark } from './types';

export const MEDIAPIPE_WASM_BASE = '/mediapipe/wasm';
export const MEDIAPIPE_LOADER_PATH = '/mediapipe/loader.mjs';
export const MEDIAPIPE_POSE_MODEL_PATH = '/mediapipe/models/pose_landmarker_lite.task';
export const MEDIAPIPE_POSE_MODEL_FULL_PATH = '/mediapipe/models/pose_landmarker_full.task';

const MEDIAPIPE_READY_EVENT = 'ironbase:mediapipe-vision-ready';
const LOADER_TIMEOUT_MS = 15_000;

let cachedModulePromise: Promise<MediapipeTasksVisionModule> | null = null;

function loadSelfHostedMediapipeVision(
  loaderPath = MEDIAPIPE_LOADER_PATH,
): Promise<MediapipeTasksVisionModule> {
  const globalBag = globalThis as unknown as {
    __ironbaseMediapipeVision?: MediapipeTasksVisionModule;
  };
  if (globalBag.__ironbaseMediapipeVision) {
    return Promise.resolve(globalBag.__ironbaseMediapipeVision);
  }
  if (cachedModulePromise) {
    return cachedModulePromise;
  }
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return Promise.reject(new Error('MediaPipe Vision requires a browser environment.'));
  }

  cachedModulePromise = new Promise<MediapipeTasksVisionModule>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener(MEDIAPIPE_READY_EVENT, onReady);
      clearTimeout(timer);
    };
    const onReady = () => {
      if (settled) return;
      const loaded = globalBag.__ironbaseMediapipeVision;
      if (!loaded) return;
      settled = true;
      cleanup();
      resolve(loaded);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      cachedModulePromise = null;
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(new Error('Timed out loading MediaPipe Vision runtime.'));
    }, LOADER_TIMEOUT_MS);

    window.addEventListener(MEDIAPIPE_READY_EVENT, onReady);

    const existing = document.querySelector<HTMLScriptElement>(
      `script[data-ironbase-mediapipe="true"]`,
    );
    if (existing) {
      if (globalBag.__ironbaseMediapipeVision) {
        onReady();
      }
      return;
    }

    const script = document.createElement('script');
    script.type = 'module';
    script.src = loaderPath;
    script.dataset.ironbaseMediapipe = 'true';
    script.onerror = () => {
      script.remove();
      fail(new Error(`Failed to load MediaPipe Vision module from ${loaderPath}`));
    };
    document.head.appendChild(script);
  });

  return cachedModulePromise;
}

export interface WebPoseLandmarkerHandle {
  delegate: 'GPU' | 'CPU';
  detectForVideo(video: HTMLVideoElement, timestampMs: number): NormalizedLandmark[] | null;
  detectAllForVideo(video: HTMLVideoElement, timestampMs: number): NormalizedLandmark[][];
  close(): void;
}

type WebPoseDelegate = 'GPU' | 'CPU';

interface RawPoseLandmarkerResult {
  landmarks?: NormalizedLandmark[][] | null;
}

interface RawPoseLandmarker {
  detectForVideo(video: HTMLVideoElement, timestampMs: number): RawPoseLandmarkerResult | null | undefined;
  close(): void;
}

interface MediapipeTasksVisionModule {
  FilesetResolver: {
    forVisionTasks(wasmRoot?: string): Promise<unknown>;
  };
  PoseLandmarker: {
    createFromOptions(vision: unknown, options: Record<string, unknown>): Promise<RawPoseLandmarker>;
  };
}

interface CreateWebPoseLandmarkerOptions {
  wasmBasePath?: string;
  modelAssetPath?: string;
  variant?: 'lite' | 'full';
  preferredDelegate?: WebPoseDelegate;
}

function buildPoseLandmarkerOptions(
  modelAssetPath: string,
  delegate: WebPoseDelegate,
): Record<string, unknown> {
  return {
    baseOptions: {
      modelAssetPath,
      delegate,
    },
    runningMode: 'VIDEO',
    numPoses: 3,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  };
}

export async function createWebPoseLandmarker(
  options: CreateWebPoseLandmarkerOptions = {},
): Promise<WebPoseLandmarkerHandle> {
  const wasmBasePath = options.wasmBasePath ?? MEDIAPIPE_WASM_BASE;
  const variant = options.variant ?? 'lite';
  const primaryModelPath =
    options.modelAssetPath ??
    (variant === 'full' ? MEDIAPIPE_POSE_MODEL_FULL_PATH : MEDIAPIPE_POSE_MODEL_PATH);
  const preferredDelegate: WebPoseDelegate = options.preferredDelegate ?? 'GPU';

  // Load the self-hosted MediaPipe ES module via <script type="module"> so
  // Metro never bundles vision_bundle.mjs (zero main-bundle cost, strict-CSP safe).
  const mp = await loadSelfHostedMediapipeVision();

  const vision = await mp.FilesetResolver.forVisionTasks(wasmBasePath);

  const tryCreate = async (
    modelPath: string,
  ): Promise<{ raw: RawPoseLandmarker; delegate: WebPoseDelegate }> => {
    try {
      const raw = await mp.PoseLandmarker.createFromOptions(
        vision,
        buildPoseLandmarkerOptions(modelPath, preferredDelegate),
      );
      return { raw, delegate: preferredDelegate };
    } catch (gpuOrPrimaryError) {
      if (preferredDelegate !== 'GPU') {
        throw gpuOrPrimaryError;
      }
      const raw = await mp.PoseLandmarker.createFromOptions(
        vision,
        buildPoseLandmarkerOptions(modelPath, 'CPU'),
      );
      return { raw, delegate: 'CPU' };
    }
  };

  let rawLandmarker: RawPoseLandmarker;
  let activeDelegate: WebPoseDelegate;

  try {
    const created = await tryCreate(primaryModelPath);
    rawLandmarker = created.raw;
    activeDelegate = created.delegate;
  } catch (primaryErr) {
    if (primaryModelPath === MEDIAPIPE_POSE_MODEL_PATH) {
      throw primaryErr;
    }
    // Gracefully fall back to Lite model if Full asset is unavailable.
    const fallback = await tryCreate(MEDIAPIPE_POSE_MODEL_PATH);
    rawLandmarker = fallback.raw;
    activeDelegate = fallback.delegate;
  }

  let closed = false;
  // MediaPipe throws when a frame timestamp is <= the previous one, so we keep
  // a strictly increasing integer millisecond counter for the whole session.
  let lastTimestampMs = 0;

  const detectAllInternal = (
    video: HTMLVideoElement,
    timestampMs: number,
  ): NormalizedLandmark[][] => {
    if (closed) {
      return [];
    }
    if (!video || video.readyState < 2) {
      return [];
    }

    const sanitized = Number.isFinite(timestampMs) && timestampMs > 0
      ? Math.round(timestampMs)
      : Math.round(typeof performance !== 'undefined' ? performance.now() : Date.now());

    const nextTimestampMs = Math.max(sanitized, lastTimestampMs + 1);
    lastTimestampMs = nextTimestampMs;

    const result = rawLandmarker.detectForVideo(video, nextTimestampMs);
    const list = result?.landmarks;
    if (!list || list.length === 0) {
      return [];
    }
    return list.filter((pose) => Array.isArray(pose) && pose.length > 0);
  };

  const handle: WebPoseLandmarkerHandle = {
    delegate: activeDelegate,

    detectAllForVideo(video: HTMLVideoElement, timestampMs: number): NormalizedLandmark[][] {
      return detectAllInternal(video, timestampMs);
    },

    detectForVideo(video: HTMLVideoElement, timestampMs: number): NormalizedLandmark[] | null {
      const poses = detectAllInternal(video, timestampMs);
      return poses[0] ?? null;
    },

    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      try {
        rawLandmarker.close();
      } catch {
        // Closing an already-disposed landmarker must never break teardown.
      }
    },
  };

  return handle;
}
