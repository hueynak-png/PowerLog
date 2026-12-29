import {
  computeResizedDimensions,
  estimateBase64DecodedBytes,
  stripDataUrlPrefix,
} from '@/src/lib/imageCompression';

import { drawFormOverlay } from './overlayRenderer.web';
import type { OverlayStickingPoint } from './overlayRenderer.web';
import type {
  CapturedKeyframe,
  FormAnalysisReport,
  FormLiftFamily,
  LiftPhase,
  SmoothedSideJoints,
} from './types';

/** 最多上传的诊断关键帧数量。 */
export const MAX_KEYFRAMES = 3;

/**
 * 后端单次请求 2MB 上限下的安全阈值。
 * Base64 字符数 ≈ 二进制字节数 * 4 / 3，850_000 字符约等于 637KB，
 * 三张关键帧合计后仍为其它字段（JSON 元数据）留出充足余量。
 */
export const MAX_TOTAL_KEYFRAME_BASE64_CHARS = 850_000;

const MIN_TARGET_SEPARATION_MS = 250;
const SEEK_EPSILON_SEC = 0.015;

const KEYFRAME_MAX_EDGE = 768;
const KEYFRAME_JPEG_QUALITY = 0.72;
const COMPACT_MAX_EDGE = 576;
const COMPACT_JPEG_QUALITY = 0.58;

const FLAGGED_REP_TOKENS = [
  'shallow_depth',
  'shallow',
  'depth',
  'forearm_tilt',
  'forearm',
  'early_hip_rise',
  'hip_rise',
] as const;

interface RepMetricLoose {
  repNumber?: number;
  startTimeMs?: number;
  bottomTimeMs?: number;
  concentricStartTimeMs?: number;
  concentricEndTimeMs?: number;
  lockoutTimeMs?: number;
  endTimeMs?: number;
  velocityLossPct?: number | null;
  stickingPointTimeMs?: number;
  stickingPointHeightPct?: number;
  stickingPointVelocityDropPct?: number;
  stickingPointX?: number;
  stickingPointY?: number;
  flagged?: boolean;
  flags?: unknown;
  issues?: unknown;
  warnings?: unknown;
}

interface OverlaySnapshot {
  joints: SmoothedSideJoints | null;
  phase: LiftPhase;
  primaryAngleDeg: number | null;
  secondaryMetric: number | null;
  repNumber: number;
}

interface RenderedKeyframe {
  base64: string;
  dataUrl: string;
  sizeBytes: number;
}

interface KeyframeTarget {
  tag: CapturedKeyframe['tag'];
  timestampMs: number;
  repNumber?: number;
  heightPct?: number;
  velocityDropPct?: number;
}

interface ResolvedStickingTarget {
  timestampMs: number;
  repNumber?: number;
  heightPct?: number;
  velocityDropPct?: number;
  fromStickingPoint: boolean;
}

function finiteNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

function clampValue(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function isDeadliftLift(family: FormLiftFamily): boolean {
  return String(family ?? '')
    .toLowerCase()
    .includes('deadlift');
}

function toCodeList(value: unknown): string[] {
  if (typeof value === 'string') {
    return value.length > 0 ? [value.toLowerCase()] : [];
  }
  if (!Array.isArray(value)) {
    return [];
  }

  const codes: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      if (item.length > 0) codes.push(item.toLowerCase());
      continue;
    }
    if (item !== null && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      for (const key of ['code', 'id', 'flag', 'type', 'kind', 'issue']) {
        const raw = record[key];
        if (typeof raw === 'string' && raw.length > 0) {
          codes.push(raw.toLowerCase());
        }
      }
    }
  }
  return codes;
}

function collectRepCodes(rep: RepMetricLoose): string[] {
  return [
    ...toCodeList(rep.flags),
    ...toCodeList(rep.issues),
    ...toCodeList(rep.warnings),
  ];
}

function isRepFlagged(rep: RepMetricLoose): boolean {
  if (rep.flagged === true) return true;

  for (const code of collectRepCodes(rep)) {
    for (const token of FLAGGED_REP_TOKENS) {
      if (code.includes(token)) return true;
    }
  }
  return false;
}

