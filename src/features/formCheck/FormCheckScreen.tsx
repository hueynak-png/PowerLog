import { type Href, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { Button, Card, GeminiBackdrop, SafeAreaView, ScreenTransition, SegmentedSlider } from '@/src/components/ui';
import { NavIcon } from '@/src/components/ui/NavIcons';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { showAlert } from '@/src/lib/alert';
import { triggerHapticSuccess } from '@/src/lib/haptics';
import { saveSetFormAnalysis, updateSetFormAnalysisAiFeedback } from '@/src/repositories/formAnalysisRepository';
import { clearSessionAiSummary, updateWorkoutSet } from '@/src/repositories/workoutRepository';
import { isAIConfigured, requestFormAnalysis } from '@/src/services/aiService';
import { buildSetFormNoteSummary, recalculateReportWithCalibration } from '@/src/services/formAnalysis/analyzers';
import { normalizeLiftFamily } from '@/src/services/formAnalysis/geometry';
import { LiveLiftTracker } from '@/src/services/formAnalysis/liveTracker';
import { OnlineSubjectLock } from '@/src/services/formAnalysis/subjectTracker';
import type { WebPoseLandmarkerHandle } from '@/src/services/formAnalysis/mediapipeRuntime.web';
import type {
  BarPathPoint,
  BarbellSeedPoint,
  CapturedKeyframe,
  FormAiFeedback,
  FormAnalysisReport,
  FormLiftFamily,
  LiveFrameTelemetry,
  PlateCalibration,
  PoseFrame,
} from '@/src/services/formAnalysis/types';
import { createPlateCalibration } from '@/src/services/formAnalysis/vbt';
import {
  exportTrajectoryVideo,
  getTrajectoryExportExtension,
  isTrajectoryVideoExportSupported,
  triggerBlobDownload,
} from '@/src/services/formAnalysis/videoExporter.web';
import type { SpeechCueSpeaker } from '@/src/services/formAnalysis/videoPipeline.web';
import { useActiveWorkoutStore } from '@/src/stores/useActiveWorkoutStore';
import { useTimerStore } from '@/src/stores/useTimerStore';
import { radius, spacing, typography, useThemeColors } from '@/src/theme';

import { FormCanvasPlayer } from './components/FormCanvasPlayer';
import { BackfillConfirmModal, PlateCalibratorModal } from './components/FormCheckModals';
import { FormHistoryAndComparePanel } from './components/FormHistoryAndComparePanel';
import { FormReportSection } from './components/FormReportSection';
import {
  WorkoutSetLinkerModal,
  type LinkedWorkoutSetTarget,
} from './components/WorkoutSetLinkerModal';

const FORM_NOTE_PREFIX = '[Form]';
const PLATE_DIAMETER_MM = 450;
const MAX_LIVE_BAR_PATH_POINTS = 180;
const MAX_CONSECUTIVE_DETECTOR_ERRORS = 10;

const formatRestClock = (totalSeconds: number): string => {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

const formatRpeBadge = (value: number): string =>
  Number.isInteger(value) ? String(value) : value.toFixed(1);

function LinkSvgIcon({ color, size = 15 }: { color: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 22 22" fill="none">
      <Path
        d="M9.5 12.5L12.5 9.5M8 14L6.5 15.5a3.18 3.18 0 0 1-4.5-4.5L4.5 8.5a3.18 3.18 0 0 1 4.5 0M14 8l1.5-1.5a3.18 3.18 0 0 1 4.5 4.5l-2.5 2.5a3.18 3.18 0 0 1-4.5 0"
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

type CameraFacing = 'environment' | 'user';

const firstParam = (value: string | string[] | undefined): string | null => {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
};

const firstNonEmptyParam = (value: string | string[] | undefined): string | null => {
  const raw = firstParam(value);
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const toNumber = (value: string | null): number | null => {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const normalizeProgress = (value: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const ratio = value > 1 ? value / 100 : value;
  return Math.min(1, Math.max(0, ratio));
};

const createAbortError = (): Error => {
  const error = new Error('Video analysis aborted');
  error.name = 'AbortError';
  return error;
};

const buildSetNotes = (previous: string | undefined, summary: string): string => {
  const line = summary.startsWith(FORM_NOTE_PREFIX) ? summary : `${FORM_NOTE_PREFIX} ${summary}`;
  const kept = (previous ?? '')
    .split('\n')
    .map((raw) => raw.trim())
    .filter((raw) => raw.length > 0 && !raw.startsWith(FORM_NOTE_PREFIX));
  return [...kept, line].join('\n');
};

const findWorkoutSet = (targetSetId: string, workoutExerciseId: string | null) => {
  const exercises = useActiveWorkoutStore.getState().exercises;
  for (const exercise of exercises) {
    if (workoutExerciseId && exercise.id !== workoutExerciseId) continue;
    const match = exercise.sets.find((set) => set.id === targetSetId);
    if (match) return match;
  }
  return null;
};

export default function FormCheckScreen({
  embeddedInTab = false,
  initialReport = null,
}: {
  embeddedInTab?: boolean;
  initialReport?: FormAnalysisReport | null;
} = {}) {
  const { i18n } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const db = useDatabase();
  const { isDesktop, isTablet, isCompact: layoutIsCompact } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const isCompact = layoutIsCompact ?? !isWideLayout;
  const hasActiveWorkout = useActiveWorkoutStore((s) => Boolean(s.isActive && s.session && !s.session.endedAt));
  const activeWorkoutSessionId = useActiveWorkoutStore((s) => s.session?.id ?? null);
  const restRemainingSec = useTimerStore((s) => s.restRemainingSec);
  const elapsedSeconds = useTimerStore((s) => s.elapsedSeconds);

  const locale: 'zh' | 'en' = (i18n?.language ?? 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh';

  const sessionId = firstNonEmptyParam(params.sessionId);
  const workoutExerciseId = firstNonEmptyParam(params.workoutExerciseId);
  const setId = firstNonEmptyParam(params.setId);
  const exerciseId = firstNonEmptyParam(params.exerciseId);
  const setNumber = toNumber(firstNonEmptyParam(params.setNumber));
  const plannedReps = toNumber(firstNonEmptyParam(params.plannedReps));
  const plannedRpe = toNumber(firstNonEmptyParam(params.plannedRpe));
  const paramNameEn = firstNonEmptyParam(params.nameEn);
  const paramNameZh = firstNonEmptyParam(params.nameZh);

  const [liftFamily, setLiftFamily] = useState<FormLiftFamily>(() =>
    params.liftFamily ? normalizeLiftFamily(firstNonEmptyParam(params.liftFamily)) : 'squat',
  );
  const [weightInput, setWeightInput] = useState<string>(() => firstNonEmptyParam(params.weight) ?? '');
  const [mode, setMode] = useState<'video' | 'camera'>('video');

  const [linkedTarget, setLinkedTarget] = useState<LinkedWorkoutSetTarget | null>(null);
  const [showLinkerModal, setShowLinkerModal] = useState(false);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);

  const liftDefaultNames =
    liftFamily === 'squat'
      ? { zh: '深蹲', en: 'Squat' }
      : liftFamily === 'bench'
        ? { zh: '卧推', en: 'Bench Press' }
        : liftFamily === 'deadlift'
          ? { zh: '硬拉', en: 'Deadlift' }
          : { zh: '动作', en: 'Lift' };
  const effectiveSetId = linkedTarget?.setId ?? setId;
  const effectiveSessionId = linkedTarget?.sessionId ?? sessionId;
  const effectiveWorkoutExerciseId = linkedTarget?.workoutExerciseId ?? workoutExerciseId;
  const effectiveExerciseId = linkedTarget?.exerciseId ?? exerciseId;
  const effectiveSetNumber = linkedTarget?.setNumber ?? setNumber;
  const effectiveNameZh = linkedTarget?.exerciseNameZh ?? paramNameZh ?? liftDefaultNames.zh;
  const effectiveNameEn = linkedTarget?.exerciseNameEn ?? paramNameEn ?? liftDefaultNames.en;
  const effectivePlannedReps = linkedTarget?.reps ?? plannedReps;
  const effectivePlannedRpe = linkedTarget?.rpe ?? plannedRpe;
  const hasLinkedSet = Boolean(effectiveSetId);

  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [barbellSeed, setBarbellSeed] = useState<BarbellSeedPoint | null>(null);
  const [awaitingPlateTap, setAwaitingPlateTap] = useState<boolean>(false);
  const [report, setReport] = useState<FormAnalysisReport | null>(initialReport);
  const [keyframes, setKeyframes] = useState<CapturedKeyframe[]>([]);
  const [savedAnalysisId, setSavedAnalysisId] = useState<string | null>(null);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<CameraFacing>('environment');
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [liveTelemetry, setLiveTelemetry] = useState<LiveFrameTelemetry | null>(null);
  const [liveBarPath, setLiveBarPath] = useState<BarPathPoint[]>([]);

  const [platePx, setPlatePx] = useState(64);
  const [calibration, setCalibration] = useState<PlateCalibration | null>(null);
  const [showCalibModal, setShowCalibModal] = useState(false);
  const [showBackfillModal, setShowBackfillModal] = useState(false);
  const [saving, setSaving] = useState(false);

  const [selectedRepNumber, setSelectedRepNumber] = useState<number | null>(null);
  const [jumpToTimeMs, setJumpToTimeMs] = useState<number | null>(null);

  const [sendKeyframes, setSendKeyframes] = useState(true);
  const [aiFeedback, setAiFeedback] = useState<FormAiFeedback | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [exportingVideo, setExportingVideo] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const landmarkerRef = useRef<WebPoseLandmarkerHandle | null>(null);
  const speakerRef = useRef<SpeechCueSpeaker | null>(null);
  const trackerRef = useRef<LiveLiftTracker | null>(null);
  const subjectLockRef = useRef<OnlineSubjectLock | null>(null);
  const frameCountRef = useRef(0);
  const lastSpokenRef = useRef<string | null>(null);
  const liveBarPathRef = useRef<BarPathPoint[]>([]);
  const cameraSessionRef = useRef(0);
  const consecutiveErrorsRef = useRef(0);

  const reportRef = useRef<FormAnalysisReport | null>(null);
  const savedIdRef = useRef<string | null>(null);
  const aiFeedbackRef = useRef<FormAiFeedback | null>(null);
  const liftFamilyRef = useRef(liftFamily);
  const calibrationRef = useRef<PlateCalibration | null>(null);
  const cameraFacingRef = useRef<CameraFacing>('environment');
  const voiceEnabledRef = useRef(true);
  const localeRef = useRef<'zh' | 'en'>(locale);

  useEffect(() => { reportRef.current = report; }, [report]);
  useEffect(() => { savedIdRef.current = savedAnalysisId; }, [savedAnalysisId]);
  useEffect(() => { aiFeedbackRef.current = aiFeedback; }, [aiFeedback]);
  useEffect(() => { liftFamilyRef.current = liftFamily; }, [liftFamily]);
  useEffect(() => { calibrationRef.current = calibration; }, [calibration]);
  useEffect(() => { cameraFacingRef.current = cameraFacing; }, [cameraFacing]);
  useEffect(() => { voiceEnabledRef.current = voiceEnabled; }, [voiceEnabled]);
  useEffect(() => { localeRef.current = locale; }, [locale]);

  const weightKg = useMemo(() => {
    const parsed = Number.parseFloat(weightInput.replace(',', '.'));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }, [weightInput]);

  const displayName = locale === 'en' ? effectiveNameEn : effectiveNameZh;

  const handleSelectLinkedTarget = useCallback((target: LinkedWorkoutSetTarget) => {
    setLinkedTarget(target);
    if (target.liftFamily !== 'generic') {
      setLiftFamily(target.liftFamily);
    }
    if (target.weightKg != null && target.weightKg > 0) {
      setWeightInput(String(target.weightKg));
    }
    setSaveBanner(null);
    setShowLinkerModal(false);
  }, []);

  /* ---------------------------------------------------------------- camera */

  const handleStopCamera = useCallback((finalize = true) => {
    cameraSessionRef.current += 1;

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    speakerRef.current?.cancel();
    speakerRef.current = null;
    lastSpokenRef.current = null;
    consecutiveErrorsRef.current = 0;
    setCameraActive(false);
    setLiveTelemetry(null);
    setLiveBarPath([]);
    liveBarPathRef.current = [];

    const tracker = trackerRef.current;
    trackerRef.current = null;
    subjectLockRef.current?.reset();
    subjectLockRef.current = null;
    if (!finalize || !tracker || frameCountRef.current === 0) return;

    const finalized = tracker.finalizeReport(calibrationRef.current);
    if (!finalized) return;
    setReport(finalized);
    setKeyframes([]);
    setSelectedRepNumber(null);
    setJumpToTimeMs(null);
    setAiFeedback(null);
    setSavedAnalysisId(null);
    setMode('video');
  }, []);

  const handleStartCamera = useCallback(async (facingOverride?: CameraFacing) => {
    if (Platform.OS !== 'web' || typeof navigator === 'undefined') return;
    const facing = facingOverride ?? cameraFacingRef.current;
    setAnalysisError(null);
    handleStopCamera(false);
    const sessionId = ++cameraSessionRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: facing,
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });

      if (cameraSessionRef.current !== sessionId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      video.srcObject = stream;
      await video.play().catch(() => undefined);

      if (cameraSessionRef.current !== sessionId) {
        stream.getTracks().forEach((track) => track.stop());
        if (video.srcObject === stream) {
          video.srcObject = null;
        }
        return;
      }

      setCameraActive(true);
      setMode('camera');

      const [{ createWebPoseLandmarker }, { createSpeechCueSpeaker }] = await Promise.all([
        import('@/src/services/formAnalysis/mediapipeRuntime.web'),
        import('@/src/services/formAnalysis/videoPipeline.web'),
      ]);

      if (cameraSessionRef.current !== sessionId) {
        stream.getTracks().forEach((track) => track.stop());
        if (video.srcObject === stream) {
          video.srcObject = null;
        }
        return;
      }

      const createdLandmarker = await createWebPoseLandmarker();

      if (cameraSessionRef.current !== sessionId) {
        try {
          createdLandmarker.close();
        } catch {
          // Ignore close failures during stale-session cleanup.
        }
        stream.getTracks().forEach((track) => track.stop());
        if (video.srcObject === stream) {
          video.srcObject = null;
        }
        return;
      }

      landmarkerRef.current = createdLandmarker;
      speakerRef.current = createSpeechCueSpeaker();
      trackerRef.current = new LiveLiftTracker(liftFamilyRef.current, calibrationRef.current);
      subjectLockRef.current = new OnlineSubjectLock();
      frameCountRef.current = 0;
      consecutiveErrorsRef.current = 0;
      liveBarPathRef.current = [];
      setLiveBarPath([]);
      setLiveTelemetry(null);

      const startedAt = performance.now();
      let lastUiPushAt = 0;
      const loop = () => {
        const activeVideo = videoRef.current;
        const landmarker = landmarkerRef.current;
        const tracker = trackerRef.current;
        if (!activeVideo || !landmarker || !tracker) return;
        rafRef.current = requestAnimationFrame(loop);

        const timestampMs = Math.max(0, Math.round(performance.now() - startedAt));

        let landmarks: PoseFrame['landmarks'];
        try {
          const candidates = landmarker.detectAllForVideo(activeVideo, timestampMs);
          const locked = subjectLockRef.current
            ? subjectLockRef.current.select(candidates, timestampMs)
            : (candidates[0] ?? null);
          landmarks = locked ?? [];
          consecutiveErrorsRef.current = 0;
        } catch {
          consecutiveErrorsRef.current += 1;
          if (consecutiveErrorsRef.current >= MAX_CONSECUTIVE_DETECTOR_ERRORS) {
            handleStopCamera(false);
            setAnalysisError(
              localeRef.current === 'en'
                ? 'Pose detection failed repeatedly and the camera was stopped. Check camera permissions or reload and try again.'
                : '姿态识别连续失败，已停止摄像头。请检查摄像头权限或刷新页面后重试。',
            );
          }
          return;
        }

        if (landmarks.length === 0) return;

        const frame: PoseFrame = {
          timestampMs,
          videoWidth: activeVideo.videoWidth || 640,
          videoHeight: activeVideo.videoHeight || 480,
          landmarks,
        };
        frameCountRef.current += 1;

        const telemetry = tracker.processFrame(frame);

        if (telemetry.joints) {
          liveBarPathRef.current = [
            ...liveBarPathRef.current,
            {
              timestampMs: telemetry.timestampMs,
              x: telemetry.joints.barProxy.x,
              y: telemetry.joints.barProxy.y,
              phase: telemetry.phase,
              velocityPxPerSec: telemetry.barVelocityPxPerSec,
              repNumber: telemetry.currentRepNumber,
            },
          ].slice(-MAX_LIVE_BAR_PATH_POINTS);
        }

        // Throttle React HUD state commits to ~8 Hz while keeping tracker processing at full FPS
        const nowPerf = performance.now();
        if (nowPerf - lastUiPushAt >= 120 || telemetry.activeWarning) {
          lastUiPushAt = nowPerf;
          setLiveTelemetry(telemetry);
          if (telemetry.joints) {
            setLiveBarPath([...liveBarPathRef.current]);
          }
        }

        const warning = telemetry.activeWarning ?? null;
        if (!warning) {
          lastSpokenRef.current = null;
        } else if (warning !== lastSpokenRef.current) {
          lastSpokenRef.current = warning;
          if (voiceEnabledRef.current) {
            speakerRef.current?.speak(warning, localeRef.current);
          }
        }
      };
      rafRef.current = requestAnimationFrame(loop);
    } catch (error) {
      if (cameraSessionRef.current !== sessionId) return;
      handleStopCamera(false);
      setAnalysisError(error instanceof Error ? error.message : String(error));
    }
  }, [handleStopCamera]);

  const handleSwitchFacing = useCallback(async () => {
    const next: CameraFacing = cameraFacingRef.current === 'environment' ? 'user' : 'environment';
    cameraFacingRef.current = next;
    setCameraFacing(next);
    await handleStartCamera(next);
  }, [handleStartCamera]);

  /* -------------------------------------------------------------- video file */

  const handleSelectBarbellSeed = useCallback(async (seed: BarbellSeedPoint) => {
    setBarbellSeed(seed);
    setAwaitingPlateTap(false);
    setReport(null);
    setKeyframes([]);
    setSavedAnalysisId(null);
    setAiFeedback(null);
    setAiError(null);
    setAnalysisError(null);
    setSelectedRepNumber(null);
    setJumpToTimeMs(null);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsAnalyzing(true);
    setProgress(0.05);

    const videoEl = videoRef.current;
    if (!videoEl) {
      setAnalysisError(
        localeRef.current === 'en'
          ? 'Video element is not ready yet. Please try again in a moment.'
          : '视频元素尚未就绪，请稍后重试。',
      );
      setAwaitingPlateTap(true);
      if (abortRef.current === controller) {
        setIsAnalyzing(false);
      }
      return;
    }

    try {
      const { analyzeVideoWithBarbellTracker } = await import('@/src/services/formAnalysis/videoPipeline.web');
      if (controller.signal.aborted) throw createAbortError();

      const result = await analyzeVideoWithBarbellTracker(videoEl, seed, {
        liftFamily: liftFamilyRef.current,
        calibration: calibrationRef.current,
        locale: localeRef.current,
        signal: controller.signal,
        onProgress: (p) => {
          if (abortRef.current === controller) {
            setProgress(normalizeProgress(p.percent / 100));
          }
        },
      });

      if (abortRef.current !== controller || controller.signal.aborted) return;

      setReport(result.report);
      setKeyframes(result.keyframes ?? []);
      setProgress(1);
    } catch (error) {
      if ((error as { name?: string })?.name !== 'AbortError' && abortRef.current === controller) {
        setAnalysisError(error instanceof Error ? error.message : String(error));
        setAwaitingPlateTap(true);
      }
    } finally {
      if (abortRef.current === controller) {
        setIsAnalyzing(false);
      }
    }
  }, []);

  const handleReselectPlate = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    const videoEl = videoRef.current;
    if (videoEl && !videoEl.paused) {
      try {
        videoEl.pause();
      } catch {
        // Ignore pause failures from detached video elements.
      }
    }

    setIsAnalyzing(false);
    setProgress(0);
    setReport(null);
    setKeyframes([]);
    setSavedAnalysisId(null);
    setAiFeedback(null);
    setAiError(null);
    setAnalysisError(null);
    setSelectedRepNumber(null);
    setJumpToTimeMs(null);
    setBarbellSeed(null);
    setAwaitingPlateTap(true);
  }, []);

  const handleSelectVideoFile = useCallback((file: File) => {
    if (Platform.OS !== 'web') return;

    handleStopCamera(false);

    abortRef.current?.abort();
    abortRef.current = null;

    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
    const nextUrl = URL.createObjectURL(file);
    videoUrlRef.current = nextUrl;

    setMode('video');
    setVideoUrl(nextUrl);
    setReport(null);
    setKeyframes([]);
    setAiFeedback(null);
    setAiError(null);
    setSavedAnalysisId(null);
    setSelectedRepNumber(null);
    setJumpToTimeMs(null);
    setAnalysisError(null);
    setIsAnalyzing(false);
    setProgress(0);
    setBarbellSeed(null);
    setAwaitingPlateTap(true);
  }, [handleStopCamera]);

  const handleModeChange = useCallback((next: 'video' | 'camera') => {
    if (next === 'camera') {
      setMode('camera');
      void handleStartCamera();
      return;
    }
    handleStopCamera(false);
    setMode('video');
  }, [handleStartCamera, handleStopCamera]);

  const handleSelectLiftFamily = useCallback((nextLift: FormLiftFamily) => {
    setLiftFamily(nextLift);

    if (videoUrlRef.current && mode === 'video') {
      abortRef.current?.abort();
      abortRef.current = null;
      setIsAnalyzing(false);
      setProgress(0);
      setReport(null);
      setKeyframes([]);
      setSavedAnalysisId(null);
      setAiFeedback(null);
      setAiError(null);
      setAnalysisError(null);
      setSelectedRepNumber(null);
      setJumpToTimeMs(null);
      setBarbellSeed(null);
      setAwaitingPlateTap(true);
    }
  }, [mode]);

  /* -------------------------------------------------------------- calibration */

  const handleApplyCalibration = useCallback((px: number) => {
    const next = createPlateCalibration(px, PLATE_DIAMETER_MM);
    setPlatePx(px);
    setCalibration(next);
    setShowCalibModal(false);
    const current = reportRef.current;
    if (current) {
      setReport(recalculateReportWithCalibration(current, next) ?? current);
    }
  }, []);

  const handleClearCalibration = useCallback(() => {
    setCalibration(null);
    setShowCalibModal(false);
    const current = reportRef.current;
    if (current) {
      setReport(recalculateReportWithCalibration(current, null) ?? current);
    }
  }, []);

  /* ------------------------------------------------------------------ persist */

  const persistAnalysisRecord = useCallback(async (actualRpeAtSave: number | null) => {
    const current = reportRef.current;
    if (!current || !db) return null;

    const saved = await saveSetFormAnalysis(db, {
      workoutSetId: effectiveSetId ?? null,
      workoutSessionId: effectiveSessionId ?? null,
      exerciseId: effectiveExerciseId ?? null,
      exerciseNameEn: effectiveNameEn,
      exerciseNameZh: effectiveNameZh,
      liftFamily: current.liftFamily,
      source: current.source,
      weightKg,
      repCount: current.repCount,
      velocityLossPct: current.velocityLossPct,
      calibrated: current.calibrated,
      firstRepMcvMs: current.firstRepMcvMs,
      lastRepMcvMs: current.lastRepMcvMs,
      suggestedRpe: current.suggestedRpe,
      actualRpeAtSave,
      depthPassRate: current.depthPassRate,
      avgTorsoLeanDeg: current.avgTorsoLeanDeg,
      maxBarDriftNorm: current.maxBarDriftNorm,
      flagSummary: current.flagSummary,
      reps: current.reps,
      aiFeedback: aiFeedbackRef.current,
      trackingMode: current.trackingMode ?? 'barbell',
      avgConfidence:
        typeof current.avgConfidence === 'number' && Number.isFinite(current.avgConfidence)
          ? current.avgConfidence
          : null,
      warnings: Array.isArray(current.warnings) ? current.warnings : [],
    });

    setSavedAnalysisId(saved.id);
    savedIdRef.current = saved.id;
    setHistoryRefreshToken((n) => n + 1);
    return saved;
  }, [db, effectiveExerciseId, effectiveNameEn, effectiveNameZh, effectiveSessionId, effectiveSetId, weightKg]);

  const resolveExistingLinkedSetState = useCallback(
    async (
      targetSetId: string,
      targetWorkoutExerciseId: string | null,
    ): Promise<{ existingNotes: string | undefined; existingAthleteRpe: number | null }> => {
      const storeSet = findWorkoutSet(targetSetId, targetWorkoutExerciseId);
      let dbRow: { notes: string | null; actual_rpe?: number | null } | null = null;
      if (db && (storeSet?.notes === undefined || storeSet?.actualRpe === undefined)) {
        dbRow = await db.getFirstAsync<{ notes: string | null; actual_rpe?: number | null }>(
          'SELECT notes, actual_rpe FROM workout_sets WHERE id = ? LIMIT 1',
          [targetSetId],
        );
      }

      const existingNotes =
        storeSet?.notes ?? linkedTarget?.existingNotes ?? dbRow?.notes ?? undefined;
      const existingAthleteRpe =
        typeof storeSet?.actualRpe === 'number' && Number.isFinite(storeSet.actualRpe)
          ? storeSet.actualRpe
          : typeof dbRow?.actual_rpe === 'number' && Number.isFinite(dbRow.actual_rpe)
            ? dbRow.actual_rpe
            : null;

      return { existingNotes, existingAthleteRpe };
    },
    [db, linkedTarget?.existingNotes],
  );

  const invalidateLinkedSessionAiSummary = useCallback(
    async (targetSessionId: string | null) => {
      if (!db || !targetSessionId) return;
      await clearSessionAiSummary(db, targetSessionId);
      const activeState = useActiveWorkoutStore.getState();
      if (activeState.session?.id === targetSessionId && typeof activeState.patchSession === 'function') {
        activeState.patchSession({
          aiSummaryJson: undefined,
          aiSummaryStatus: 'not_requested',
        });
      }
    },
    [db],
  );

  /* ---------------------------------------------------------------------- AI */

  const handleExportTrajectoryVideo = useCallback(async () => {
    const video = videoRef.current;
    const current = reportRef.current;
    if (!video || !current || exportingVideo) return;
    setExportingVideo(true);
    setExportProgress(0);
    try {
      const label = locale === 'zh' ? effectiveNameZh : effectiveNameEn;
      const result = await exportTrajectoryVideo({
        video,
        report: current,
        title: `${label}${weightKg ? ` ${weightKg}kg` : ''}`,
        onProgress: (pct) => setExportProgress(pct),
      });
      triggerBlobDownload(result.blob, result.filename);
    } catch (err) {
      showAlert(
        locale === 'zh' ? '导出失败' : 'Export Failed',
        err instanceof Error ? err.message : 'Unable to export trajectory video',
      );
    } finally {
      setExportingVideo(false);
      setExportProgress(0);
    }
  }, [exportingVideo, locale, effectiveNameZh, effectiveNameEn, weightKg]);

  const handleRequestAiFeedback = useCallback(async () => {
    const current = reportRef.current;
    if (!current) return;
    if (!isAIConfigured()) {
      setAiError(
        locale === 'en'
          ? 'AI Coach is not configured yet. Add an API key in Settings to generate form feedback.'
          : 'AI 教练尚未配置，无法生成点评。',
      );
      return;
    }

    setAiLoading(true);
    setAiError(null);
    try {
      const res = await requestFormAnalysis(
        {
          exercise: {
            nameEn: effectiveNameEn,
            nameZh: effectiveNameZh,
            liftFamily: current.liftFamily,
            weightKg: weightKg ?? undefined,
            plannedReps: effectivePlannedReps ?? undefined,
            plannedRpe: effectivePlannedRpe ?? undefined,
          },
          report: {
            activeSide: current.activeSide,
            durationMs: current.durationMs,
            fps: current.fps,
            repCount: current.repCount,
            velocityLossPct: current.velocityLossPct,
            suggestedRpe: current.suggestedRpe,
            firstRepMcvMs: current.firstRepMcvMs,
            lastRepMcvMs: current.lastRepMcvMs,
            depthPassRate: current.depthPassRate,
            avgTorsoLeanDeg: current.avgTorsoLeanDeg,
            maxBarDriftNorm: current.maxBarDriftNorm,
            flagSummary: current.flagSummary,
            avgConfidence: current.avgConfidence,
            calibrated: current.calibrated,
            reps: current.reps as unknown as Array<Record<string, unknown>>,
            warnings: current.warnings,
          },
          keyframes: sendKeyframes
            ? keyframes.map((kf) => ({
                tag: kf.tag,
                timestampMs: kf.timestampMs,
                mimeType: kf.mimeType,
                imageBase64: kf.imageBase64,
              }))
            : undefined,
          locale,
        },
        {
          onStreamProgress: () => undefined,
        },
      );

      setAiFeedback(res.data);
      aiFeedbackRef.current = res.data;

      if (savedIdRef.current && db) {
        await updateSetFormAnalysisAiFeedback(db, savedIdRef.current, res.data);
      }
    } catch (error) {
      setAiError(error instanceof Error ? error.message : String(error));
    } finally {
      setAiLoading(false);
    }
  }, [
    db,
    effectiveNameEn,
    effectiveNameZh,
    effectivePlannedReps,
    effectivePlannedRpe,
    keyframes,
    locale,
    sendKeyframes,
    weightKg,
  ]);

  /* ---------------------------------------------------------------- backfill */

  const handleConfirmBackfill = useCallback(async ({
    reps,
    applyRpe,
  }: {
    reps: number;
    applyRpe: boolean;
  }) => {
    const current = reportRef.current;
    if (!current) return;
    if (!db) {
      showAlert(
        locale === 'en' ? 'Cannot Backfill' : '无法回填',
        locale === 'en'
          ? 'Database is not ready yet. Please try again shortly.'
          : '数据库尚未就绪，请稍后重试。',
      );
      return;
    }

    setSaving(true);
    try {
      const vbtRpe = current.suggestedRpe != null ? current.suggestedRpe : null;
      const shouldWriteActualRpe = applyRpe && vbtRpe != null;
      let independentAthleteRpeAtSave: number | null = null;

      if (effectiveSetId) {
        const activeState = useActiveWorkoutStore.getState();
        const isInActiveStore = Boolean(
          (effectiveSessionId && activeState.session?.id === effectiveSessionId) ||
            findWorkoutSet(effectiveSetId, effectiveWorkoutExerciseId),
        );
        const { existingNotes, existingAthleteRpe } = await resolveExistingLinkedSetState(
          effectiveSetId,
          effectiveWorkoutExerciseId,
        );
        independentAthleteRpeAtSave = existingAthleteRpe;

        const nextNotes = buildSetNotes(
          existingNotes,
          buildSetFormNoteSummary(current, reps, locale),
        );

        const setUpdates = {
          ...(typeof reps === 'number' && Number.isFinite(reps) ? { actualReps: reps } : {}),
          ...(vbtRpe != null ? { vbtSuggestedRpe: vbtRpe } : {}),
          ...(shouldWriteActualRpe ? { actualRpe: vbtRpe } : {}),
          notes: nextNotes,
        };

        if (isInActiveStore) {
          await activeState.updateSet(db, effectiveSetId, setUpdates);
        } else {
          await updateWorkoutSet(db, effectiveSetId, setUpdates);
        }
      }

      await persistAnalysisRecord(independentAthleteRpeAtSave);
      if (effectiveSetId) {
        await invalidateLinkedSessionAiSummary(effectiveSessionId);
      }
      setShowBackfillModal(false);

      if (!embeddedInTab && Boolean(setId)) {
        showAlert(
          locale === 'en' ? 'Set Updated' : '已回填',
          locale === 'en'
            ? `Set #${effectiveSetNumber ?? 1} updated and VBT record saved.`
            : `第 ${effectiveSetNumber ?? 1} 组已更新，分析记录已同步保存。`,
        );
        router.back();
      } else {
        const successMsg =
          locale === 'en'
            ? `Saved & linked to ${displayName} Set #${effectiveSetNumber ?? '?'}`
            : `已保存并关联至 ${displayName} 第 ${effectiveSetNumber ?? '?'} 组`;
        setSaveBanner(successMsg);
        showAlert(locale === 'en' ? 'Saved' : '已保存', successMsg);
      }
    } catch (error) {
      showAlert(
        locale === 'en' ? 'Backfill Failed' : '回填失败',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setSaving(false);
    }
  }, [
    db,
    displayName,
    effectiveSessionId,
    effectiveSetId,
    effectiveSetNumber,
    effectiveWorkoutExerciseId,
    embeddedInTab,
    invalidateLinkedSessionAiSummary,
    locale,
    persistAnalysisRecord,
    resolveExistingLinkedSetState,
    router,
    setId,
  ]);

  const handleOneTapApplyAndReturn = useCallback(async () => {
    const current = reportRef.current;
    if (!current || !effectiveSetId || saving) return;
    if (!db) {
      showAlert(
        locale === 'en' ? 'Cannot Apply' : '无法写入',
        locale === 'en'
          ? 'Database is not ready yet. Please try again shortly.'
          : '数据库尚未就绪，请稍后重试。',
      );
      return;
    }

    setSaving(true);
    try {
      const repsToApply = current.repCount > 0 ? current.repCount : (effectivePlannedReps ?? 1);
      const vbtRpe = current.suggestedRpe != null ? current.suggestedRpe : null;

      const activeState = useActiveWorkoutStore.getState();
      const isInActiveStore = Boolean(
        (effectiveSessionId && activeState.session?.id === effectiveSessionId) ||
          findWorkoutSet(effectiveSetId, effectiveWorkoutExerciseId),
      );
      const { existingNotes, existingAthleteRpe } = await resolveExistingLinkedSetState(
        effectiveSetId,
        effectiveWorkoutExerciseId,
      );

      const nextNotes = buildSetNotes(
        existingNotes,
        buildSetFormNoteSummary(current, repsToApply, locale),
      );

      // Always persist vbtSuggestedRpe independently; only prefill actualRpe when
      // the athlete has not already logged their own actualRpe on this set.
      const shouldPrefillEmptyActualRpe = existingAthleteRpe == null && vbtRpe != null;

      const setUpdates = {
        ...(typeof repsToApply === 'number' && Number.isFinite(repsToApply)
          ? { actualReps: repsToApply }
          : {}),
        ...(vbtRpe != null ? { vbtSuggestedRpe: vbtRpe } : {}),
        ...(shouldPrefillEmptyActualRpe ? { actualRpe: vbtRpe } : {}),
        notes: nextNotes,
      };

      if (isInActiveStore) {
        await activeState.updateSet(db, effectiveSetId, setUpdates);
      } else {
        await updateWorkoutSet(db, effectiveSetId, setUpdates);
      }

      await persistAnalysisRecord(existingAthleteRpe);
      await invalidateLinkedSessionAiSummary(effectiveSessionId);
      triggerHapticSuccess();

      if (!embeddedInTab) {
        if (typeof router.canGoBack === 'function' && router.canGoBack()) {
          router.back();
        } else if (effectiveSessionId) {
          router.replace(`/workout/${effectiveSessionId}` as Href);
        } else {
          router.back();
        }
      } else if (effectiveSessionId) {
        router.push(`/workout/${effectiveSessionId}` as Href);
      }
    } catch (error) {
      showAlert(
        locale === 'en' ? 'Apply Failed' : '写入失败',
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      setSaving(false);
    }
  }, [
    db,
    effectivePlannedReps,
    effectiveSessionId,
    effectiveSetId,
    effectiveWorkoutExerciseId,
    embeddedInTab,
    invalidateLinkedSessionAiSummary,
    locale,
    persistAnalysisRecord,
    resolveExistingLinkedSetState,
    router,
    saving,
  ]);

  const handlePrimaryAction = useCallback(() => {
    if (!reportRef.current) return;
    if (!db) {
      showAlert(
        locale === 'en' ? 'Cannot Save' : '无法保存',
        locale === 'en'
          ? 'Database is not ready yet. Please try again shortly.'
          : '数据库尚未就绪，请稍后重试。',
      );
      return;
    }
    if (hasLinkedSet) {
      setShowBackfillModal(true);
      return;
    }
    void (async () => {
      setSaving(true);
      try {
        const saved = await persistAnalysisRecord(null);
        if (saved) {
          const msg =
            locale === 'en'
              ? 'Analysis saved to VBT history.'
              : '本次分析已保存到测速记录。';
          setSaveBanner(msg);
          showAlert(locale === 'en' ? 'Saved' : '已保存', msg);
        }
      } catch (error) {
        showAlert(
          locale === 'en' ? 'Save Failed' : '保存失败',
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        setSaving(false);
      }
    })();
  }, [db, hasLinkedSet, locale, persistAnalysisRecord]);

  const handleSeekToTimeMs = useCallback((timestampMs: number, repNumber?: number | null) => {
    if (typeof repNumber === 'number') setSelectedRepNumber(repNumber);
    setJumpToTimeMs(Math.round(timestampMs));
  }, []);

  /* --------------------------------------------------------------- lifecycle */

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return undefined;
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') handleStopCamera(false);
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [handleStopCamera]);

  useEffect(() => () => {
    speakerRef.current?.cancel();
    speakerRef.current = null;
    handleStopCamera(false);
    abortRef.current?.abort();
    abortRef.current = null;
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
  }, [handleStopCamera]);

  const modeOptions = useMemo(
    () => [
      { value: 'video' as const, label: locale === 'en' ? 'Video Replay' : '视频回放分析' },
      { value: 'camera' as const, label: locale === 'en' ? 'Live Camera' : '实时摄像头' },
    ],
    [locale],
  );

  const liftOptions = useMemo(
    () => [
      { value: 'squat' as FormLiftFamily, label: locale === 'en' ? 'Squat' : '深蹲' },
      { value: 'bench' as FormLiftFamily, label: locale === 'en' ? 'Bench' : '卧推' },
      { value: 'deadlift' as FormLiftFamily, label: locale === 'en' ? 'Deadlift' : '硬拉' },
      { value: 'generic' as FormLiftFamily, label: locale === 'en' ? 'Generic' : '通用' },
    ],
    [locale],
  );

  /* --------------------------------------------------------------------- UI */

  if (Platform.OS !== 'web') {
    return (
      <SafeAreaView edges={['left', 'right']} style={styles.flex}>
        <View style={[styles.nativeWrap, { paddingTop: insets.top + spacing.lg }]}>
          <Card>
            <Text style={[styles.title, { color: colors.textPrimary }]}>
              {locale === 'en' ? 'Web Only' : '仅支持 Web 端'}
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary, marginTop: spacing.sm }]}>
              {locale === 'en'
                ? 'Bar path and VBT analysis relies on browser pose estimation and video decoding. Open this page in IronBase Web.'
                : '动作与 VBT 分析依赖浏览器的姿态识别与视频解码能力，请在 Web 版 IronBase 中打开本页面。'}
            </Text>
            <View style={{ marginTop: spacing.lg }}>
              <Button title={locale === 'en' ? 'Back' : '返回'} onPress={() => router.back()} />
            </View>
          </Card>
        </View>
      </SafeAreaView>
    );
  }

  const backfillNotePreview = report ? buildSetFormNoteSummary(report, report.repCount, locale) : '';

  const modeSwitchNode = (
    <SegmentedSlider
      options={modeOptions}
      value={mode}
      onChange={handleModeChange}
      testID="form-check-mode-switch"
    />
  );

  const compactStandaloneToolbar = !setId ? (
    <View
      style={[
        styles.compactToolbar,
        isCompact && styles.compactToolbarStacked,
        { borderColor: colors.border, backgroundColor: colors.surface },
      ]}
      testID="form-check-standalone-toolbar"
    >
      <View style={isCompact ? styles.liftSliderWrapCompact : styles.liftSliderWrap}>
        <SegmentedSlider
          options={liftOptions}
          value={liftFamily}
          onChange={handleSelectLiftFamily}
          testID="form-check-lift-switch"
        />
      </View>

      <View
        style={[
          styles.compactWeightWrap,
          isCompact && [
            styles.compactWeightWrapCompact,
            { borderTopColor: colors.borderLight },
          ],
        ]}
        testID={isCompact ? 'form-check-load-row-compact' : 'form-check-load-row-wide'}
      >
        {isCompact ? (
          <Text style={[styles.compactWeightLabel, { color: colors.textSecondary }]}>
            {locale === 'en' ? 'Load' : '本组负重'}
          </Text>
        ) : null}
        <View style={styles.compactWeightInputRow}>
          <TextInput
            value={weightInput}
            onChangeText={setWeightInput}
            placeholder={locale === 'en' ? 'Weight' : '重量'}
            placeholderTextColor={colors.textTertiary}
            keyboardType="decimal-pad"
            accessibilityLabel={locale === 'en' ? 'Training weight (kg)' : '训练重量 (kg)'}
            style={[
              styles.compactWeightInput,
              isCompact && styles.compactWeightInputMobile,
              weightInput.length > 0 && { fontWeight: '600' },
              {
                borderColor: colors.border,
                color: colors.textPrimary,
                backgroundColor: colors.surfaceMuted,
              },
            ]}
          />
          <Text style={[styles.compactWeightUnit, { color: colors.textSecondary }]}>kg</Text>
        </View>
      </View>
    </View>
  ) : null;

  const linkedDateLabel = linkedTarget
    ? linkedTarget.isActiveSession
      ? (locale === 'en' ? 'Live' : '进行中')
      : linkedTarget.sessionDate
    : '';
  const linkedWeightValue = linkedTarget?.weightKg ?? weightKg;
  const linkedWeightText = linkedWeightValue != null ? ` · ${linkedWeightValue} kg` : '';

  const setLinkerBarNode = (
    hasLinkedSet ? (
      <View
        style={[
          styles.linkerPill,
          styles.linkerPillActive,
          { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
        ]}
        testID="form-check-linked-pill"
      >
        <View style={styles.linkerLabelRow}>
          <LinkSvgIcon color={colors.primary} size={15} />
          <Text style={[styles.linkerPillActiveText, { color: colors.primary }]} numberOfLines={1}>
            {`${locale === 'en' ? 'Linked' : '已关联'} · ${
              linkedDateLabel ? `${linkedDateLabel} ` : ''
            }${displayName} ${
              locale === 'en'
                ? `Set ${effectiveSetNumber ?? '?'}`
                : `第 ${effectiveSetNumber ?? '?'} 组`
            }${linkedWeightText}`}
          </Text>
        </View>
        <View style={styles.linkerActionRow}>
          <Pressable
            onPress={() => setShowLinkerModal(true)}
            accessibilityRole="button"
            style={[
              styles.linkerChangeBtn,
              { backgroundColor: colors.surface, borderColor: colors.primaryBorder },
            ]}
          >
            <Text style={[styles.linkerChangeText, { color: colors.primary }]}>
              {locale === 'en' ? 'Change' : '更换'}
            </Text>
          </Pressable>
          {linkedTarget ? (
            <Pressable
              onPress={() => setLinkedTarget(null)}
              accessibilityRole="button"
              accessibilityLabel={locale === 'en' ? 'Clear linked set' : '取消关联'}
              style={[
                styles.linkerClearBtn,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <NavIcon name="close" size={14} color={colors.textSecondary} strokeWidth={1.75} />
            </Pressable>
          ) : null}
        </View>
      </View>
    ) : (
      <Pressable
        onPress={() => setShowLinkerModal(true)}
        accessibilityRole="button"
        testID="form-check-link-set-btn"
        style={[
          styles.linkerPill,
          { borderColor: colors.border, backgroundColor: colors.surface },
        ]}
      >
        <View style={styles.linkerLabelRow}>
          <LinkSvgIcon color={colors.textSecondary} size={15} />
          <Text style={[styles.linkerPillText, { color: colors.textSecondary }]} numberOfLines={1}>
            {locale === 'en'
              ? 'Link to a workout set (optional)'
              : '关联到某次训练的某一组（可选）'}
          </Text>
        </View>
        <Text style={[styles.linkerChevron, { color: colors.textTertiary }]}>›</Text>
      </Pressable>
    )
  );

  const exportExt = getTrajectoryExportExtension();
  const leftStudioColumn = (
    <View style={isDesktop ? styles.studioLeftCol : styles.mobileStackCol}>
      {modeSwitchNode}
      {compactStandaloneToolbar}
      {setLinkerBarNode}

      {saveBanner ? (
        <View
          style={[
            styles.saveBanner,
            { borderColor: colors.successBorder, backgroundColor: colors.successSoft },
          ]}
        >
          <Text style={[styles.saveBannerText, { color: colors.success }]} numberOfLines={2}>
            {saveBanner}
          </Text>
          <Pressable onPress={() => setSaveBanner(null)} hitSlop={8} accessibilityRole="button">
            <Text style={[styles.saveBannerDismiss, { color: colors.success }]}>✕</Text>
          </Pressable>
        </View>
      ) : null}

      <FormCanvasPlayer
        mode={mode}
        liftFamily={liftFamily}
        videoUrl={videoUrl}
        report={report}
        liveTelemetry={liveTelemetry}
        liveBarPath={liveBarPath}
        isAnalyzing={isAnalyzing}
        progress={isAnalyzing ? { percent: Math.round(progress * 100), stage: 'analyzing' } : null}
        cameraActive={cameraActive}
        cameraFacing={cameraFacing}
        voiceEnabled={voiceEnabled}
        calibrated={Boolean(calibration)}
        plateDiameterPx={platePx}
        selectedRepNumber={selectedRepNumber}
        jumpToTimeMs={jumpToTimeMs}
        locale={locale}
        videoRef={videoRef}
        trackingMode="barbell"
        barbellSeed={barbellSeed}
        awaitingPlateTap={awaitingPlateTap}
        onSelectVideoFile={handleSelectVideoFile}
        onSelectBarbellSeed={handleSelectBarbellSeed}
        onReselectPlate={handleReselectPlate}
        onStartCamera={() => { void handleStartCamera(); }}
        onStopCamera={() => { void handleStopCamera(true); }}
        onToggleCameraFacing={() => { void handleSwitchFacing(); }}
        onToggleVoice={() => setVoiceEnabled((prev) => !prev)}
        onSwitchToCamera={() => handleModeChange('camera')}
      />

      {cameraActive ? (
        <View style={styles.cameraRow}>
          <Button
            title={locale === 'en' ? 'Switch Camera' : '切换镜头'}
            onPress={() => void handleSwitchFacing()}
          />
          <Button
            title={
              voiceEnabled
                ? (locale === 'en' ? 'Voice Cues On' : '语音提示 开')
                : (locale === 'en' ? 'Voice Cues Off' : '语音提示 关')
            }
            onPress={() => setVoiceEnabled((prev) => !prev)}
          />
          <Button
            title={locale === 'en' ? 'Finish & Build Report' : '结束并生成报告'}
            onPress={() => handleStopCamera(true)}
          />
        </View>
      ) : null}

      {isAnalyzing ? (
        <Card>
          <Text style={[styles.progressLabel, { color: colors.textPrimary }]}>
            {locale === 'en'
              ? `Analyzing video frames… ${Math.round(progress * 100)}%`
              : `正在解析视频帧… ${Math.round(progress * 100)}%`}
          </Text>
          <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
            <View
              style={[
                styles.progressFill,
                { backgroundColor: colors.primary, width: `${Math.round(progress * 100)}%` },
              ]}
            />
          </View>
        </Card>
      ) : null}

      {analysisError ? (
        <View style={[styles.errorBanner, { borderColor: colors.danger, backgroundColor: colors.surface }]}>
          <Text style={[styles.errorText, { color: colors.danger }]}>{analysisError}</Text>
        </View>
      ) : null}

      {report && mode === 'video' && isTrajectoryVideoExportSupported() ? (
        <View style={styles.exportRow}>
          <Button
            title={
              exportingVideo
                ? (locale === 'en'
                    ? `Rendering trajectory clip… ${exportProgress}%`
                    : `正在合成轨迹视频… ${exportProgress}%`)
                : (locale === 'en'
                    ? `Export Trajectory Clip (.${exportExt})`
                    : `导出带轨迹短视频 (.${exportExt})`)
            }
            onPress={() => void handleExportTrajectoryVideo()}
            variant="secondary"
            size="md"
            disabled={exportingVideo || isAnalyzing}
            fullWidth
          />
        </View>
      ) : null}
    </View>
  );

  const oneTapReps = report ? (report.repCount > 0 ? report.repCount : (effectivePlannedReps ?? 1)) : 0;
  const oneTapRpe = report?.suggestedRpe ?? null;
  const liveLinkedStoreSet = effectiveSetId
    ? findWorkoutSet(effectiveSetId, effectiveWorkoutExerciseId)
    : null;
  const liveLoggedAthleteRpe =
    typeof liveLinkedStoreSet?.actualRpe === 'number' &&
    Number.isFinite(liveLinkedStoreSet.actualRpe)
      ? liveLinkedStoreSet.actualRpe
      : null;

  const oneTapApplyHeaderNode =
    Boolean(setId) && report ? (
      <Card
        testID="one-tap-apply-return-card"
        style={[
          styles.oneTapApplyCard,
          { borderColor: colors.primaryBorder, backgroundColor: colors.primarySoft },
        ]}
      >
        <View style={styles.oneTapApplyMeta}>
          <Text style={[styles.oneTapApplyKicker, { color: colors.primary }]}>
            {locale === 'en'
              ? `TARGET · ${displayName} SET #${effectiveSetNumber ?? 1}`
              : `当前目标 · ${displayName} 第 ${effectiveSetNumber ?? 1} 组`}
          </Text>
          <Text style={[styles.oneTapApplySummary, { color: colors.textSecondary }]}>
            {oneTapRpe != null
              ? liveLoggedAthleteRpe != null
                ? (locale === 'en'
                    ? `Writes ${oneTapReps} reps + VBT RPE ${formatRpeBadge(oneTapRpe)} (preserves your logged RPE ${formatRpeBadge(liveLoggedAthleteRpe)}) and returns.`
                    : `写入 ${oneTapReps} 次与 VBT RPE ${formatRpeBadge(oneTapRpe)}（保留你已填的 RPE ${formatRpeBadge(liveLoggedAthleteRpe)}），并返回训练。`)
                : (locale === 'en'
                    ? `Writes ${oneTapReps} reps + VBT RPE ${formatRpeBadge(oneTapRpe)} and returns to your active set.`
                    : `直接写入 ${oneTapReps} 次与 VBT 建议 RPE ${formatRpeBadge(oneTapRpe)}，并立即返回训练记录。`)
              : (locale === 'en'
                  ? `Writes ${oneTapReps} reps and returns to your active set.`
                  : `直接写入 ${oneTapReps} 次并立即返回训练记录。`)}
          </Text>
        </View>
        <Button
          testID="one-tap-apply-return-btn"
          title={
            saving
              ? (locale === 'en' ? 'Applying…' : '写入中…')
              : oneTapRpe != null
                ? (locale === 'en'
                    ? `Apply ${oneTapReps} Reps & VBT RPE ${formatRpeBadge(oneTapRpe)} + Return to Set`
                    : `一键填入 ${oneTapReps} 次 & VBT RPE ${formatRpeBadge(oneTapRpe)} 并返回`)
                : (locale === 'en'
                    ? `Apply ${oneTapReps} Reps + Return to Set`
                    : `一键填入 ${oneTapReps} 次并返回训练`)
          }
          onPress={() => void handleOneTapApplyAndReturn()}
          loading={saving}
          disabled={saving}
          fullWidth
        />
        <Button
          testID="open-backfill-customize-btn"
          title={locale === 'en' ? 'Adjust reps / RPE before saving…' : '手动微调次数与 RPE…'}
          variant="ghost"
          size="sm"
          onPress={() => setShowBackfillModal(true)}
          disabled={saving}
          fullWidth
        />
      </Card>
    ) : null;

  const rightStudioColumn = (
    <View style={isDesktop ? styles.studioRightCol : styles.mobileStackCol}>
      {oneTapApplyHeaderNode}
      {report ? (
        <FormReportSection
          report={report}
          keyframes={keyframes}
          selectedRepNumber={selectedRepNumber}
          locale={locale}
          aiFeedback={aiFeedback}
          aiLoading={aiLoading}
          aiError={aiError}
          aiConfigured={isAIConfigured()}
          sendKeyframes={sendKeyframes}
          onToggleSendKeyframes={setSendKeyframes}
          onRequestAiFeedback={() => void handleRequestAiFeedback()}
          onSelectRep={(rep) => {
            setSelectedRepNumber(rep.repNumber);
            setJumpToTimeMs(rep.startTimeMs);
          }}
          onSeekToTime={handleSeekToTimeMs}
        />
      ) : isDesktop ? (
        <Card>
          <Text style={[styles.readyTitle, { color: colors.textPrimary }]}>
            {locale === 'en' ? 'Analysis Workbench Ready' : '分析工作台已就绪'}
          </Text>
          <Text style={[styles.readySubtitle, { color: colors.textSecondary }]}>
            {locale === 'en'
              ? 'Select a lift video or start the live camera on the left to inspect bar path, velocity loss, depth check, and AI form feedback here.'
              : '在左侧选择训练视频并点选杠铃片中心，或开启实时摄像头；分析完成后将在此展示 VBT 速度、深度判定与 AI 技术点评。'}
          </Text>
        </Card>
      ) : null}

      <FormHistoryAndComparePanel
        liftFamily={liftFamily}
        refreshToken={historyRefreshToken}
        locale={locale}
      />
    </View>
  );

  const isRestDone = restRemainingSec === 0;
  const isRestingNow = restRemainingSec !== null && restRemainingSec > 0;
  const headerRestLabel = isRestingNow
    ? `${locale === 'en' ? 'Rest' : '休息'} ${formatRestClock(restRemainingSec)}`
    : isRestDone
      ? (locale === 'en' ? 'Rest Done' : '休息结束')
      : `${locale === 'en' ? 'Live' : '训练中'} ${formatRestClock(elapsedSeconds)}`;

  return (
    <GeminiBackdrop>
      <SafeAreaView edges={['left', 'right']} style={styles.flex}>
        <ScreenTransition>
          <ScrollView
            style={styles.flex}
            contentContainerStyle={[
              styles.content,
              { paddingTop: insets.top + spacing.md },
              isTablet && styles.contentTablet,
              isDesktop && styles.contentDesktop,
              embeddedInTab && !isDesktop && {
                paddingBottom: spacing.dockBottomInset + (hasActiveWorkout ? 64 : 0),
              },
            ]}
            keyboardShouldPersistTaps="handled"
          >
            <View style={styles.header}>
              {!(embeddedInTab && !setId) ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => router.back()}
                  style={[styles.backButton, { borderColor: colors.border, backgroundColor: colors.surface }]}
                >
                  <Text style={[styles.backLabel, { color: colors.textPrimary }]}>
                    {locale === 'en' ? '‹ Back' : '‹ 返回'}
                  </Text>
                </Pressable>
              ) : null}
              <View style={styles.headerTitles}>
                <Text style={[styles.title, { color: colors.textPrimary }]} numberOfLines={1}>
                  {embeddedInTab && !hasLinkedSet
                    ? (locale === 'en' ? 'VBT Form Check' : 'VBT 动作测速')
                    : `${displayName} · ${locale === 'en' ? 'VBT Form Check' : '动作测速'}`}
                </Text>
                <Text style={[styles.subtitle, { color: colors.textSecondary }]} numberOfLines={1}>
                  {hasLinkedSet
                    ? `${locale === 'en' ? `Set ${effectiveSetNumber ?? '?'}` : `第 ${effectiveSetNumber ?? '?'} 组`} · ${locale === 'en' ? 'VBT & Bar Path' : 'VBT 与轨迹'}`
                    : embeddedInTab
                      ? (locale === 'en' ? 'Velocity · Bar Path · AI Coach' : '杠铃速度 · 轨迹 · AI 教练')
                      : (locale === 'en' ? 'Standalone · VBT & Bar Path' : '独立分析 · VBT 与轨迹')}
                </Text>
              </View>
              {hasActiveWorkout ? (
                <Pressable
                  testID="form-check-rest-pill"
                  accessibilityRole="button"
                  onPress={() => {
                    if (embeddedInTab && activeWorkoutSessionId) {
                      router.push(`/workout/${activeWorkoutSessionId}` as Href);
                    } else if (!embeddedInTab) {
                      router.back();
                    }
                  }}
                  style={[
                    styles.headerRestPill,
                    {
                      borderColor: isRestDone
                        ? colors.successBorder
                        : colors.primaryBorder,
                      backgroundColor: isRestDone
                        ? colors.successSoft
                        : colors.primarySoft,
                    },
                  ]}
                >
                  <NavIcon
                    name="timer"
                    size={14}
                    color={isRestDone ? colors.success : colors.primary}
                    strokeWidth={1.75}
                  />
                  <Text
                    style={[
                      styles.headerRestText,
                      { color: isRestDone ? colors.success : colors.primary },
                    ]}
                    numberOfLines={1}
                  >
                    {headerRestLabel}
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowCalibModal(true)}
                style={[styles.calibPill, { borderColor: colors.border, backgroundColor: colors.surface }]}
              >
                <Text style={[styles.calibText, { color: colors.primary }]}>
                  {locale === 'en' ? `Plate ${platePx}px` : `标定片径 ${platePx}px`}
                </Text>
              </Pressable>
            </View>

            {isDesktop ? (
              <View style={styles.studioRow}>
                {leftStudioColumn}
                {rightStudioColumn}
              </View>
            ) : (
              <>
                {leftStudioColumn}
                {rightStudioColumn}
              </>
            )}
          </ScrollView>

          {(!embeddedInTab || Boolean(report)) ? (
            <View
              style={[
                styles.footer,
                {
                  paddingHorizontal: isDesktop ? spacing.xxl : isTablet ? spacing.xl : spacing.lg,
                  paddingBottom:
                    embeddedInTab && !isDesktop
                      ? Math.max(insets.bottom, spacing.md) + (hasActiveWorkout ? 142 : 84)
                      : Math.max(insets.bottom, spacing.md),
                  borderTopColor: colors.border,
                  backgroundColor: colors.surface,
                },
              ]}
            >
              <View style={isWideLayout ? styles.footerInnerWide : undefined}>
                <Button
                  title={
                    saving
                      ? (locale === 'en' ? 'Saving…' : '保存中…')
                      : hasLinkedSet
                        ? (locale === 'en'
                            ? `Save & Link to Set #${effectiveSetNumber ?? '?'}`
                            : `保存并关联到第 ${effectiveSetNumber ?? '?'} 组`)
                        : (locale === 'en' ? 'Save to VBT History' : '保存到测速记录')
                  }
                  disabled={!report || saving}
                  onPress={handlePrimaryAction}
                  fullWidth
                />
              </View>
            </View>
          ) : null}
        </ScreenTransition>

        <PlateCalibratorModal
          visible={showCalibModal}
          initialPlatePx={platePx}
          locale={locale}
          onClose={() => setShowCalibModal(false)}
          onApply={handleApplyCalibration}
          onClear={handleClearCalibration}
        />

        <BackfillConfirmModal
          visible={showBackfillModal}
          setLabel={
            effectiveSetNumber
              ? `${displayName} · ${locale === 'en' ? `Set ${effectiveSetNumber}` : `第 ${effectiveSetNumber} 组`}`
              : displayName
          }
          initialReps={report && report.repCount > 0 ? report.repCount : (effectivePlannedReps ?? 1)}
          suggestedRpe={report?.suggestedRpe ?? null}
          notePreview={backfillNotePreview}
          hasTargetSet={hasLinkedSet}
          saving={saving}
          locale={locale}
          onClose={() => setShowBackfillModal(false)}
          onConfirm={(payload) => {
            void handleConfirmBackfill(payload);
          }}
        />

        <WorkoutSetLinkerModal
          visible={showLinkerModal}
          isZh={locale === 'zh'}
          preferredLiftFamily={liftFamily}
          selectedSetId={effectiveSetId}
          onSelect={handleSelectLinkedTarget}
          onClear={linkedTarget ? () => setLinkedTarget(null) : undefined}
          onClose={() => setShowLinkerModal(false)}
        />
      </SafeAreaView>
    </GeminiBackdrop>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  nativeWrap: { flex: 1, justifyContent: 'center', padding: spacing.lg },
  content: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  contentTablet: {
    maxWidth: 760,
    paddingHorizontal: spacing.xl,
  },
  contentDesktop: {
    maxWidth: 1240,
    paddingHorizontal: spacing.xxl,
  },
  studioRow: {
    flexDirection: 'row',
    gap: spacing.lg,
    alignItems: 'flex-start',
  },
  studioLeftCol: {
    flex: 1.05,
    minWidth: 0,
    gap: spacing.md,
  },
  studioRightCol: {
    flex: 0.95,
    minWidth: 0,
    gap: spacing.md,
  },
  mobileStackCol: {
    gap: spacing.md,
  },
  header: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm },
  headerTitles: { flex: 1, minWidth: 160, gap: 2 },
  backButton: {
    minHeight: 44,
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  backLabel: { ...typography.body, fontWeight: '600' },
  title: { ...typography.title2, fontWeight: '700' },
  subtitle: { ...typography.caption },
  headerRestPill: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderWidth: 1,
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  headerRestText: {
    ...typography.caption,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  calibPill: {
    minHeight: 44,
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  calibText: { ...typography.caption, fontWeight: '600', fontVariant: ['tabular-nums'] },
  compactToolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  compactToolbarStacked: {
    flexDirection: 'column',
    flexWrap: 'nowrap',
    alignItems: 'stretch',
    gap: spacing.sm,
  },
  liftSliderWrap: {
    flex: 1,
    minWidth: 220,
  },
  liftSliderWrapCompact: {
    width: '100%',
  },
  compactWeightWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginLeft: 'auto',
  },
  compactWeightWrapCompact: {
    width: '100%',
    marginLeft: 0,
    justifyContent: 'space-between',
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  compactWeightLabel: {
    ...typography.footnote,
    fontWeight: '500',
  },
  compactWeightInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  compactWeightInput: {
    width: 92,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '400',
  },
  compactWeightInputMobile: {
    width: 108,
  },
  compactWeightUnit: {
    ...typography.caption,
    fontWeight: '500',
  },
  linkerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    minHeight: 44,
  },
  linkerPillActive: {
    borderWidth: 1,
  },
  linkerLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
    minWidth: 0,
  },
  linkerPillText: {
    ...typography.footnote,
    fontWeight: '500',
    flex: 1,
  },
  linkerPillActiveText: {
    ...typography.footnote,
    fontWeight: '600',
    flex: 1,
  },
  linkerChevron: {
    fontSize: 16,
    fontWeight: '500',
  },
  linkerActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  linkerChangeBtn: {
    minHeight: 44,
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  linkerChangeText: {
    ...typography.caption,
    fontWeight: '600',
  },
  linkerClearBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  oneTapApplyCard: {
    borderWidth: 1,
    gap: spacing.sm,
  },
  oneTapApplyMeta: {
    gap: spacing.xs,
  },
  oneTapApplyKicker: {
    ...typography.caption,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  oneTapApplySummary: {
    ...typography.footnote,
    lineHeight: 18,
  },
  saveBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  saveBannerText: {
    ...typography.footnote,
    fontWeight: '600',
    flex: 1,
  },
  saveBannerDismiss: {
    fontSize: 13,
    fontWeight: '600',
  },
  readyTitle: {
    ...typography.headline,
    fontWeight: '600',
  },
  readySubtitle: {
    ...typography.footnote,
    lineHeight: 20,
    marginTop: spacing.xs,
  },
  cameraRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  exportRow: { marginBottom: spacing.xs },
  progressLabel: { ...typography.body, fontWeight: '600' },
  progressTrack: { height: 6, borderRadius: radius.xs, marginTop: spacing.sm, overflow: 'hidden' },
  progressFill: { height: 6, borderRadius: radius.xs },
  errorBanner: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  errorText: { ...typography.caption },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  footerInnerWide: {
    maxWidth: 480,
    width: '100%',
    alignSelf: 'center',
  },
});
