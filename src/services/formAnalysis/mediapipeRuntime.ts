import type { NormalizedLandmark } from './types';

export const MEDIAPIPE_WASM_BASE = '/mediapipe/wasm';
export const MEDIAPIPE_POSE_MODEL_PATH = '/mediapipe/models/pose_landmarker_lite.task';

export interface WebPoseLandmarkerHandle {
  delegate: 'GPU' | 'CPU';
  detectForVideo(video: unknown, timestampMs: number): NormalizedLandmark[] | null;
  detectAllForVideo(video: unknown, timestampMs: number): NormalizedLandmark[][];
  close(): void;
}

export async function createWebPoseLandmarker(): Promise<WebPoseLandmarkerHandle> {
  throw new Error('MediaPipe PoseLandmarker is only supported on Web.');
}