function readRepStartMs(rep: RepMetricLoose): number | null {
  return finiteNumber(rep.startTimeMs, rep.concentricStartTimeMs, rep.bottomTimeMs);
}

function readRepBottomMs(rep: RepMetricLoose): number | null {
  return finiteNumber(rep.bottomTimeMs, rep.concentricStartTimeMs);
}

function readRepEndMs(rep: RepMetricLoose): number | null {
  return finiteNumber(
    rep.endTimeMs,
    rep.lockoutTimeMs,
    rep.concentricEndTimeMs,
    rep.startTimeMs,
    rep.bottomTimeMs,
  );
}

function resolveUpperBoundMs(
  report: FormAnalysisReport,
  reps: RepMetricLoose[],
  frames: FormAnalysisReport['frameJoints'],
  barPath: FormAnalysisReport['barPath'],
): number {
  let max = 0;
  const push = (value: number | null | undefined): void => {
    if (typeof value === 'number' && Number.isFinite(value) && value > max) {
      max = value;
    }
  };

  push(report.durationMs);
  for (const rep of reps) {
    push(readRepStartMs(rep));
    push(readRepBottomMs(rep));
    push(readRepEndMs(rep));
  }
  for (const frame of frames) {
    push(frame?.timestampMs);
  }
  for (const point of barPath) {
    push(point?.timestampMs);
  }

  return Math.max(0, max);
}

function resolveSetupDesiredMs(
  reps: RepMetricLoose[],
  frames: FormAnalysisReport['frameJoints'],
): number | null {
  if (reps.length > 0) {
    const fromRep = readRepStartMs(reps[0]);
    if (fromRep !== null) return fromRep;
  }

  let earliest: number | null = null;
  for (const frame of frames) {
    const ts = finiteNumber(frame?.timestampMs);
    if (ts === null) continue;
    if (earliest === null || ts < earliest) {
      earliest = ts;
    }
  }
  return earliest;
}

function resolveBottomDesiredMs(
  reps: RepMetricLoose[],
  frames: FormAnalysisReport['frameJoints'],
  barPath: FormAnalysisReport['barPath'],
  upperMs: number,
): number | null {
  if (reps.length > 0) {
    const flagged = reps.find((rep) => isRepFlagged(rep));
    const rep = flagged ?? reps[reps.length - 1];

    const bottom = readRepBottomMs(rep);
    if (bottom !== null) return bottom;

    const start = readRepStartMs(rep);
    const end = readRepEndMs(rep);
    if (start !== null && end !== null && end > start) {
      return start + (end - start) / 2;
    }
    if (start !== null) return start;
    if (end !== null) return end;
  }

  for (const frame of frames) {
    if (frame?.phase === 'BOTTOM') {
      const ts = finiteNumber(frame.timestampMs);
      if (ts !== null) return ts;
    }
  }

  for (const point of barPath) {
    if (point?.phase === 'BOTTOM') {
      const ts = finiteNumber(point.timestampMs);
      if (ts !== null) return ts;
    }
  }

  return upperMs > 0 ? upperMs / 2 : null;
}

function pickSlowestRep(reps: RepMetricLoose[]): RepMetricLoose | null {
  if (reps.length === 0) return null;

  let best: RepMetricLoose | null = null;
  let bestLoss = -Infinity;

  for (const rep of reps) {
    const loss = finiteNumber(rep.velocityLossPct);
    if (loss !== null && loss > bestLoss) {
      bestLoss = loss;
      best = rep;
    }
  }

  return best ?? reps[reps.length - 1];
}

function resolveConcentricWindow(
  rep: RepMetricLoose,
): { startMs: number; endMs: number } | null {
  const startMs = finiteNumber(
    rep.concentricStartTimeMs,
    rep.bottomTimeMs,
    rep.startTimeMs,
  );
  const endMs = finiteNumber(
    rep.concentricEndTimeMs,
    rep.lockoutTimeMs,
    rep.endTimeMs,
  );

  if (startMs === null && endMs === null) return null;
  if (startMs === null) return { startMs: endMs as number, endMs: endMs as number };
  if (endMs === null) return { startMs, endMs: startMs };

  if (endMs < startMs) {
    return { startMs: endMs, endMs: startMs };
  }
  return { startMs, endMs };
}

