import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Card, GeminiBackdrop, SafeAreaView, ScreenTransition, SegmentedSlider } from '@/src/components/ui';
import { useDatabase } from '@/src/hooks/useDatabase';
import { useResponsiveLayout } from '@/src/hooks/useResponsiveLayout';
import { showAlert } from '@/src/lib/alert';
import { saveSetFormAnalysis, updateSetFormAnalysisAiFeedback } from '@/src/repositories/formAnalysisRepository';
import { updateWorkoutSet } from '@/src/repositories/workoutRepository';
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

const LIFT_OPTIONS: ReadonlyArray<{ value: FormLiftFamily; label: string }> = [
  { value: 'squat', label: '深蹲' },
  { value: 'bench', label: '卧推' },
  { value: 'deadlift', label: '硬拉' },
  { value: 'generic', label: '通用' },
];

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
}: {
  embeddedInTab?: boolean;
} = {}) {
  const { i18n } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const db = useDatabase();
  const { isDesktop, isTablet } = useResponsiveLayout();
  const isWideLayout = isDesktop || isTablet;
  const hasActiveWorkout = useActiveWorkoutStore((s) => Boolean(s.isActive && s.session && !s.session.endedAt));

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
  const [report, setReport] = useState<FormAnalysisReport | null>(null);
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
            setAnalysisError('姿态识别连续失败，已停止摄像头。请检查摄像头权限或刷新页面后重试。');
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
      setAnalysisError('视频元素尚未就绪，请稍后重试。');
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
    });

    setSavedAnalysisId(saved.id);
    savedIdRef.current = saved.id;
    setHistoryRefreshToken((n) => n + 1);
    return saved;
  }, [db, effectiveExerciseId, effectiveNameEn, effectiveNameZh, effectiveSessionId, effectiveSetId, weightKg]);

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
      setAiError('AI 教练尚未配置，无法生成点评。');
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
      showAlert('无法回填', '数据库尚未就绪，请稍后重试。');
      return;
    }

    setSaving(true);
    try {
      const appliedRpe = applyRpe && current.suggestedRpe != null ? current.suggestedRpe : null;

      if (effectiveSetId) {
        const activeState = useActiveWorkoutStore.getState();
        const isInActiveStore = Boolean(
          (effectiveSessionId && activeState.session?.id === effectiveSessionId) ||
            findWorkoutSet(effectiveSetId, effectiveWorkoutExerciseId),
        );
        const storeSet = findWorkoutSet(effectiveSetId, effectiveWorkoutExerciseId);
        let existingNotes = storeSet?.notes ?? linkedTarget?.existingNotes ?? undefined;
        if (existingNotes === undefined) {
          const row = await db.getFirstAsync<{ notes: string | null }>(
            'SELECT notes FROM workout_sets WHERE id = ? LIMIT 1',
            [effectiveSetId],
          );
          existingNotes = row?.notes ?? undefined;
        }

        const nextNotes = buildSetNotes(
          existingNotes,
          buildSetFormNoteSummary(current, reps, locale),
        );

        const setUpdates = {
          ...(typeof reps === 'number' && Number.isFinite(reps) ? { actualReps: reps } : {}),
          ...(appliedRpe != null ? { actualRpe: appliedRpe } : {}),
          notes: nextNotes,
        };

        if (isInActiveStore) {
          await activeState.updateSet(db, effectiveSetId, setUpdates);
        } else {
          await updateWorkoutSet(db, effectiveSetId, setUpdates);
        }
      }

      await persistAnalysisRecord(appliedRpe);
      setShowBackfillModal(false);

      if (!embeddedInTab && Boolean(setId)) {
        showAlert('已回填', `第 ${effectiveSetNumber ?? 1} 组已更新，分析记录已同步到云端。`);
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
      showAlert('回填失败', error instanceof Error ? error.message : String(error));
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
    linkedTarget?.existingNotes,
    locale,
    persistAnalysisRecord,
    router,
    setId,
  ]);

  const handlePrimaryAction = useCallback(() => {
    if (!reportRef.current) return;
    if (!db) {
      showAlert('无法保存', '数据库尚未就绪，请稍后重试。');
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
              ? 'Analysis saved to cloud trend history.'
              : '本次分析已写入云端趋势记录。';
          setSaveBanner(msg);
          showAlert(locale === 'en' ? 'Saved' : '已保存', msg);
        }
      } catch (error) {
        showAlert('保存失败', error instanceof Error ? error.message : String(error));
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

  /* --------------------------------------------------------------------- UI */

  if (Platform.OS !== 'web') {
    return (
      <SafeAreaView>
        <View style={styles.nativeWrap}>
          <Card>
            <Text style={[styles.title, { color: colors.textPrimary }]}>仅支持 Web 端</Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary, marginTop: spacing.sm }]}>
              动作与 VBT 分析依赖浏览器的姿态识别与视频解码能力，请在 Web 版 IronBase 中打开本页面。
            </Text>
            <View style={{ marginTop: spacing.lg }}>
              <Button title="返回" onPress={() => router.back()} />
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
        { borderColor: colors.border, backgroundColor: colors.surface },
      ]}
      testID="form-check-standalone-toolbar"
    >
      <View style={styles.compactChipRow}>
        {LIFT_OPTIONS.map((option) => {
          const active = option.value === liftFamily;
          return (
            <Pressable
              key={option.value}
              onPress={() => handleSelectLiftFamily(option.value)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.compactChip,
                {
                  borderColor: active ? colors.primary : colors.border,
                  backgroundColor: active ? colors.primary : 'transparent',
                },
              ]}
            >
              <Text style={[styles.compactChipLabel, { color: active ? colors.primaryText : colors.textPrimary }]}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.compactWeightWrap}>
        <TextInput
          value={weightInput}
          onChangeText={setWeightInput}
          placeholder={locale === 'en' ? 'Weight' : '重量'}
          placeholderTextColor={colors.textTertiary}
          keyboardType="decimal-pad"
          accessibilityLabel={locale === 'en' ? 'Training weight (kg)' : '训练重量 (kg)'}
          style={[
            styles.compactWeightInput,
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
        <Text style={[styles.linkerPillActiveText, { color: colors.primary }]} numberOfLines={1}>
          {`🔗 ${locale === 'en' ? 'Linked' : '已关联'} · ${
            linkedDateLabel ? `${linkedDateLabel} ` : ''
          }${displayName} ${
            locale === 'en'
              ? `Set ${effectiveSetNumber ?? '?'}`
              : `第 ${effectiveSetNumber ?? '?'} 组`
          }${linkedWeightText}`}
        </Text>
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
              <Text style={[styles.linkerClearText, { color: colors.textSecondary }]}>×</Text>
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
        <Text style={[styles.linkerPillText, { color: colors.textSecondary }]} numberOfLines={1}>
          {locale === 'en'
            ? '🔗 Link to a workout set (optional)'
            : '🔗 关联到某次训练的某一组（可选）'}
        </Text>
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
          <Button title="切换镜头" onPress={() => void handleSwitchFacing()} />
          <Button
            title={voiceEnabled ? '语音提示 开' : '语音提示 关'}
            onPress={() => setVoiceEnabled((prev) => !prev)}
          />
          <Button title="结束并生成报告" onPress={() => handleStopCamera(true)} />
        </View>
      ) : null}

      {isAnalyzing ? (
        <Card>
          <Text style={[styles.progressLabel, { color: colors.textPrimary }]}>
            正在解析视频帧… {Math.round(progress * 100)}%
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
                ? `正在合成轨迹视频… ${exportProgress}%`
                : `⬇ 导出带轨迹短视频 (.${exportExt})`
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

  const rightStudioColumn = (
    <View style={isDesktop ? styles.studioRightCol : styles.mobileStackCol}>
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

  return (
    <GeminiBackdrop>
      <SafeAreaView style={styles.flex}>
        <ScreenTransition>
          <ScrollView
            style={styles.flex}
            contentContainerStyle={[
              styles.content,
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
                    : `${displayName} · ${locale === 'en' ? 'Form Check' : '动作分析'}`}
                </Text>
                <Text style={[styles.subtitle, { color: colors.textSecondary }]} numberOfLines={1}>
                  {hasLinkedSet
                    ? `${locale === 'en' ? `Set ${effectiveSetNumber ?? '?'}` : `第 ${effectiveSetNumber ?? '?'} 组`} · ${locale === 'en' ? 'VBT & Bar Path' : 'VBT 与轨迹'}`
                    : embeddedInTab
                      ? (locale === 'en' ? 'Velocity · Bar Path · AI Coach' : '杠铃速度 · 轨迹 · AI 教练')
                      : (locale === 'en' ? 'Standalone · VBT & Bar Path' : '独立分析 · VBT 与轨迹')}
                </Text>
              </View>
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
                        : (locale === 'en' ? 'Save to Cloud Trends' : '保存到云端趋势记录')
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
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headerTitles: { flex: 1, gap: 2 },
  backButton: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  backLabel: { ...typography.body, fontWeight: '600' },
  title: { ...typography.title, fontWeight: '700' },
  subtitle: { ...typography.caption },
  calibPill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  calibText: { ...typography.caption, fontWeight: '500' },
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
  compactChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.xs + 2,
  },
  compactChip: {
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
  },
  compactChipLabel: { ...typography.caption, fontWeight: '500' },
  compactWeightWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginLeft: 'auto',
  },
  compactWeightInput: {
    width: 92,
    minHeight: 36,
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
    paddingVertical: spacing.sm,
    minHeight: 44,
  },
  linkerPillActive: {
    borderWidth: 1,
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
    gap: spacing.xs,
  },
  linkerChangeBtn: {
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs,
  },
  linkerChangeText: {
    ...typography.caption,
    fontWeight: '500',
  },
  linkerClearBtn: {
    width: 24,
    height: 24,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  linkerClearText: {
    fontSize: 14,
    lineHeight: 16,
    fontWeight: '500',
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
