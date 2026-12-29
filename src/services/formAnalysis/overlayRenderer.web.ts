import type {
  BarPathPoint,
  FormLiftFamily,
  LiftPhase,
  Point2D,
  SmoothedSideJoints,
  TrackingMode,
} from './types';

export interface OverlayStickingPoint {
  repNumber: number;
  timestampMs: number;
  x: number;
  y: number;
  heightPct: number;
  velocityDropPct: number;
}

export interface OverlayDrawOptions {
  liftFamily: FormLiftFamily;
  trackingMode?: TrackingMode;
  seedPoint?: Point2D | null;
  showSkeleton?: boolean;
  showPath?: boolean;
  showAngles?: boolean;
  calibrated?: boolean;
  plateDiameterPx?: number;
  compact?: boolean;
  locale?: 'zh' | 'en';
  stickingPoints?: OverlayStickingPoint[];
}

type FrameSnapshot = {
  joints: SmoothedSideJoints | null;
  phase: LiftPhase;
  primaryAngleDeg: number | null;
  secondaryMetric: number | null;
  repNumber: number;
};

interface OverlayGeometry {
  scale: number;
  offsetX: number;
  offsetY: number;
  contentWidth: number;
  contentHeight: number;
  toCanvas(point: Point2D, normalized?: boolean): Point2D;
}

interface ProjectedJoints {
  head: Point2D;
  shoulder: Point2D;
  elbow: Point2D;
  wrist: Point2D;
  hip: Point2D;
  knee: Point2D;
  ankle: Point2D;
  barProxy: Point2D;
}

interface AngleSpec {
  label: string;
  value: number | null;
  anchor: Point2D;
}

const TRAIL_WINDOW_MS = 3000;
const STICKING_POINT_LEAD_MS = 160;
const STICKING_POINT_WINDOW_MS = 3000;
const STICKING_POINT_ACTIVE_MS = 400;
const PILL_FONT = '600 12px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const PILL_HEIGHT = 22;
const PILL_PAD_X = 8;

const PALETTE = {
  eccentric: '#60A5FA',
  green: '#4ADE80',
  amber: '#FBBF24',
  rose: '#FB7185',
  guide: 'rgba(148, 163, 184, 0.6)',
  bone: 'rgba(226, 232, 240, 0.9)',
  joint: '#F8FAFC',
  jointStroke: 'rgba(15, 23, 42, 0.65)',
  pillFill: 'rgba(2, 6, 23, 0.72)',
  pillStroke: 'rgba(148, 163, 184, 0.35)',
  text: '#F8FAFC',
  stickingActive: '#F43F5E',
  stickingIdle: '#F59E0B',
  stickingHaloFill: 'rgba(244, 63, 94, 0.20)',
  stickingLabelCoral: '#FB7185',
  stickingLabelAmber: '#FBBF24',
} as const;

function familyKey(family: FormLiftFamily): string {
  return String(family).toLowerCase();
}

function isSquat(family: FormLiftFamily): boolean {
  return familyKey(family).includes('squat');
}