function resolveStickingDesiredMs(
  reps: RepMetricLoose[],
  frames: FormAnalysisReport['frameJoints'],
  barPath: FormAnalysisReport['barPath'],
  upperMs: number,
): number | null {
  const slowest = pickSlowestRep(reps);

  if (slowest) {
    const window = resolveConcentricWindow(slowest);
    if (window && window.endMs > window.startMs) {
      return (window.startMs + window.endMs) / 2;
    }

    const repNumber = finiteNumber(slowest.repNumber);
    if (repNumber !== null) {
      const fromFrames = midpointOfPhaseFrames(frames, 'CONCENTRIC', repNumber);
      if (fromFrames !== null) return fromFrames;
    }

    if (window) return window.startMs;
  }

  const genericFrames = midpointOfPhaseFrames(frames, 'CONCENTRIC', null);
  if (genericFrames !== null) return genericFrames;

  const genericPath = midpointOfPhasePath(barPath, 'CONCENTRIC');
  if (genericPath !== null) return genericPath;

  return upperMs > 0 ? Math.round(upperMs * 0.75) : null;
}

/**
 * 优先使用分析阶段真实检测到的 `stickingPointTimeMs`（杠铃减速 / 速度骤降的精确时刻），
 * 在多个 rep 中挑选最具信息量的一个；若没有任何 rep 携带该字段，
 * 回退到旧的向心阶段中点推导逻辑。
 */
function resolveStickingTarget(
  reps: RepMetricLoose[],
  frames: FormAnalysisReport['frameJoints'],
  barPath: FormAnalysisReport['barPath'],
  upperMs: number,
): ResolvedStickingTarget | null {
  let best: { rep: RepMetricLoose; timeMs: number; tier: number; score: number } | null = null;

  for (const rep of reps) {
    const timeMs = finiteNumber(rep.stickingPointTimeMs);
    if (timeMs === null) continue;

    const velocityLoss = finiteNumber(rep.velocityLossPct) ?? 0;
    const tier = velocityLoss >= 15 ? 1 : 0;
    const dropPct = finiteNumber(rep.stickingPointVelocityDropPct) ?? 0;
    const score = dropPct + velocityLoss * 0.5;

    const isBetter =
      best === null ||
      tier > best.tier ||
      (tier === best.tier && score > best.score);

    if (isBetter) {
      best = { rep, timeMs, tier, score };
    }
  }

  if (best !== null) {
    const repNumber = finiteNumber(best.rep.repNumber);
    const heightPct = finiteNumber(best.rep.stickingPointHeightPct);
    const velocityDropPct = finiteNumber(best.rep.stickingPointVelocityDropPct);

    return {
      timestampMs: best.timeMs,
      ...(repNumber !== null ? { repNumber } : {}),
      ...(heightPct !== null ? { heightPct } : {}),
      ...(velocityDropPct !== null ? { velocityDropPct } : {}),
      fromStickingPoint: true,
    };
  }

  const fallback = resolveStickingDesiredMs(reps, frames, barPath, upperMs);
  if (fallback === null) return null;
  return { timestampMs: fallback, fromStickingPoint: false };
}

