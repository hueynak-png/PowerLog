import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { radius } from '@/src/theme/radius';

import { drawFormOverlay } from '@/src/services/formAnalysis/overlayRenderer.web';
import type {
  OverlayDrawOptions,
  OverlayStickingPoint,
} from '@/src/services/formAnalysis/overlayRenderer.web';
import { findFrameJointsAtTime } from '@/src/services/formAnalysis/videoPipeline.web';
import type {
  BarPathPoint,
  BarbellSeedPoint,
  FormAnalysisReport,
  FormLiftFamily,
  LiveFrameTelemetry,
  TrackingMode,
} from '@/src/services/formAnalysis/types';

const STAGE_BG = '#060910';
const INK = '#F8FAFC';
const INK_MUTED = '#94A3B8';
const INK_DIM = '#64748B';
const ACCENT = '#60A5FA';
const DANGER = '#FB7185';
const WARNING = '#FBBF24';
const EMERALD = '#22C55E';
const HAIRLINE = 'rgba(255,255,255,0.09)';
const PANEL = 'rgba(8,12,20,0.78)';

const PLAYBACK_RATES = [0.25, 0.5, 1] as const;

const PHASE_LABELS: Record<string, { zh: string; en: string }> = {
  IDLE: { zh: '待机', en: 'Idle' },
  ECCENTRIC: { zh: '离心', en: 'Eccentric' },
  BOTTOM: { zh: '底部', en: 'Bottom' },
  CONCENTRIC: { zh: '向心', en: 'Concentric' },
  LOCKOUT: { zh: '锁定', en: 'Lockout' },
};

const STAGE_LABELS: Record<string, { zh: string; en: string }> = {
  loading_model: { zh: '加载姿态模型', en: 'Loading pose model' },
  analyzing: { zh: '逐帧姿态估计', en: 'Running pose estimation' },
  capturing_keyframes: { zh: '抓取关键帧', en: 'Capturing keyframes' },
};

export interface FormCanvasPlayerProps {
  mode: 'video' | 'camera';
  liftFamily: FormLiftFamily;
  videoUrl: string | null;
  report: FormAnalysisReport | null;
  liveTelemetry: LiveFrameTelemetry | null;
  liveBarPath: BarPathPoint[];
  isAnalyzing: boolean;
  progress: { percent: number; stage: string } | null;
  cameraActive: boolean;
  cameraFacing: 'environment' | 'user';
  voiceEnabled: boolean;
  calibrated: boolean;
  plateDiameterPx?: number;
  selectedRepNumber: number | null;
  jumpToTimeMs: number | null;
  locale: 'zh' | 'en';
  videoRef: React.MutableRefObject<HTMLVideoElement | null>;
  trackingMode?: TrackingMode;
  barbellSeed?: BarbellSeedPoint | null;
  awaitingPlateTap?: boolean;
  onSelectBarbellSeed?: (seed: BarbellSeedPoint) => void;
  onReselectPlate?: () => void;
  onSelectVideoFile: (file: File) => void;
  onStartCamera: () => void;
  onStopCamera: () => void;
  onToggleCameraFacing: () => void;
  onToggleVoice: () => void;
  onSwitchToCamera: () => void;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function clampPercent(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Exact inverse of `object-fit: contain` for a video rendered inside `rect`.
 * Returns video-pixel coordinates, or null when the click lands on letterbox bars.
 */
function clientPointToVideoPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  videoWidth: number,
  videoHeight: number,
): { x: number; y: number } | null {
  if (
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY) ||
    !(rect.width > 0) ||
    !(rect.height > 0) ||
    !(videoWidth > 0) ||
    !(videoHeight > 0)
  ) {
    return null;
  }

  const scale = Math.min(rect.width / videoWidth, rect.height / videoHeight);
  if (!(scale > 0) || !Number.isFinite(scale)) {
    return null;
  }

  const contentW = videoWidth * scale;
  const contentH = videoHeight * scale;
  const offsetX = (rect.width - contentW) / 2;
  const offsetY = (rect.height - contentH) / 2;

  const localX = clientX - rect.left;
  const localY = clientY - rect.top;

  if (
    localX < offsetX ||
    localX > offsetX + contentW ||
    localY < offsetY ||
    localY > offsetY + contentH
  ) {
    return null;
  }

  return {
    x: clamp((localX - offsetX) / scale, 0, videoWidth),
    y: clamp((localY - offsetY) / scale, 0, videoHeight),
  };
}

function formatTimecode(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalTenths = Math.floor(safe / 100);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function resolvePhaseLabel(phase: string | undefined, zh: boolean): string {
  if (!phase) {
    return zh ? '待机' : 'Idle';
  }
  const entry = PHASE_LABELS[phase];
  if (!entry) {
    return phase;
  }
  return zh ? entry.zh : entry.en;
}

function resolveStageLabel(stage: string | undefined, zh: boolean): string {
  if (!stage) {
    return zh ? '准备中' : 'Preparing';
  }
  const entry = STAGE_LABELS[stage];
  if (!entry) {
    return stage;
  }
  return zh ? entry.zh : entry.en;
}

const videoStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'contain',
  backgroundColor: STAGE_BG,
  display: 'block',
};

const canvasStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  pointerEvents: 'none',
  display: 'block',
};

const hiddenInputStyle: React.CSSProperties = {
  display: 'none',
};

const scrubberStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 120,
  height: 20,
  marginRight: 10,
  accentColor: ACCENT,
  cursor: 'pointer',
  background: 'transparent',
};

const checkboxLabelStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  minHeight: 44,
  gap: 6,
  marginRight: 10,
  cursor: 'pointer',
};

const checkboxStyle: React.CSSProperties = {
  width: 14,
  height: 14,
  margin: 0,
  accentColor: ACCENT,
  cursor: 'pointer',
};

const checkboxTextStyle: React.CSSProperties = {
  color: '#CBD5E1',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: 0.2,
};

export function FormCanvasPlayer({
  mode,
  liftFamily,
  videoUrl,
  report,
  liveTelemetry,
  liveBarPath,
  isAnalyzing,
  progress,
  cameraActive,
  cameraFacing,
  voiceEnabled,
  calibrated,
  plateDiameterPx,
  selectedRepNumber,
  jumpToTimeMs,
  locale,
  videoRef,
  trackingMode,
  barbellSeed,
  awaitingPlateTap,
  onSelectBarbellSeed,
  onReselectPlate,
  onSelectVideoFile,
  onStartCamera,
  onStopCamera,
  onToggleCameraFacing,
  onToggleVoice,
  onSwitchToCamera,
}: FormCanvasPlayerProps): React.ReactElement {
  const zh = locale === 'zh';

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingJumpRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(0);
  const aspectSyncedRef = useRef(false);
  const primedUrlRef = useRef<string | null>(null);
  const primingRef = useRef(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [showPath, setShowPath] = useState(true);
  const [showAngles, setShowAngles] = useState(true);
  const [videoAspect, setVideoAspect] = useState<number>(16 / 10);
  const [frameReady, setFrameReady] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);

  const effectiveTrackingMode: TrackingMode | undefined =
    report?.trackingMode ?? trackingMode;

  // Bench press / generic lifts never expose an Angles toggle.
  const hideAnglesToggle = liftFamily === 'bench' || liftFamily === 'generic';

  // Sticking-point markers (one ring + label per rep) drawn on the bar path.
  const stickingPoints = useMemo<OverlayStickingPoint[]>(() => {
    const isFiniteNumber = (value: unknown): value is number =>
      typeof value === 'number' && Number.isFinite(value);

    const points: OverlayStickingPoint[] = [];
    for (const rep of report?.reps ?? []) {
      const {
        stickingPointTimeMs,
        stickingPointX,
        stickingPointY,
        stickingPointHeightPct,
        stickingPointVelocityDropPct,
      } = rep;
      if (
        isFiniteNumber(stickingPointTimeMs) &&
        isFiniteNumber(stickingPointX) &&
        isFiniteNumber(stickingPointY) &&
        isFiniteNumber(stickingPointHeightPct) &&
        isFiniteNumber(stickingPointVelocityDropPct)
      ) {
        points.push({
          repNumber: rep.repNumber,
          timestampMs: stickingPointTimeMs,
          x: stickingPointX,
          y: stickingPointY,
          heightPct: stickingPointHeightPct,
          velocityDropPct: stickingPointVelocityDropPct,
        });
      }
    }
    return points;
  }, [report?.reps]);

  const overlayOptions = useMemo<OverlayDrawOptions>(
    () => ({
      liftFamily,
      showSkeleton: true,
      showPath,
      showAngles: hideAnglesToggle ? false : showAngles,
      calibrated,
      plateDiameterPx,
      compact: false,
      locale,
      trackingMode: report?.trackingMode ?? trackingMode,
      seedPoint: barbellSeed ?? null,
      stickingPoints,
    }),
    [
      liftFamily,
      showPath,
      showAngles,
      hideAnglesToggle,
      calibrated,
      plateDiameterPx,
      locale,
      report?.trackingMode,
      trackingMode,
      barbellSeed,
      stickingPoints,
    ],
  );

  const syncVideoAspect = useCallback(
    (video: HTMLVideoElement | null, force: boolean = false): void => {
      if (!video) {
        return;
      }
      if (!force && aspectSyncedRef.current) {
        return;
      }
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        const nextAspect = clamp(
          video.videoWidth / video.videoHeight,
          0.56,
          1.85,
        );
        setVideoAspect(nextAspect);
        aspectSyncedRef.current = true;
      }
    },
    [],
  );

  const paint = useCallback((): void => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.round(rect.width));
    const cssHeight = Math.max(1, Math.round(rect.height));

    const dpr =
      typeof window !== 'undefined' && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));

    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const video = videoRef.current;
    const videoWidth =
      video && video.videoWidth > 0 ? video.videoWidth : cssWidth;
    const videoHeight =
      video && video.videoHeight > 0 ? video.videoHeight : cssHeight;

    if (mode === 'camera') {
      const telemetry = liveTelemetry;
      const current = telemetry
        ? {
            joints: telemetry.joints,
            phase: telemetry.phase,
            primaryAngleDeg: telemetry.primaryAngleDeg,
            secondaryMetric: telemetry.secondaryMetric,
            repNumber: telemetry.repCount,
          }
        : null;

      drawFormOverlay(
        ctx,
        videoWidth,
        videoHeight,
        cssWidth,
        cssHeight,
        current,
        liveBarPath,
        telemetry ? telemetry.timestampMs : 0,
        overlayOptions,
      );
      return;
    }

    const timeMs = video ? Math.max(0, video.currentTime * 1000) : 0;
    const frame = report ? findFrameJointsAtTime(report, timeMs) : null;
    const current = frame
      ? {
          joints: frame.joints,
          phase: frame.phase,
          primaryAngleDeg: frame.primaryAngleDeg,
          secondaryMetric: frame.secondaryMetric,
          repNumber: frame.repNumber,
        }
      : null;

    drawFormOverlay(
      ctx,
      videoWidth,
      videoHeight,
      cssWidth,
      cssHeight,
      current,
      report ? report.barPath : [],
      timeMs,
      overlayOptions,
    );
  }, [mode, videoRef, report, liveTelemetry, liveBarPath, overlayOptions]);

  const paintRef = useRef<() => void>(paint);
  useEffect(() => {
    paintRef.current = paint;
  }, [paint]);

  const primeFirstFrame = useCallback(
    (video: HTMLVideoElement, sourceUrl: string): void => {
      if (
        !sourceUrl ||
        primedUrlRef.current === sourceUrl ||
        !awaitingPlateTap
      ) {
        return;
      }

      primedUrlRef.current = sourceUrl;
      primingRef.current = true;

      video.muted = true;
      video.playsInline = true;

      const targetSec =
        Number.isFinite(video.duration) && video.duration > 0.5
          ? Math.min(0.25, video.duration * 0.05)
          : 0.1;

      const finalize = (): void => {
        if (videoRef.current !== video || !primingRef.current) {
          return;
        }
        try {
          video.pause();
        } catch {
          // Ignore pause failures.
        }
        if (video.currentTime < 0.05) {
          try {
            video.currentTime = targetSec;
          } catch {
            // Seeking may fail before frames are decodable; ignore.
          }
        }
        primingRef.current = false;
        setFrameReady(true);
        paint();
      };

      const scheduleFinalize = (): void => {
        let settled = false;
        const run = (): void => {
          if (settled) {
            return;
          }
          settled = true;
          finalize();
        };

        if (typeof requestAnimationFrame === 'function') {
          const timeoutId = setTimeout(run, 60);
          requestAnimationFrame(() => {
            clearTimeout(timeoutId);
            run();
          });
        } else {
          setTimeout(run, 60);
        }
      };

      const handlePrimeFailure = (): void => {
        primingRef.current = false;
        try {
          video.currentTime = targetSec;
        } catch {
          // Seeking may fail before frames are decodable; ignore.
        }
        if (video.readyState >= 2) {
          setFrameReady(true);
        }
      };

      try {
        const result = video.play();
        if (result && typeof result.then === 'function') {
          result.then(scheduleFinalize).catch(handlePrimeFailure);
        } else {
          scheduleFinalize();
        }
      } catch {
        handlePrimeFailure();
      }
    },
    [awaitingPlateTap, videoRef, paint],
  );

  const applyJump = useCallback(
    (timeMs: number): void => {
      const video = videoRef.current;
      if (!video) {
        return;
      }
      try {
        video.currentTime = Math.max(0, timeMs / 1000);
      } catch {
        // Seeking may fail before metadata is available; ignore.
      }
      try {
        const result = video.play();
        if (result && typeof result.then === 'function') {
          result.catch(() => {
            // Autoplay may be blocked; ignore.
          });
        }
      } catch {
        // Ignore playback failures.
      }
    },
    [videoRef],
  );

  // Reset playback state whenever the source clip changes.
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTimeMs(0);
    setDurationMs(0);
    lastTimeRef.current = 0;
    setFrameReady(false);
    setVideoError(null);
    primedUrlRef.current = null;
    primingRef.current = false;
  }, [videoUrl]);

  // Reset intrinsic aspect ratio whenever the source or mode changes.
  useEffect(() => {
    setVideoAspect(16 / 10);
    aspectSyncedRef.current = false;
  }, [videoUrl, mode]);

  // Keep the element's playback rate in sync with the speed pills.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    try {
      video.defaultPlaybackRate = playbackRate;
      video.playbackRate = playbackRate;
    } catch {
      // Ignore rate assignment failures.
    }
  }, [playbackRate, videoUrl, mode, videoRef]);

  // Seek + play when the parent requests a specific rep timestamp.
  useEffect(() => {
    if (mode !== 'video') {
      return;
    }
    if (jumpToTimeMs === null || !Number.isFinite(jumpToTimeMs)) {
      return;
    }

    const video = videoRef.current;
    if (!video || video.readyState < 1) {
      pendingJumpRef.current = jumpToTimeMs;
      return;
    }

    pendingJumpRef.current = null;
    applyJump(jumpToTimeMs);
  }, [jumpToTimeMs, mode, videoRef, applyJump]);

  // Camera mode: repaint whenever new telemetry or bar-path samples arrive.
  useEffect(() => {
    if (mode !== 'camera') {
      return;
    }
    paint();
  }, [mode, paint, liveTelemetry, liveBarPath]);

  // Video mode: repaint when the report, source, or plate-seed state changes.
  useEffect(() => {
    if (mode !== 'video') {
      return;
    }
    paint();
  }, [mode, paint, videoUrl, barbellSeed, trackingMode, awaitingPlateTap]);

  // Video mode: 60fps sync loop while the clip is playing.
  useEffect(() => {
    if (mode !== 'video' || !videoUrl || !isPlaying) {
      return;
    }

    let rafId = 0;

    const tick = (): void => {
      const video = videoRef.current;
      paint();

      if (!video) {
        return;
      }

      if (video.paused || video.ended) {
        setIsPlaying(false);
        return;
      }

      const timeMs = video.currentTime * 1000;
      if (Math.abs(timeMs - lastTimeRef.current) >= 60) {
        lastTimeRef.current = timeMs;
        setCurrentTimeMs(timeMs);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [mode, videoUrl, isPlaying, paint, videoRef]);

  // Keep the overlay aligned with layout changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => {
      paintRef.current();
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [mode, videoUrl]);

  const togglePlay = useCallback((): void => {
    const video = videoRef.current;
    if (!video) {
      return;
    }

    const wasPriming = primingRef.current;
    primingRef.current = false;

    if (wasPriming) {
      try {
        if (video.paused || video.ended) {
          const result = video.play();
          if (result && typeof result.then === 'function') {
            result.catch(() => {
              // Autoplay may be blocked; ignore.
            });
          }
        }
      } catch {
        // Ignore playback failures.
      }
      setIsPlaying(true);
      return;
    }

    if (video.paused || video.ended) {
      try {
        const result = video.play();
        if (result && typeof result.then === 'function') {
          result.catch(() => {
            // Autoplay may be blocked; ignore.
          });
        }
      } catch {
        // Ignore playback failures.
      }
      return;
    }
    try {
      video.pause();
    } catch {
      // Ignore pause failures.
    }
  }, [videoRef]);

  const handleSelectRate = useCallback(
    (rate: number): void => {
      setPlaybackRate(rate);
      const video = videoRef.current;
      if (!video) {
        return;
      }
      try {
        video.defaultPlaybackRate = rate;
        video.playbackRate = rate;
      } catch {
        // Ignore rate assignment failures.
      }
    },
    [videoRef],
  );

  const handleScrub = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      const nextMs = Number(event.target.value);
      if (!Number.isFinite(nextMs)) {
        return;
      }

      const wasPriming = primingRef.current;
      primingRef.current = false;

      setCurrentTimeMs(nextMs);
      lastTimeRef.current = nextMs;

      const video = videoRef.current;
      if (video) {
        if (wasPriming) {
          try {
            video.pause();
          } catch {
            // Ignore pause failures.
          }
        }
        try {
          video.currentTime = Math.max(0, nextMs / 1000);
        } catch {
          // Ignore seeks before metadata is ready.
        }
      }
      paint();
    },
    [videoRef, paint],
  );

  const handleTimeUpdate = useCallback((): void => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const timeMs = Math.max(0, video.currentTime * 1000);
    lastTimeRef.current = timeMs;
    setCurrentTimeMs(timeMs);
    if (video.readyState >= 2) {
      setFrameReady(true);
    }
  }, [videoRef]);

  const handleDurationChange = useCallback((): void => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const next = Number.isFinite(video.duration) ? video.duration * 1000 : 0;
    setDurationMs(next);
  }, [videoRef]);

  const handleLoadedMetadata = useCallback((): void => {
    const video = videoRef.current;
    if (video) {
      syncVideoAspect(video, true);
      const next = Number.isFinite(video.duration) ? video.duration * 1000 : 0;
      setDurationMs(next);
      try {
        video.defaultPlaybackRate = playbackRate;
        video.playbackRate = playbackRate;
      } catch {
        // Ignore rate assignment failures.
      }

      if (videoUrl) {
        primeFirstFrame(video, videoUrl);
        if (video.readyState >= 2) {
          setFrameReady(true);
        }
      }
    }

    const pending = pendingJumpRef.current;
    if (pending !== null) {
      pendingJumpRef.current = null;
      applyJump(pending);
    }

    paint();
  }, [
    videoRef,
    syncVideoAspect,
    playbackRate,
    videoUrl,
    primeFirstFrame,
    applyJump,
    paint,
  ]);

  const handleLoadedData = useCallback((): void => {
    const video = videoRef.current;
    syncVideoAspect(video, false);
    setFrameReady(true);
    if (
      video &&
      awaitingPlateTap &&
      !primingRef.current &&
      video.currentTime < 0.05 &&
      Number.isFinite(video.duration) &&
      video.duration > 0.5
    ) {
      try {
        video.currentTime = Math.min(0.25, video.duration * 0.05);
      } catch {
        // Seeking may fail before frames are decodable; ignore.
      }
    }
    paint();
  }, [videoRef, syncVideoAspect, paint, awaitingPlateTap]);

  const handleCanPlay = useCallback((): void => {
    const video = videoRef.current;
    syncVideoAspect(video, false);
    setFrameReady(true);
    if (
      video &&
      awaitingPlateTap &&
      !primingRef.current &&
      video.currentTime < 0.05 &&
      Number.isFinite(video.duration) &&
      video.duration > 0.5
    ) {
      try {
        video.currentTime = Math.min(0.25, video.duration * 0.05);
      } catch {
        // Seeking may fail before frames are decodable; ignore.
      }
    }
    paint();
  }, [videoRef, syncVideoAspect, paint, awaitingPlateTap]);

  const handleSeeked = useCallback((): void => {
    const video = videoRef.current;
    if (video) {
      const timeMs = Math.max(0, video.currentTime * 1000);
      lastTimeRef.current = timeMs;
      setCurrentTimeMs(timeMs);
      if (video.readyState >= 2) {
        setFrameReady(true);
      }
    }
    paint();
  }, [videoRef, paint]);

  const handlePlay = useCallback((): void => {
    if (primingRef.current) {
      return;
    }
    setIsPlaying(true);
  }, []);

  const handlePause = useCallback((): void => {
    setIsPlaying(false);
  }, []);

  const handleEnded = useCallback((): void => {
    setIsPlaying(false);
    paint();
  }, [paint]);

  const handleVideoError = useCallback((): void => {
    setVideoError(
      zh
        ? '当前视频编码暂不支持解码，请换一段 MP4/MOV 视频或重新导出后重试。'
        : 'This video codec could not be decoded by the browser. Please try another MP4/MOV clip.',
    );
  }, [zh]);

  const handleCanvasPlateTap = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>): void => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (
        !video ||
        !canvas ||
        !(video.videoWidth > 0) ||
        !(video.videoHeight > 0)
      ) {
        return;
      }

      const pt = clientPointToVideoPoint(
        event.clientX,
        event.clientY,
        canvas.getBoundingClientRect(),
        video.videoWidth,
        video.videoHeight,
      );
      if (!pt) {
        return;
      }

      if (!video.paused) {
        try {
          video.pause();
        } catch {
          // Ignore pause failures.
        }
      }

      if (typeof onSelectBarbellSeed !== 'function') {
        return;
      }

      const currentSeconds = Number.isFinite(video.currentTime)
        ? video.currentTime
        : 0;

      onSelectBarbellSeed({
        x: pt.x,
        y: pt.y,
        timestampMs: Math.round(currentSeconds * 1000),
      });
    },
    [videoRef, onSelectBarbellSeed],
  );

  const openFilePicker = useCallback((): void => {
    const input = fileInputRef.current;
    if (!input) {
      return;
    }
    try {
      input.click();
    } catch {
      // Ignore programmatic click failures.
    }
  }, []);

  const handleFileChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      const input = event.target;
      const file = input.files && input.files.length > 0 ? input.files[0] : null;
      if (file) {
        onSelectVideoFile(file);
      }
      // Allow re-selecting the same file.
      try {
        input.value = '';
      } catch {
        // Some browsers disallow writing value; ignore.
      }
    },
    [onSelectVideoFile],
  );

  const handleTogglePath = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      setShowPath(event.target.checked);
    },
    [],
  );

  const handleToggleAngles = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>): void => {
      setShowAngles(event.target.checked);
    },
    [],
  );

  const canTapPlate =
    mode === 'video' &&
    Boolean(videoUrl) &&
    Boolean(awaitingPlateTap) &&
    !isAnalyzing &&
    typeof onSelectBarbellSeed === 'function';

  // Video mode always uses the default barbell-plate tracker, so offer the
  // "re-pick plate" affordance whenever a clip is loaded.
  const showReselectPlate =
    mode === 'video' &&
    Boolean(videoUrl) &&
    typeof onReselectPlate === 'function';

  const percent = clampPercent(progress ? progress.percent : 0);
  const stageLabel = resolveStageLabel(progress ? progress.stage : undefined, zh);
  const scrubberMax = Math.max(1, Math.round(durationMs));
  const scrubberValue = Math.min(Math.max(0, Math.round(currentTimeMs)), scrubberMax);

  const activeSide = liveTelemetry ? liveTelemetry.activeSide : 'left';
  const sideLabel =
    activeSide === 'right'
      ? zh
        ? '右侧锁定'
        : 'Right locked'
      : zh
        ? '左侧锁定'
        : 'Left locked';
  const phaseLabel = resolvePhaseLabel(
    liveTelemetry ? liveTelemetry.phase : undefined,
    zh,
  );
  const repCount = liveTelemetry ? liveTelemetry.repCount : 0;
  const activeWarning = liveTelemetry?.activeWarning
    ? liveTelemetry.activeWarning.trim()
    : '';

  return (
    <View style={styles.playerShell}>
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        onChange={handleFileChange}
        style={hiddenInputStyle}
      />

      {canTapPlate ? (
        <View style={styles.platePromptDock}>
          <View style={styles.platePromptDot} />
          <Text style={styles.platePromptText}>
            {zh
              ? `当前：${liftFamily === 'squat' ? '深蹲' : liftFamily === 'bench' ? '卧推' : liftFamily === 'deadlift' ? '硬拉' : '通用'} · 点击杠铃片中心开始分析（可先拖动下方进度条选清晰帧）`
              : `Lift: ${liftFamily === 'squat' ? 'Squat' : liftFamily === 'bench' ? 'Bench' : liftFamily === 'deadlift' ? 'Deadlift' : 'Generic'} · Tap plate center to analyze (scrub below for a clear frame)`}
          </Text>
        </View>
      ) : null}

      <View
        style={[
          styles.mediaViewport,
          mode === 'video' && videoUrl
            ? { aspectRatio: videoAspect, maxHeight: videoAspect < 1 ? 540 : 420 }
            : styles.mediaViewportDefault,
        ]}
      >
        {mode === 'video' ? (
          videoUrl ? (
            <>
              <video
                key={videoUrl}
                ref={videoRef as React.LegacyRef<HTMLVideoElement>}
                src={videoUrl.includes('#') ? videoUrl : `${videoUrl}#t=0.1`}
                playsInline
                muted
                preload="auto"
                style={videoStyle}
                onLoadedMetadata={handleLoadedMetadata}
                onLoadedData={handleLoadedData}
                onCanPlay={handleCanPlay}
                onDurationChange={handleDurationChange}
                onTimeUpdate={handleTimeUpdate}
                onSeeked={handleSeeked}
                onPlay={handlePlay}
                onPause={handlePause}
                onEnded={handleEnded}
                onError={handleVideoError}
              />
              <canvas
                ref={canvasRef}
                style={
                  canTapPlate
                    ? {
                        ...canvasStyle,
                        pointerEvents: 'auto',
                        cursor: 'crosshair',
                        touchAction: 'manipulation',
                      }
                    : canvasStyle
                }
                onClick={canTapPlate ? handleCanvasPlateTap : undefined}
              />
            </>
          ) : (
            <View style={styles.emptyState}>
              <View style={styles.emptyBadge}>
                <Text style={styles.emptyBadgeText}>FORMCANVAS</Text>
              </View>
              <Text style={styles.emptyTitle}>
                {zh ? '选择一段训练视频' : 'Select a training video'}
              </Text>
              <Text style={styles.emptyHint}>
                {zh
                  ? '支持 MP4 / MOV / WebM。上传后点击画面中任意杠铃片中心，即可本地精准追踪速度、轨迹与粘滞点，视频不会离开这台设备。'
                  : 'MP4 / MOV / WebM supported. Upload and tap the center of a weight plate to track velocity, bar path, and sticking points locally — your video never leaves this device.'}
              </Text>
              <View style={styles.emptyActions}>
                <Pressable
                  onPress={openFilePicker}
                  style={({ pressed }) => [
                    styles.primaryButton,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  <Text style={styles.primaryButtonText}>
                    {zh ? '选择视频' : 'Choose video'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={onSwitchToCamera}
                  style={({ pressed }) => [
                    styles.ghostButton,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  <Text style={styles.ghostButtonText}>
                    {zh ? '改用摄像头' : 'Use camera'}
                  </Text>
                </Pressable>
              </View>
            </View>
          )
        ) : (
          <>
            <video
              ref={videoRef as React.LegacyRef<HTMLVideoElement>}
              autoPlay
              playsInline
              muted
              style={videoStyle}
            />
            <canvas ref={canvasRef} style={canvasStyle} />

            {!cameraActive ? (
              <View style={styles.cameraHint} pointerEvents="none">
                <Text style={styles.cameraHintText}>
                  {zh
                    ? '点击「开始训练组」以启动实时摄像头分析'
                    : 'Tap “Start set” to begin live camera analysis'}
                </Text>
              </View>
            ) : null}

            <View style={styles.topHud} pointerEvents="none">
              <View style={styles.pillRow}>
                <View style={styles.pill}>
                  <View style={styles.liveDot} />
                  <Text style={styles.pillText}>{sideLabel}</Text>
                </View>
                <View style={styles.pill}>
                  <Text style={styles.pillText}>
                    {`${phaseLabel} · ${zh ? `${repCount} 次` : `Rep ${repCount}`}`}
                  </Text>
                </View>
              </View>

              {activeWarning.length > 0 ? (
                <View style={styles.warningBanner}>
                  <Text style={styles.warningText}>{activeWarning}</Text>
                </View>
              ) : null}
            </View>
          </>
        )}

        {mode === 'video' && videoUrl && !canTapPlate ? (
          <View style={styles.topHud} pointerEvents="none">
            <View style={styles.pillRow}>
              {selectedRepNumber !== null ? (
                <View style={styles.pill}>
                  <Text style={styles.pillText}>
                    {zh ? `第 ${selectedRepNumber} 次` : `Rep ${selectedRepNumber}`}
                  </Text>
                </View>
              ) : null}
              {calibrated ? (
                <View style={[styles.pill, styles.pillAccent]}>
                  <Text style={[styles.pillText, styles.pillAccentText]}>
                    {zh ? '已校准' : 'Calibrated'}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
        ) : null}

        {mode === 'video' && videoUrl && !isAnalyzing ? (
          videoError ? (
            <View style={styles.mediaNoticeBackdrop} pointerEvents="none">
              <View style={styles.videoErrorPill}>
                <Text style={styles.videoErrorText}>{videoError}</Text>
              </View>
            </View>
          ) : !frameReady ? (
            <View style={styles.mediaNoticeBackdrop} pointerEvents="none">
              <View style={styles.framePrimingPill}>
                <Text style={styles.framePrimingText}>
                  {zh
                    ? '正在解码首帧… 若黑屏可轻点下方播放或拖动进度条'
                    : 'Decoding first frame… tap Play or scrub below if needed'}
                </Text>
              </View>
            </View>
          ) : null
        ) : null}

        {isAnalyzing ? (
          <View style={styles.analyzingBackdrop}>
            <View style={styles.analyzingCard}>
              <Text style={styles.analyzingTitle}>
                {zh ? '正在分析动作…' : 'Analyzing form…'}
              </Text>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { flex: percent }]} />
                <View style={{ flex: 100 - percent }} />
              </View>
              <View style={styles.analyzingMetaRow}>
                <Text style={styles.analyzingStage}>{stageLabel}</Text>
                <Text style={styles.analyzingPercent}>{`${percent}%`}</Text>
              </View>
            </View>
          </View>
        ) : null}
      </View>

      {mode === 'video' && videoUrl ? (
        <View style={styles.controlsBar}>
          <View style={styles.controlRow}>
            <Pressable
              onPress={togglePlay}
              style={({ pressed }) => [
                styles.iconButton,
                pressed && styles.buttonPressed,
              ]}
            >
              <Text style={styles.iconButtonText}>
                {isPlaying ? '❚❚' : '▶'}
              </Text>
            </Pressable>

            <Text style={styles.timeText}>{formatTimecode(currentTimeMs)}</Text>

            <input
              type="range"
              min={0}
              max={scrubberMax}
              step={10}
              value={scrubberValue}
              onChange={handleScrub}
              style={scrubberStyle}
              aria-label={zh ? '播放进度' : 'Playback position'}
            />

            <Text style={styles.timeText}>{formatTimecode(durationMs)}</Text>
          </View>

          <View style={styles.controlRow}>
            {PLAYBACK_RATES.map((rate) => {
              const active = playbackRate === rate;
              return (
                <Pressable
                  key={String(rate)}
                  onPress={() => handleSelectRate(rate)}
                  style={({ pressed }) => [
                    styles.ratePill,
                    active && styles.ratePillActive,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  <Text
                    style={[styles.rateText, active && styles.rateTextActive]}
                  >
                    {`${rate}x`}
                  </Text>
                </Pressable>
              );
            })}

            <label style={checkboxLabelStyle}>
              <input
                type="checkbox"
                checked={showPath}
                onChange={handleTogglePath}
                style={checkboxStyle}
              />
              <span style={checkboxTextStyle}>{zh ? '轨迹' : 'Path'}</span>
            </label>

            {!hideAnglesToggle ? (
              <label style={checkboxLabelStyle}>
                <input
                  type="checkbox"
                  checked={showAngles}
                  onChange={handleToggleAngles}
                  style={checkboxStyle}
                />
                <span style={checkboxTextStyle}>{zh ? '角度' : 'Angles'}</span>
              </label>
            ) : null}

            {showReselectPlate ? (
              <Pressable
                onPress={onReselectPlate}
                disabled={isAnalyzing}
                style={({ pressed }) => [
                  styles.platePill,
                  isAnalyzing && styles.platePillDisabled,
                  pressed && !isAnalyzing && styles.buttonPressed,
                ]}
              >
                <Text style={styles.platePillText}>
                  {zh ? '重选杠铃片' : 'Re-pick plate'}
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={openFilePicker}
              style={({ pressed }) => [
                styles.ghostButton,
                styles.toolbarGhostButton,
                pressed && styles.buttonPressed,
              ]}
            >
              <Text style={styles.ghostButtonText}>
                {zh ? '换视频' : 'Change video'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {mode === 'camera' ? (
        <View style={styles.controlsBar}>
          <View style={styles.controlRow}>
            <Text style={styles.statusText}>
              {`640×480 · 1€ ${zh ? '实时滤波' : 'live filter'}`}
            </Text>

            <View style={styles.spacer} />

            <Pressable
              onPress={onToggleCameraFacing}
              style={({ pressed }) => [
                styles.ghostButton,
                pressed && styles.buttonPressed,
              ]}
            >
              <Text style={styles.ghostButtonText}>
                {cameraFacing === 'environment'
                  ? zh
                    ? '切前摄'
                    : 'Front cam'
                  : zh
                    ? '切后摄'
                    : 'Rear cam'}
              </Text>
            </Pressable>

            <Pressable
              onPress={onToggleVoice}
              style={({ pressed }) => [
                styles.ghostButton,
                voiceEnabled && styles.ghostButtonActive,
                pressed && styles.buttonPressed,
              ]}
            >
              <Text
                style={[
                  styles.ghostButtonText,
                  voiceEnabled && styles.ghostButtonTextActive,
                ]}
              >
                {voiceEnabled
                  ? zh
                    ? '语音 开'
                    : 'Voice on'
                  : zh
                    ? '语音 关'
                    : 'Voice off'}
              </Text>
            </Pressable>

            <Pressable
              onPress={cameraActive ? onStopCamera : onStartCamera}
              style={({ pressed }) => [
                styles.primaryButton,
                cameraActive && styles.stopButton,
                pressed && styles.buttonPressed,
              ]}
            >
              <Text
                style={[
                  styles.primaryButtonText,
                  cameraActive && styles.stopButtonText,
                ]}
              >
                {cameraActive
                  ? zh
                    ? '结束训练组'
                    : 'Stop set'
                  : zh
                    ? '开始训练组'
                    : 'Start set'}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export default FormCanvasPlayer;

const styles = StyleSheet.create({
  playerShell: {
    width: '100%',
    flexDirection: 'column',
    backgroundColor: STAGE_BG,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: HAIRLINE,
    overflow: 'hidden',
  },
  mediaViewport: {
    position: 'relative',
    width: '100%',
    backgroundColor: STAGE_BG,
    overflow: 'hidden',
  },
  mediaViewportDefault: {
    aspectRatio: 16 / 10,
    maxHeight: 420,
    minHeight: 300,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 20,
  },
  emptyBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.xs,
    backgroundColor: 'rgba(96,165,250,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(96,165,250,0.28)',
    marginBottom: 12,
  },
  emptyBadgeText: {
    color: '#93C5FD',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  emptyTitle: {
    color: INK,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 6,
  },
  emptyHint: {
    color: INK_DIM,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    maxWidth: 340,
    marginBottom: 16,
  },
  emptyActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexWrap: 'wrap',
  },
  platePromptDock: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: 'rgba(34,197,94,0.14)',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(34,197,94,0.28)',
  },
  platePromptDot: {
    width: 8,
    height: 8,
    borderRadius: radius.full,
    backgroundColor: EMERALD,
    marginRight: 8,
  },
  platePromptText: {
    color: INK,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
    flexShrink: 1,
  },
  topHud: {
    position: 'absolute',
    top: 12,
    left: 12,
    right: 12,
  },
  pillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
    backgroundColor: PANEL,
    borderWidth: 1,
    borderColor: HAIRLINE,
    marginRight: 8,
    marginBottom: 6,
  },
  pillAccent: {
    backgroundColor: 'rgba(96,165,250,0.16)',
    borderColor: 'rgba(96,165,250,0.34)',
  },
  pillText: {
    color: INK,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  pillAccentText: {
    color: ACCENT,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: radius.full,
    backgroundColor: DANGER,
    marginRight: 6,
  },
  warningBanner: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    marginTop: 2,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: 'rgba(251,191,36,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(251,191,36,0.42)',
  },
  warningText: {
    color: WARNING,
    fontSize: 12,
    fontWeight: '700',
  },
  cameraHint: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  cameraHintText: {
    color: INK_MUTED,
    fontSize: 13,
    fontWeight: '600',
    textAlign: 'center',
  },
  mediaNoticeBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  videoErrorPill: {
    maxWidth: 340,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: 'rgba(8,12,20,0.86)',
    borderWidth: 1,
    borderColor: 'rgba(251,113,133,0.42)',
  },
  videoErrorText: {
    color: DANGER,
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
  },
  framePrimingPill: {
    maxWidth: 340,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: 'rgba(8,12,20,0.62)',
    borderWidth: 1,
    borderColor: HAIRLINE,
  },
  framePrimingText: {
    color: INK_MUTED,
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
  controlsBar: {
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 12,
    backgroundColor: 'rgba(6,9,16,0.86)',
    borderTopWidth: 1,
    borderTopColor: HAIRLINE,
  },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(96,165,250,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(96,165,250,0.32)',
    marginRight: 10,
  },
  iconButtonText: {
    color: ACCENT,
    fontSize: 12,
    fontWeight: '700',
  },
  timeText: {
    color: INK_MUTED,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    marginRight: 8,
    minWidth: 52,
  },
  ratePill: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: HAIRLINE,
    marginRight: 8,
    marginTop: 4,
  },
  ratePillActive: {
    backgroundColor: 'rgba(96,165,250,0.2)',
    borderColor: 'rgba(96,165,250,0.5)',
  },
  rateText: {
    color: INK_MUTED,
    fontSize: 11,
    fontWeight: '700',
  },
  rateTextActive: {
    color: ACCENT,
  },
  platePill: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(34,197,94,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(34,197,94,0.42)',
    marginRight: 8,
    marginTop: 4,
  },
  platePillDisabled: {
    opacity: 0.45,
  },
  platePillText: {
    color: '#4ADE80',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  ghostButton: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: HAIRLINE,
    marginRight: 8,
    marginTop: 4,
  },
  toolbarGhostButton: {
    borderRadius: radius.sm,
  },
  ghostButtonActive: {
    backgroundColor: 'rgba(96,165,250,0.18)',
    borderColor: 'rgba(96,165,250,0.45)',
  },
  ghostButtonText: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '700',
  },
  ghostButtonTextActive: {
    color: ACCENT,
  },
  primaryButton: {
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: ACCENT,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
    marginTop: 4,
  },
  primaryButtonText: {
    color: '#080A0F',
    fontSize: 13,
    fontWeight: '700',
  },
  stopButton: {
    backgroundColor: 'rgba(251,113,133,0.16)',
    borderWidth: 1,
    borderColor: 'rgba(251,113,133,0.45)',
  },
  stopButtonText: {
    color: DANGER,
  },
  statusText: {
    color: INK_DIM,
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    marginRight: 8,
    marginTop: 4,
  },
  spacer: {
    flex: 1,
    minWidth: 8,
  },
  buttonPressed: {
    opacity: 0.72,
  },
  analyzingBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    backgroundColor: 'rgba(4,6,12,0.62)',
  },
  analyzingCard: {
    width: '100%',
    maxWidth: 340,
    padding: 16,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(19,23,34,0.94)',
    borderWidth: 1,
    borderColor: HAIRLINE,
  },
  analyzingTitle: {
    color: INK,
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.2,
    marginBottom: 10,
  },
  progressTrack: {
    flexDirection: 'row',
    height: 6,
    borderRadius: radius.xs,
    overflow: 'hidden',
    backgroundColor: 'rgba(255,255,255,0.09)',
  },
  progressFill: {
    backgroundColor: ACCENT,
    borderRadius: radius.xs,
  },
  analyzingMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  analyzingStage: {
    color: INK_MUTED,
    fontSize: 11,
    fontWeight: '600',
  },
  analyzingPercent: {
    color: ACCENT,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
