import type {
  FormLiftFamily,
  FormAnalysisSource,
  FormRepMetric,
  FormAiFeedback,
  FormAiFeedbackIssue,
  SetFormAnalysisRecord,
  PeriodicFormLiftTrend,
} from '@/src/domain/types';

export type {
  FormLiftFamily,
  FormAnalysisSource,
  FormRepMetric,
  FormAiFeedback,
  FormAiFeedbackIssue,
  SetFormAnalysisRecord,
  PeriodicFormLiftTrend,
};

/**
 * A single pose landmark in normalized [0,1] video coordinates.
 */
export interface NormalizedLandmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export type ActiveSide = 'left' | 'right';

export type TrackingMode = 'pose' | 'barbell';

export type LiftPhase = 'IDLE' | 'ECCENTRIC' | 'BOTTOM' | 'CONCENTRIC' | 'LOCKOUT';

export interface BarbellSeedPoint {
  x: number;           // video pixel X
  y: number;           // video pixel Y
  timestampMs: number;
  plateRadiusPx?: number;
}

export interface BarbellTrackSample {
  timestampMs: number;
  x: number;           // video pixel X
  y: number;           // video pixel Y
  confidence: number;  // 0..1 ZNCC+color match score
}

export interface PoseFrame {
  timestampMs: number;
  videoWidth: number;
  videoHeight: number;
  landmarks: NormalizedLandmark[];
}

export interface SmoothedSideJoints {
  side: ActiveSide;
  confidence: number;
  head: Point2D;
  shoulder: Point2D;
  elbow: Point2D;
  wrist: Point2D;
  hip: Point2D;
  knee: Point2D;
  ankle: Point2D;
  barProxy: Point2D;
}

/**
 * Calibration derived from a standard 450 mm plate.
 */
export interface PlateCalibration {
  plateDiameterMm: number;
  plateDiameterPx: number;
  metersPerPixel: number;
}

export interface BarPathPoint {
  timestampMs: number;
  x: number;
  y: number;
  phase: LiftPhase;
  velocityPxPerSec: number;
  repNumber: number;
}

export interface LiveFrameTelemetry {
  timestampMs: number;
  activeSide: ActiveSide;
  confidence: number;
  phase: LiftPhase;
  repCount: number;
  currentRepNumber: number;
  joints: SmoothedSideJoints | null;
  primaryAngleDeg: number | null;
  secondaryMetric: number | null;
  barVelocityPxPerSec: number;
  barVelocityMs?: number | null;
  activeWarning: string | null;
}

export interface FormAnalysisReport {
  liftFamily: FormLiftFamily;
  source: FormAnalysisSource;
  trackingMode?: TrackingMode;
  activeSide: ActiveSide;
  durationMs: number;
  fps: number;
  repCount: number;
  reps: FormRepMetric[];
  velocityLossPct: number | null;
  suggestedRpe: number | null;
  firstRepMcvMs: number | null;
  lastRepMcvMs: number | null;
  depthPassRate: number | null;
  avgTorsoLeanDeg: number | null;
  maxBarDriftNorm: number | null;
  flagSummary: Record<string, number>;
  avgConfidence: number;
  calibrated: boolean;
  calibration: PlateCalibration | null;
  barPath: BarPathPoint[];
  frameJoints: Array<{
    timestampMs: number;
    joints: SmoothedSideJoints;
    phase: LiftPhase;
    repNumber: number;
    primaryAngleDeg: number | null;
    secondaryMetric: number | null;
  }>;
  warnings: string[];
}

export interface CapturedKeyframe {
  tag: 'setup' | 'bottom' | 'sticking_point' | 'lockout';
  timestampMs: number;
  repNumber?: number;
  heightPct?: number;
  velocityDropPct?: number;
  mimeType: 'image/jpeg';
  imageBase64: string;
  previewDataUrl: string;
  sizeBytes: number;
}

export const MEDIAPIPE_LANDMARK = {
  NOSE: 0,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
  LEFT_KNEE: 25,
  RIGHT_KNEE: 26,
  LEFT_ANKLE: 27,
  RIGHT_ANKLE: 28,
} as const;