function midpointOfPhaseFrames(
  frames: FormAnalysisReport['frameJoints'],
  phase: LiftPhase,
  repNumber: number | null,
): number | null {
  let min = Infinity;
  let max = -Infinity;

  for (const frame of frames) {
    if (!frame || frame.phase !== phase) continue;
    if (repNumber !== null && frame.repNumber !== repNumber) continue;

    const ts = finiteNumber(frame.timestampMs);
    if (ts === null) continue;

    if (ts < min) min = ts;
    if (ts > max) max = ts;
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return (min + max) / 2;
}

function midpointOfPhasePath(
  barPath: FormAnalysisReport['barPath'],
  phase: LiftPhase,
): number | null {
  let min = Infinity;
  let max = -Infinity;

  for (const point of barPath) {
    if (!point || point.phase !== phase) continue;

    const ts = finiteNumber(point.timestampMs);
    if (ts === null) continue;

    if (ts < min) min = ts;
    if (ts > max) max = ts;
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return (min + max) / 2;
}

function resolveSeparatedTimestamp(
  desiredMs: number,
  existing: Array<{ timestampMs: number }>,
  minSeparationMs: number,
  lowerMs: number,
  upperMs: number,
): number | null {
  const offsets = [
    0,
    minSeparationMs,
    -minSeparationMs,
    minSeparationMs * 2,
    -minSeparationMs * 2,
    minSeparationMs * 3,
    -minSeparationMs * 3,
  ];

  for (const offset of offsets) {
    const candidate = Math.round(
      clampValue(desiredMs + offset, lowerMs, upperMs),
    );

    let conflicts = false;
    for (const item of existing) {
      if (Math.abs(item.timestampMs - candidate) < minSeparationMs) {
        conflicts = true;
        break;
      }
    }
    if (!conflicts) return candidate;
  }

  return null;
}

/**
 * 根据分析报告挑选最多 3 个诊断用关键帧时间点：
 * 1. setup：第一个 rep 的起始时刻（缺失时回退到最早骨架帧）。
 * 2. bottom：第一个被标记的 rep（如幅度不足 / 小臂倾斜 / 髋部先起）或最后一个 rep 的最低点。
 * 3. sticking_point：若分析阶段检测到真实粘滞点（`stickingPointTimeMs`），
 *    则精确使用该时刻并附带 rep / ROM 位置元数据；否则回退到速度损失最大 rep 的向心阶段中点
 *    （硬拉在未检测到真实粘滞点时使用 lockout 标签）。
 */
export function selectDiagnosticKeyframeTargets(
  report: FormAnalysisReport,
): Array<{
  tag: CapturedKeyframe['tag'];
  timestampMs: number;
  repNumber?: number;
  heightPct?: number;
  velocityDropPct?: number;
}> {
  const targets: KeyframeTarget[] = [];
  if (!report) return targets;

  const reps = (Array.isArray(report.reps) ? report.reps : []) as unknown as RepMetricLoose[];
  const frames = Array.isArray(report.frameJoints) ? report.frameJoints : [];
  const barPath = Array.isArray(report.barPath) ? report.barPath : [];

  const upperMs = resolveUpperBoundMs(report, reps, frames, barPath);

  // 1. setup
  const setupDesired = resolveSetupDesiredMs(reps, frames);
  if (setupDesired !== null) {
    targets.push({
      tag: 'setup',
      timestampMs: Math.round(clampValue(setupDesired, 0, upperMs)),
    });
  }

  // 2. bottom
  const bottomDesired = resolveBottomDesiredMs(reps, frames, barPath, upperMs);
  if (bottomDesired !== null) {
    const bottomMs = resolveSeparatedTimestamp(
      bottomDesired,
      targets,
      MIN_TARGET_SEPARATION_MS,
      0,
      upperMs,
    );
    if (bottomMs !== null) {
      targets.push({ tag: 'bottom', timestampMs: bottomMs });
    }
  }

  // 3. sticking point / lockout
  const stickingResolved = resolveStickingTarget(reps, frames, barPath, upperMs);
  if (stickingResolved !== null) {
    const stickingMs = resolveSeparatedTimestamp(
      stickingResolved.timestampMs,
      targets,
      MIN_TARGET_SEPARATION_MS,
      0,
      upperMs,
    );
    if (stickingMs !== null) {
      const real = stickingResolved.fromStickingPoint;
      const tag: CapturedKeyframe['tag'] =
        real || !isDeadliftLift(report.liftFamily) ? 'sticking_point' : 'lockout';
      const target: KeyframeTarget = { tag, timestampMs: stickingMs };
      if (real) {
        if (stickingResolved.repNumber !== undefined) {
          target.repNumber = stickingResolved.repNumber;
        }
        if (stickingResolved.heightPct !== undefined) {
          target.heightPct = stickingResolved.heightPct;
        }
        if (stickingResolved.velocityDropPct !== undefined) {
          target.velocityDropPct = stickingResolved.velocityDropPct;
        }
      }
      targets.push(target);
    }
  }

  return targets.slice(0, MAX_KEYFRAMES);
}

function addOnceListeners(
  video: HTMLVideoElement,
  events: string[],
  onFired: () => void,
): () => void {
  const handler = (): void => {
    onFired();
  };
  for (const event of events) {
    video.addEventListener(event, handler, { once: true });
  }
  return () => {
    for (const event of events) {
      video.removeEventListener(event, handler);
    }
  };
}

function waitForAnyVideoEvent(
  video: HTMLVideoElement,
  events: string[],
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let remove = (): void => {};

    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      remove();
      resolve();
    };

    remove = addOnceListeners(video, events, finish);
    timer = setTimeout(finish, Math.max(0, timeoutMs));
  });
}