function isBench(family: FormLiftFamily): boolean {
  return familyKey(family).includes('bench');
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function createGeometry(
  videoWidth: number,
  videoHeight: number,
  canvasWidth: number,
  canvasHeight: number,
): OverlayGeometry {
  const vw = videoWidth > 0 ? videoWidth : Math.max(1, canvasWidth);
  const vh = videoHeight > 0 ? videoHeight : Math.max(1, canvasHeight);
  const scale = Math.min(canvasWidth / vw, canvasHeight / vh);
  const offsetX = (canvasWidth - vw * scale) / 2;
  const offsetY = (canvasHeight - vh * scale) / 2;

  return {
    scale,
    offsetX,
    offsetY,
    contentWidth: vw * scale,
    contentHeight: vh * scale,
    toCanvas(point: Point2D, normalized?: boolean): Point2D {
      const isNorm = normalized ?? looksNormalized(point);
      if (isNorm) {
        return {
          x: offsetX + point.x * vw * scale,
          y: offsetY + point.y * vh * scale,
        };
      }
      return {
        x: offsetX + point.x * scale,
        y: offsetY + point.y * scale,
      };
    },
  };
}

function looksNormalized(point: Point2D): boolean {
  return Math.abs(point.x) <= 1.5 && Math.abs(point.y) <= 1.5;
}

function midpoint(a: Point2D, b: Point2D): Point2D {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function projectJoints(joints: SmoothedSideJoints, geo: OverlayGeometry): ProjectedJoints {
  return {
    head: geo.toCanvas(joints.head),
    shoulder: geo.toCanvas(joints.shoulder),
    elbow: geo.toCanvas(joints.elbow),
    wrist: geo.toCanvas(joints.wrist),
    hip: geo.toCanvas(joints.hip),
    knee: geo.toCanvas(joints.knee),
    ankle: geo.toCanvas(joints.ankle),
    barProxy: geo.toCanvas(joints.barProxy),
  };
}

function isBarbellOnlyJoints(joints: SmoothedSideJoints): boolean {
  return (
    Math.hypot(joints.head.x - joints.barProxy.x, joints.head.y - joints.barProxy.y) < 0.5 &&
    Math.hypot(joints.ankle.x - joints.barProxy.x, joints.ankle.y - joints.barProxy.y) < 0.5
  );
}

function drawPill(
  ctx: CanvasRenderingContext2D,
  text: string,
  anchor: Point2D,
  canvasWidth: number,
  canvasHeight: number,
  color?: string,
): void {
  ctx.save();
  ctx.font = PILL_FONT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const width = Math.ceil(ctx.measureText(text).width) + PILL_PAD_X * 2;
  const margin = 4;
  const maxX = Math.max(margin, canvasWidth - width - margin);
  const maxY = Math.max(margin, canvasHeight - PILL_HEIGHT - margin);
  const x = Math.min(Math.max(anchor.x - width / 2, margin), maxX);
  const y = Math.min(Math.max(anchor.y - PILL_HEIGHT / 2, margin), maxY);

  ctx.fillStyle = PALETTE.pillFill;
  roundRectPath(ctx, x, y, width, PILL_HEIGHT, 8);
  ctx.fill();
  ctx.strokeStyle = color ?? PALETTE.pillStroke;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = color ?? PALETTE.text;
  ctx.fillText(text, x + width / 2, y + PILL_HEIGHT / 2 + 0.5);
  ctx.restore();
}

function drawGuides(
  ctx: CanvasRenderingContext2D,
  geo: OverlayGeometry,
  joints: ProjectedJoints,
  options: OverlayDrawOptions,
): void {
  const anchor = isBench(options.liftFamily) ? joints.shoulder : joints.ankle;
  ctx.save();
  ctx.beginPath();
  ctx.setLineDash([6, 6]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = PALETTE.guide;
  ctx.moveTo(anchor.x, geo.offsetY);
  ctx.lineTo(anchor.x, geo.offsetY + geo.contentHeight);
  ctx.stroke();
  ctx.restore();
}

function drawDepthLine(
  ctx: CanvasRenderingContext2D,
  geo: OverlayGeometry,
  joints: ProjectedJoints,
  canvasWidth: number,
  canvasHeight: number,
  options: OverlayDrawOptions,
): void {
  const passed = joints.hip.y >= joints.knee.y - 2;
  const color = passed ? PALETTE.green : PALETTE.amber;
  const left = geo.offsetX;
  const right = geo.offsetX + geo.contentWidth;

  ctx.save();
  ctx.beginPath();
  ctx.setLineDash([10, 6]);
  ctx.lineWidth = 2;
  ctx.globalAlpha = 0.85;
  ctx.strokeStyle = color;
  ctx.moveTo(left, joints.knee.y);
  ctx.lineTo(right, joints.knee.y);
  ctx.stroke();
  ctx.restore();

  const zh = (options.locale ?? 'zh') === 'zh';
  drawPill(
    ctx,
    zh ? '过平行' : 'Parallel',
    { x: right - 44, y: joints.knee.y - 18 },
    canvasWidth,
    canvasHeight,
  );
}

function phaseColor(phase: LiftPhase, velocity: number, maxConcentricVelocity: number): string {
  if (phase === 'ECCENTRIC') return PALETTE.eccentric;
  if (phase === 'CONCENTRIC') {
    if (maxConcentricVelocity <= 0) return PALETTE.green;
    const ratio = velocity / maxConcentricVelocity;
    if (ratio >= 0.75) return PALETTE.green;
    if (ratio >= 0.4) return PALETTE.amber;
    return PALETTE.rose;
  }
  if (phase === 'BOTTOM') return PALETTE.amber;
  if (phase === 'LOCKOUT') return PALETTE.green;
  return PALETTE.eccentric;
}

function drawBarPath(
  ctx: CanvasRenderingContext2D,
  geo: OverlayGeometry,
  barPath: BarPathPoint[],
  currentTimeMs: number,
): void {
  const cutoff = currentTimeMs - TRAIL_WINDOW_MS;
  const trail = barPath.filter((p) => p.timestampMs >= cutoff && p.timestampMs <= currentTimeMs);
  if (trail.length < 2) return;

  const normalized = looksNormalized(trail[0]);
  const points = trail.map((p) => geo.toCanvas(p, normalized));

  let maxConcentricVelocity = 0;
  for (const sample of trail) {
    if (sample.phase === 'CONCENTRIC') {
      maxConcentricVelocity = Math.max(maxConcentricVelocity, Math.abs(sample.velocityPxPerSec));
    }
  }

  ctx.save();
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const maxSegDist = Math.max(120, geo.contentHeight * 0.35);

  for (let i = 1; i < trail.length; i++) {
    const prevSample = trail[i - 1];
    const sample = trail[i];
    // Break the bar path cleanly across occlusion gaps or sudden jumps
    // (e.g. when a passerby walked across the camera).
    if (sample.timestampMs - prevSample.timestampMs > 350) {
      continue;
    }
    const segDist = Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y,
    );
    if (segDist > maxSegDist) {
      continue;
    }
    const age = Math.max(0, currentTimeMs - sample.timestampMs);
    ctx.globalAlpha = 0.3 + 0.65 * (1 - Math.min(1, age / TRAIL_WINDOW_MS));
    ctx.strokeStyle = phaseColor(
      sample.phase,
      Math.abs(sample.velocityPxPerSec),
      maxConcentricVelocity,
    );
    ctx.beginPath();
    ctx.moveTo(points[i - 1].x, points[i - 1].y);
    ctx.lineTo(points[i].x, points[i].y);
    ctx.stroke();
  }

  ctx.restore();
}

function drawStickingPoints(
  ctx: CanvasRenderingContext2D,
  geo: OverlayGeometry,
  stickingPoints: OverlayStickingPoint[],
  currentTimeMs: number,
  canvasWidth: number,
  canvasHeight: number,
  options: OverlayDrawOptions,
): void {
  // Show a marker as the barbell passes through the sticking point and keep it
  // on screen for a few seconds after (so frozen keyframes light up nicely).
  const visible = stickingPoints.filter(
    (sp) =>
      sp.timestampMs <= currentTimeMs + STICKING_POINT_LEAD_MS &&
      currentTimeMs - sp.timestampMs <= STICKING_POINT_WINDOW_MS,
  );
  if (visible.length === 0) return;

  let mostRecent = visible[0];
  for (const sp of visible) {
    if (sp.timestampMs > mostRecent.timestampMs) {
      mostRecent = sp;
    }
  }

  const zh = (options.locale ?? 'zh') === 'zh';

  for (const sp of visible) {
    const point = geo.toCanvas({ x: sp.x, y: sp.y }, false);
    const active = Math.abs(currentTimeMs - sp.timestampMs) <= STICKING_POINT_ACTIVE_MS;
    const highDrop = sp.velocityDropPct >= 30;
    const color = active || highDrop ? PALETTE.stickingActive : PALETTE.stickingIdle;
    const outerRadius = active ? 13 : 9;

    ctx.save();

    // Outer halo
    ctx.beginPath();
    ctx.arc(point.x, point.y, outerRadius, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.stickingHaloFill;
    ctx.fill();
    ctx.lineWidth = active ? 2.5 : 1.75;
    ctx.strokeStyle = color;
    ctx.stroke();

    // Crisp inner dot
    ctx.beginPath();
    ctx.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    ctx.restore();

    if (!options.compact && (active || sp === mostRecent)) {
      const heightPct = Math.round(sp.heightPct);
      const dropPct = Math.round(sp.velocityDropPct);
      const label = zh
        ? `粘滞 ${heightPct}% · -${dropPct}%`
        : `Stick ${heightPct}% · -${dropPct}%`;
      const labelColor = highDrop ? PALETTE.stickingLabelCoral : PALETTE.stickingLabelAmber;

      ctx.save();
      ctx.font = PILL_FONT;
      const labelWidth = Math.ceil(ctx.measureText(label).width) + PILL_PAD_X * 2;
      ctx.restore();

      // Offset to the upper-left so the label never collides with the
      // reticle's right-side phase badge.
      drawPill(
        ctx,
        label,
        {
          x: point.x - outerRadius - labelWidth / 2 - 8,
          y: point.y - outerRadius - PILL_HEIGHT / 2 - 6,
        },
        canvasWidth,
        canvasHeight,
        labelColor,
      );
    }
  }
}

function drawSkeleton(ctx: CanvasRenderingContext2D, joints: ProjectedJoints): void {
  const chain: Point2D[] = [
    joints.ankle,
    joints.knee,
    joints.hip,
    joints.shoulder,
    joints.elbow,
    joints.wrist,
  ];

  ctx.save();
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = PALETTE.bone;

  ctx.beginPath();
  ctx.moveTo(chain[0].x, chain[0].y);
  for (let i = 1; i < chain.length; i++) {
    ctx.lineTo(chain[i].x, chain[i].y);
  }
  ctx.stroke();

  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(joints.shoulder.x, joints.shoulder.y);
  ctx.lineTo(joints.head.x, joints.head.y);
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.beginPath();
  ctx.arc(joints.head.x, joints.head.y, 6, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(226, 232, 240, 0.25)';
  ctx.fill();
  ctx.strokeStyle = PALETTE.bone;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  for (const point of chain) {
    ctx.beginPath();
    ctx.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.joint;
    ctx.fill();
    ctx.strokeStyle = PALETTE.jointStroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.restore();
}

function drawBarProxy(
  ctx: CanvasRenderingContext2D,
  geo: OverlayGeometry,
  barProxy: Point2D,
  options: OverlayDrawOptions,
): void {
  const plateRadius =
    options.calibrated && options.plateDiameterPx
      ? (options.plateDiameterPx * geo.scale) / 2
      : 0;

  ctx.save();

  if (plateRadius > 6) {
    ctx.beginPath();
    ctx.setLineDash([8, 6]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(248, 250, 252, 0.7)';
    ctx.arc(barProxy.x, barProxy.y, plateRadius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.beginPath();
  ctx.arc(barProxy.x, barProxy.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = '#FDE68A';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = PALETTE.jointStroke;
  ctx.stroke();

  ctx.restore();
}

function phaseBadgeText(phase: LiftPhase, repNumber: number, zh: boolean): string | null {
  const repLabel = `#${Math.max(1, Math.round(repNumber))}`;
  switch (phase) {
    case 'ECCENTRIC':
      return `${repLabel} ${zh ? '下放' : 'Down'}`;
    case 'CONCENTRIC':
      return `${repLabel} ${zh ? '上推' : 'Up'}`;
    case 'BOTTOM':
      return `${repLabel} ${zh ? '停顿' : 'Pause'}`;
    case 'LOCKOUT':
      return `${repLabel} ${zh ? '锁定' : 'Lockout'}`;
    default:
      return null;
  }
}

function drawBarbellReticle(
  ctx: CanvasRenderingContext2D,
  center: Point2D,
  geo: OverlayGeometry,
  options: OverlayDrawOptions,
  current: FrameSnapshot | null,
  canvasWidth?: number,
  canvasHeight?: number,
): void {
  const radius =
    options.calibrated && options.plateDiameterPx && options.plateDiameterPx > 0
      ? clamp((options.plateDiameterPx * geo.scale) / 2, 14, 48)
      : 18;

  ctx.save();

  // Soft plate fill
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(34, 197, 94, 0.14)';
  ctx.fill();

  // Outer emerald ring
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#22C55E';
  ctx.stroke();

  // Crosshair tick marks at N/S/E/W
  ctx.beginPath();
  ctx.moveTo(center.x, center.y - radius - 5);
  ctx.lineTo(center.x, center.y - radius + 5);
  ctx.moveTo(center.x, center.y + radius - 5);
  ctx.lineTo(center.x, center.y + radius + 5);
  ctx.moveTo(center.x - radius - 5, center.y);
  ctx.lineTo(center.x - radius + 5, center.y);
  ctx.moveTo(center.x + radius - 5, center.y);
  ctx.lineTo(center.x + radius + 5, center.y);
  ctx.lineWidth = 1.75;
  ctx.strokeStyle = '#4ADE80';
  ctx.stroke();

  // Center dot
  ctx.beginPath();
  ctx.arc(center.x, center.y, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#4ADE80';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#052E16';
  ctx.stroke();

  ctx.restore();

  if (!options.compact && current && current.phase !== 'IDLE') {
    const zh = (options.locale ?? 'zh') === 'zh';
    const text = phaseBadgeText(current.phase, current.repNumber, zh);
    if (text) {
      const cw = canvasWidth ?? ctx.canvas.width;
      const ch = canvasHeight ?? ctx.canvas.height;
      drawPill(
        ctx,
        text,
        { x: center.x + radius + 26, y: center.y - radius - 12 },
        cw,
        ch,
        phaseColor(current.phase, 0, 0),
      );
    }
  }
}

function drawAnglePills(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  joints: ProjectedJoints,
  current: FrameSnapshot,
  options: OverlayDrawOptions,
): void {
  const zh = (options.locale ?? 'zh') === 'zh';
  const torsoAnchor = midpoint(joints.shoulder, joints.hip);
  const specs: AngleSpec[] = [];

  if (isBench(options.liftFamily)) {
    specs.push({ label: zh ? '肘' : 'Elbow', value: current.primaryAngleDeg, anchor: joints.elbow });
    specs.push({
      label: zh ? '小臂' : 'Forearm',
      value: current.secondaryMetric,
      anchor: midpoint(joints.elbow, joints.wrist),
    });
  } else if (isSquat(options.liftFamily)) {
    specs.push({ label: zh ? '膝' : 'Knee', value: current.primaryAngleDeg, anchor: joints.knee });
    specs.push({ label: zh ? '躯干' : 'Torso', value: current.secondaryMetric, anchor: torsoAnchor });
  } else {
    specs.push({ label: zh ? '髋' : 'Hip', value: current.primaryAngleDeg, anchor: joints.hip });
    specs.push({ label: zh ? '躯干' : 'Torso', value: current.secondaryMetric, anchor: torsoAnchor });
  }

  for (const spec of specs) {
    const value = spec.value;
    if (value === null || !Number.isFinite(value)) continue;
    const text = `${spec.label} ${Math.round(value)}°`;
    drawPill(
      ctx,
      text,
      { x: spec.anchor.x, y: spec.anchor.y - 18 },
      canvasWidth,
      canvasHeight,
    );
  }
}

export function drawFormOverlay(
  ctx: CanvasRenderingContext2D,
  videoWidth: number,
  videoHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  current: {
    joints: SmoothedSideJoints | null;
    phase: LiftPhase;
    primaryAngleDeg: number | null;
    secondaryMetric: number | null;
    repNumber: number;
  } | null,
  barPath: BarPathPoint[],
  currentTimeMs: number,
  options: OverlayDrawOptions,
): void {
  if (canvasWidth <= 0 || canvasHeight <= 0) return;

  const geo = createGeometry(videoWidth, videoHeight, canvasWidth, canvasHeight);

  let projected: ProjectedJoints | null = null;
  let currentJoints: SmoothedSideJoints | null = null;
  if (current && current.joints) {
    currentJoints = current.joints;
    projected = projectJoints(current.joints, geo);
  }

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (!projected) {
    if (options.showPath !== false && barPath.length > 1) {
      drawBarPath(ctx, geo, barPath, currentTimeMs);
      if (options.stickingPoints && options.stickingPoints.length > 0) {
        drawStickingPoints(
          ctx,
          geo,
          options.stickingPoints,
          currentTimeMs,
          canvasWidth,
          canvasHeight,
          options,
        );
      }
    }
    if (options.seedPoint) {
      const seedCanvasPt = geo.toCanvas(options.seedPoint, false);
      drawBarbellReticle(ctx, seedCanvasPt, geo, options, null, canvasWidth, canvasHeight);
    }
    ctx.restore();
    return;
  }

  const barbellOnly =
    (options.trackingMode === 'barbell' &&
      (isBench(options.liftFamily) || familyKey(options.liftFamily) === 'generic')) ||
    (currentJoints ? isBarbellOnlyJoints(currentJoints) : false);

  if (barbellOnly) {
    if (options.showPath !== false && barPath.length > 1) {
      drawBarPath(ctx, geo, barPath, currentTimeMs);
    }
    if (
      options.showPath !== false &&
      options.stickingPoints &&
      options.stickingPoints.length > 0
    ) {
      drawStickingPoints(
        ctx,
        geo,
        options.stickingPoints,
        currentTimeMs,
        canvasWidth,
        canvasHeight,
        options,
      );
    }
    drawBarbellReticle(ctx, projected.barProxy, geo, options, current, canvasWidth, canvasHeight);
  } else {
    drawGuides(ctx, geo, projected, options);
    if (isSquat(options.liftFamily)) {
      drawDepthLine(ctx, geo, projected, canvasWidth, canvasHeight, options);
    }

    if (options.showPath !== false && barPath.length > 1) {
      drawBarPath(ctx, geo, barPath, currentTimeMs);
    }
    if (
      options.showPath !== false &&
      options.stickingPoints &&
      options.stickingPoints.length > 0
    ) {
      drawStickingPoints(
        ctx,
        geo,
        options.stickingPoints,
        currentTimeMs,
        canvasWidth,
        canvasHeight,
        options,
      );
    }

    if (options.showSkeleton !== false) {
      drawSkeleton(ctx, projected);
    }

    if (options.trackingMode === 'barbell') {
      drawBarbellReticle(ctx, projected.barProxy, geo, options, current, canvasWidth, canvasHeight);
    } else {
      drawBarProxy(ctx, geo, projected.barProxy, options);
    }

    if (current && options.showAngles && !options.compact) {
      drawAnglePills(ctx, canvasWidth, canvasHeight, projected, current, options);
    }
  }

  ctx.restore();
}