function clampSeekTarget(video: HTMLVideoElement, timeSec: number): number {
  const raw = Number.isFinite(timeSec) ? timeSec : 0;
  const duration =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;

  const nonNegative = Math.max(0, raw);
  if (duration === null) return nonNegative;
  return Math.min(nonNegative, Math.max(0, duration - 0.02));
}

/**
 * 可靠地把视频定位到指定秒数：
 * - 已处于目标位置（差值 <= 0.015s）时立即返回；
 * - 否则等待 `seeked`；
 * - 全程受 timeoutMs 保护，超时后也会 resolve，避免捕获流程被卡死。
 */
export async function seekVideoToTime(
  video: HTMLVideoElement,
  timeSec: number,
  timeoutMs = 4000,
): Promise<void> {
  if (!video) return;

  const budget = Math.max(0, timeoutMs);
  const deadline = Date.now() + budget;
  const remaining = (): number => Math.max(0, deadline - Date.now());

  // 元数据尚未就绪时，先等待时长信息，否则无法正确裁剪目标时间。
  if (video.readyState < 1) {
    await waitForAnyVideoEvent(
      video,
      ['loadedmetadata', 'loadeddata', 'canplay', 'error'],
      remaining(),
    );
  }

  const target = clampSeekTarget(video, timeSec);
  const delta = Math.abs((Number.isFinite(video.currentTime) ? video.currentTime : 0) - target);

  if (delta <= SEEK_EPSILON_SEC) {
    if (video.readyState < 2) {
      await waitForAnyVideoEvent(
        video,
        ['loadeddata', 'canplay', 'seeked', 'error'],
        remaining(),
      );
    }
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let remove = (): void => {};

    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      remove();
      resolve();
    };

    remove = addOnceListeners(video, ['seeked', 'error', 'abort'], finish);
    timer = setTimeout(finish, remaining());

    try {
      video.currentTime = target;
    } catch {
      finish();
    }
  });
}

function buildOverlaySnapshot(
  report: FormAnalysisReport,
  timestampMs: number,
): OverlaySnapshot | null {
  const frames = Array.isArray(report.frameJoints) ? report.frameJoints : [];

  let nearestFrame: FormAnalysisReport['frameJoints'][number] | null = null;
  let nearestDelta = Infinity;

  for (const frame of frames) {
    if (!frame) continue;
    const ts = finiteNumber(frame.timestampMs);
    if (ts === null) continue;

    const delta = Math.abs(ts - timestampMs);
    if (delta < nearestDelta) {
      nearestDelta = delta;
      nearestFrame = frame;
    }
  }

  if (nearestFrame) {
    const primaryAngleDeg = finiteNumber(nearestFrame.primaryAngleDeg);
    const secondaryMetric = finiteNumber(nearestFrame.secondaryMetric);
    const repNumber = finiteNumber(nearestFrame.repNumber);

    return {
      joints: nearestFrame.joints ?? null,
      phase: (nearestFrame.phase ?? 'IDLE') as LiftPhase,
      primaryAngleDeg,
      secondaryMetric,
      repNumber: repNumber ?? 0,
    };
  }

  const barPath = Array.isArray(report.barPath) ? report.barPath : [];
  let nearestPoint: FormAnalysisReport['barPath'][number] | null = null;
  let nearestPointDelta = Infinity;

  for (const point of barPath) {
    if (!point) continue;
    const ts = finiteNumber(point.timestampMs);
    if (ts === null) continue;

    const delta = Math.abs(ts - timestampMs);
    if (delta < nearestPointDelta) {
      nearestPointDelta = delta;
      nearestPoint = point;
    }
  }

  if (nearestPoint) {
    const repNumber = finiteNumber(nearestPoint.repNumber);
    return {
      joints: null,
      phase: (nearestPoint.phase ?? 'IDLE') as LiftPhase,
      primaryAngleDeg: null,
      secondaryMetric: null,
      repNumber: repNumber ?? 0,
    };
  }

  return null;
}

function buildStickingPoints(report: FormAnalysisReport): OverlayStickingPoint[] {
  const reps = (Array.isArray(report.reps) ? report.reps : []) as unknown as RepMetricLoose[];
  const points: OverlayStickingPoint[] = [];

  for (const rep of reps) {
    const timestampMs = finiteNumber(rep.stickingPointTimeMs);
    const x = finiteNumber(rep.stickingPointX);
    const y = finiteNumber(rep.stickingPointY);
    const heightPct = finiteNumber(rep.stickingPointHeightPct);
    const velocityDropPct = finiteNumber(rep.stickingPointVelocityDropPct);

    if (
      timestampMs === null ||
      x === null ||
      y === null ||
      heightPct === null ||
      velocityDropPct === null
    ) {
      continue;
    }

    const repNumber = finiteNumber(rep.repNumber) ?? 0;
    points.push({
      repNumber,
      timestampMs,
      x,
      y,
      heightPct,
      velocityDropPct,
    });
  }

  return points;
}

function renderKeyframe(
  video: HTMLVideoElement,
  report: FormAnalysisReport,
  timestampMs: number,
  maxEdge: number,
  quality: number,
  locale: 'zh' | 'en',
): RenderedKeyframe | null {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!(sourceWidth > 0 && sourceHeight > 0)) return null;
  if (typeof document === 'undefined') return null;

  const target = computeResizedDimensions(sourceWidth, sourceHeight, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = target.width;
  canvas.height = target.height;

  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }

    // 先铺设黑底，避免 JPEG 透明区域出现脏色。
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.drawImage(video, 0, 0, target.width, target.height);

    const snapshot = buildOverlaySnapshot(report, timestampMs);
    const barPath = Array.isArray(report.barPath) ? report.barPath : [];
    const stickingPoints = buildStickingPoints(report);

    drawFormOverlay(
      ctx,
      sourceWidth,
      sourceHeight,
      target.width,
      target.height,
      snapshot,
      barPath,
      timestampMs,
      {
        liftFamily: report.liftFamily,
        trackingMode: report.trackingMode,
        showSkeleton: true,
        showPath: true,
        showAngles: true,
        calibrated: report.calibrated,
        plateDiameterPx: report.calibration?.plateDiameterPx,
        compact: false,
        locale,
        stickingPoints,
      },
    );

    let dataUrl: string;
    try {
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    } catch {
      // 跨域污染或浏览器不支持导出，跳过该帧。
      return null;
    }

    if (!dataUrl.startsWith('data:image/jpeg')) return null;

    const base64 = stripDataUrlPrefix(dataUrl);
    if (base64.length === 0) return null;

    return {
      base64,
      dataUrl,
      sizeBytes: estimateBase64DecodedBytes(base64),
    };
  } catch {
    return null;
  } finally {
    // Safari / 移动端显存压力较大，用完立即释放 canvas 尺寸。
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function renderTargets(
  video: HTMLVideoElement,
  report: FormAnalysisReport,
  targets: KeyframeTarget[],
  maxEdge: number,
  quality: number,
  locale: 'zh' | 'en',
): Promise<CapturedKeyframe[]> {
  const captured: CapturedKeyframe[] = [];

  for (const target of targets) {
    try {
      await seekVideoToTime(video, target.timestampMs / 1000);
    } catch {
      // seek 失败也继续尝试，renderKeyframe 会自行判断可用性。
    }

    const rendered = renderKeyframe(
      video,
      report,
      target.timestampMs,
      maxEdge,
      quality,
      locale,
    );
    if (!rendered) continue;

    const frame: CapturedKeyframe = {
      tag: target.tag,
      timestampMs: target.timestampMs,
      mimeType: 'image/jpeg',
      imageBase64: rendered.base64,
      previewDataUrl: rendered.dataUrl,
      sizeBytes: rendered.sizeBytes,
    };

    if (target.repNumber !== undefined) frame.repNumber = target.repNumber;
    if (target.heightPct !== undefined) frame.heightPct = target.heightPct;
    if (target.velocityDropPct !== undefined) {
      frame.velocityDropPct = target.velocityDropPct;
    }

    captured.push(frame);
  }

  return captured;
}

function totalBase64Chars(frames: CapturedKeyframe[]): number {
  let total = 0;
  for (const frame of frames) {
    total += frame.imageBase64.length;
  }
  return total;
}

/**
 * 从本地 `<video>` 捕获最多 3 张带骨架 / 杠铃轨迹叠加的诊断关键帧。
 * 若总 Base64 长度超出 MAX_TOTAL_KEYFRAME_BASE64_CHARS，
 * 会自动以更低分辨率与质量重新编码，确保满足后端 2MB 请求体限制。
 */
export async function captureDiagnosticKeyframes(
  video: HTMLVideoElement,
  report: FormAnalysisReport,
  locale: 'zh' | 'en' = 'zh',
): Promise<CapturedKeyframe[]> {
  const targets = selectDiagnosticKeyframeTargets(report);
  if (targets.length === 0) return [];

  const restoreTimeSec = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  const wasPaused = video.paused;

  if (!wasPaused) {
    try {
      video.pause();
    } catch {
      // 忽略暂停失败。
    }
  }

  try {
    const primaryFrames = await renderTargets(
      video,
      report,
      targets,
      KEYFRAME_MAX_EDGE,
      KEYFRAME_JPEG_QUALITY,
      locale,
    );

    if (primaryFrames.length === 0) {
      throw new Error(
        locale === 'zh'
          ? '无法从当前视频捕获诊断关键帧'
          : 'Unable to capture diagnostic keyframes from the video',
      );
    }

    if (totalBase64Chars(primaryFrames) <= MAX_TOTAL_KEYFRAME_BASE64_CHARS) {
      return primaryFrames;
    }

    const compactFrames = await renderTargets(
      video,
      report,
      targets,
      COMPACT_MAX_EDGE,
      COMPACT_JPEG_QUALITY,
      locale,
    );

    if (compactFrames.length === 0) {
      return primaryFrames;
    }

    // 以 tag + timestamp 为键对齐，缺失的帧回退保留原图，避免数量缩水。
    const compactByKey = new Map<string, CapturedKeyframe>();
    for (const frame of compactFrames) {
      compactByKey.set(`${frame.tag}:${frame.timestampMs}`, frame);
    }

    return primaryFrames.map(
      (frame) => compactByKey.get(`${frame.tag}:${frame.timestampMs}`) ?? frame,
    );
  } finally {
    try {
      await seekVideoToTime(video, restoreTimeSec, 2000);
    } catch {
      // 还原播放位置失败不影响已捕获的结果。
    }

    if (!wasPaused) {
      try {
        const playResult = video.play();
        if (playResult && typeof playResult.catch === 'function') {
          playResult.catch(() => {
            // 自动播放被拦截时忽略。
          });
        }
      } catch {
        // 忽略播放恢复失败。
      }
    }
  }
}
