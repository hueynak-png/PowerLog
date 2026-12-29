import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AchievementMedalArt } from './AchievementMedalArt';
import {
  resolveMedalPalette,
  type MedalDesignSpec,
  type MedalSilhouette,
} from './medalThemes';

export interface Medal3DStageProps {
  spec: MedalDesignSpec;
  unlocked: boolean;
  size?: number;
  isDark?: boolean;
  achievedDate?: string | null;
  formattedValue?: string;
  progressPct?: number;
  verifiedLabel?: string;
  lockedLabel?: string;
  flipTrigger?: number;
  onFacingChange?: (facing: 'front' | 'back') => void;
}

type MedalFacing = 'front' | 'back';

/* -------------------------------------------------------------------------- */
/* Tuning constants                                                            */
/* -------------------------------------------------------------------------- */

/** Number of extruded metallic edge slices (11 × 1.2px = 13.2px solid rim). */
const SLICE_COUNT = 11;
/** Z position of the rearmost edge slice. */
const SLICE_Z_START = -6;
/** Distance between consecutive edge slices. */
const SLICE_Z_STEP = 1.2;
/** Z offset of the engraved front / back faces. */
const FACE_Z = 7.5;

const DRAG_Y_SENS = 0.68;
const DRAG_X_SENS = 0.45;
const MAX_TILT = 36;

const IDLE_SWAY_Y = 5;
const IDLE_SWAY_X = 2.5;

const FLIP_SNAP = 0.4;

/* -------------------------------------------------------------------------- */
/* Small pure helpers                                                          */
/* -------------------------------------------------------------------------- */

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

type PolySilhouette = Exclude<MedalSilhouette, 'plate' | 'coin' | 'ring'>;

const SILHOUETTE_POLYGON_POINTS: Record<PolySilhouette, string> = {
  hex: '100,6 182,53 182,147 100,194 18,147 18,53',
  shield: '100,6 176,30 176,116 100,194 24,116 24,30',
  star: '100,6 136,20 168,32 180,64 194,100 180,136 168,168 136,180 100,194 64,180 32,168 20,136 6,100 20,64 32,32 64,20',
  ingot: '44,10 156,10 190,44 190,156 156,190 44,190 10,156 10,44',
};

/**
 * Render a native SVG silhouette matching the 200×200 medal body geometry.
 *
 * Transparent-canvas inline SVG avoids CSS `clip-path` square-corner leaks in
 * Chromium preserve-3d contexts while still allowing gradient fills.
 */
function renderSilhouetteSvgElement(
  silhouette: MedalSilhouette,
  fill: string,
): React.ReactElement {
  if (silhouette === 'plate' || silhouette === 'coin' || silhouette === 'ring') {
    return <circle cx={100} cy={100} r={94} fill={fill} />;
  }
  return <polygon points={SILHOUETTE_POLYGON_POINTS[silhouette]} fill={fill} />;
}

/* -------------------------------------------------------------------------- */
/* Component                                                                   */
/* -------------------------------------------------------------------------- */

export function Medal3DStage({
  spec,
  unlocked,
  size = 220,
  isDark = false,
  achievedDate = null,
  formattedValue,
  progressPct,
  verifiedLabel,
  lockedLabel,
  flipTrigger = 0,
  onFacingChange,
}: Medal3DStageProps) {
  const reactId = useId();
  const instanceId = reactId.replace(/[^a-zA-Z0-9_-]/g, '') || 'stage';
  const palette = resolveMedalPalette(spec, unlocked, isDark);
  const sheenOpacity = unlocked ? 0.30 : 0.10;

  const [dragging, setDragging] = useState<boolean>(false);

  /* ----------------------------- DOM refs ------------------------------- */
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frontSheenGradRef = useRef<SVGLinearGradientElement | null>(null);
  const backSheenGradRef = useRef<SVGLinearGradientElement | null>(null);
  const shadowRef = useRef<HTMLDivElement | null>(null);

  /* --------------------------- Physics refs ----------------------------- */
  const rotYRef = useRef<number>(-32);
  const rotXRef = useRef<number>(10);
  const velYRef = useRef<number>(0);
  const velXRef = useRef<number>(0);
  const targetRotYRef = useRef<number | null>(null);
  const isDraggingRef = useRef<boolean>(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const entranceScaleRef = useRef<number>(0.84);
  const scaleVelRef = useRef<number>(0);
  const idlePhaseRef = useRef<number>(0);
  const swayEnabledRef = useRef<boolean>(true);
  const facingRef = useRef<MedalFacing>('front');

  /* --------------------------- Callback refs ---------------------------- */
  const onFacingChangeRef = useRef<Medal3DStageProps['onFacingChange']>(onFacingChange);
  useEffect(() => {
    onFacingChangeRef.current = onFacingChange;
  }, [onFacingChange]);

  const updateFacing = useCallback((rotY: number) => {
    const facing: MedalFacing =
      Math.cos((rotY * Math.PI) / 180) >= 0 ? 'front' : 'back';
    if (facing !== facingRef.current) {
      facingRef.current = facing;
      const cb = onFacingChangeRef.current;
      if (cb) cb(facing);
    }
  }, []);

  /* ------------------------- Flip trigger helper ------------------------ */
  const triggerFlip = useCallback(() => {
    const current = rotYRef.current;
    const normalized = ((current % 360) + 360) % 360;
    const facingFront = Math.cos((current * Math.PI) / 180) >= 0;
    const targetMod = facingFront ? 180 : 0;
    const delta = ((targetMod - normalized) + 360) % 360;
    targetRotYRef.current = current + delta;
    velYRef.current = 0;
    velXRef.current = 0;
  }, []);

  /* --------------------- Entrance / spec reset effect ------------------- */
  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    swayEnabledRef.current = !prefersReduced;

    if (prefersReduced) {
      rotYRef.current = 0;
      rotXRef.current = 0;
      entranceScaleRef.current = 1;
    } else {
      rotYRef.current = -32;
      rotXRef.current = 10;
      entranceScaleRef.current = 0.84;
    }

    scaleVelRef.current = 0;
    velYRef.current = 0;
    velXRef.current = 0;
    targetRotYRef.current = null;
    isDraggingRef.current = false;
    lastPointerRef.current = null;
    idlePhaseRef.current = 0;
    updateFacing(rotYRef.current);
  }, [spec.id, updateFacing]);

  /* ---------------------------- Flip trigger ---------------------------- */
  const lastFlipRef = useRef<number>(flipTrigger);
  useEffect(() => {
    if (lastFlipRef.current === flipTrigger) return;
    lastFlipRef.current = flipTrigger;
    if (flipTrigger > 0) {
      triggerFlip();
    }
  }, [flipTrigger, triggerFlip]);

  /* ------------------------- Main animation loop ------------------------ */
  useEffect(() => {
    let raf = 0;
    let lastTime =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);

      const delta = now - lastTime;
      lastTime = now;
      // Frame-rate normalised step (1 == 60fps frame).
      const k = clamp(delta / 16.6667, 0.15, 3);

      let rotY = rotYRef.current;
      let rotX = rotXRef.current;
      let velY = velYRef.current;
      let velX = velXRef.current;
      let scale = entranceScaleRef.current;
      let scaleVel = scaleVelRef.current;
      const phase = idlePhaseRef.current + 0.016 * k;

      /* --- Entrance scale spring (slight, premium overshoot) --- */
      if (scale !== 1 || scaleVel !== 0) {
        scaleVel += (1 - scale) * 0.06 * k;
        scaleVel *= Math.pow(0.8, k);
        scale += scaleVel * k;
        if (Math.abs(scale - 1) < 0.0006 && Math.abs(scaleVel) < 0.0006) {
          scale = 1;
          scaleVel = 0;
        }
      }

      const isDragging = isDraggingRef.current;
      const flipTarget = targetRotYRef.current;

      if (isDragging) {
        // Velocity is fed by pointermove; let it bleed away when idle.
        velY *= Math.pow(0.8, k);
        velX *= Math.pow(0.8, k);
      } else if (flipTarget !== null) {
        /* --------------------- Smooth 180° flip --------------------- */
        const diff = flipTarget - rotY;
        rotY += diff * (1 - Math.pow(0.86, k));
        rotX += (0 - rotX) * (1 - Math.pow(0.9, k));
        velY = 0;
        velX = 0;
        if (Math.abs(flipTarget - rotY) < FLIP_SNAP) {
          rotY = flipTarget;
          targetRotYRef.current = null;
        }
      } else {
        /* ------------------- Heavy-metal inertia ------------------- */
        rotY += velY * k;
        rotX += velX * k;
        velY *= Math.pow(0.945, k);
        velX *= Math.pow(0.88, k);
        rotX = clamp(rotX, -MAX_TILT, MAX_TILT);

        /* ---------------------- Idle micro-sway -------------------- */
        if (Math.abs(velY) < 0.08 && Math.abs(velX) < 0.08) {
          if (swayEnabledRef.current) {
            const normalized = ((rotY % 360) + 360) % 360;
            const base = rotY - normalized;
            const frontSide = normalized < 90 || normalized >= 270;
            const restCenter = frontSide
              ? base + (normalized >= 180 ? 360 : 0)
              : base + 180;
            const targetY = restCenter + Math.sin(phase) * IDLE_SWAY_Y;
            const targetX = 4 + Math.sin(phase * 0.62 + 0.9) * IDLE_SWAY_X;
            const ease = 1 - Math.pow(0.92, k);
            rotY += (targetY - rotY) * ease;
            rotX += (targetX - rotX) * ease;
          } else {
            velY = 0;
            velX = 0;
          }
        }
      }

      /* ------------------------ Persist state --------------------- */
      rotYRef.current = rotY;
      rotXRef.current = rotX;
      velYRef.current = velY;
      velXRef.current = velX;
      entranceScaleRef.current = scale;
      scaleVelRef.current = scaleVel;
      idlePhaseRef.current = phase;

      /* ------------------------ DOM transforms -------------------- */
      const stage = stageRef.current;
      if (stage) {
        stage.style.transform =
          `rotateX(${rotX.toFixed(3)}deg) ` +
          `rotateY(${rotY.toFixed(3)}deg) ` +
          `scale(${scale.toFixed(4)})`;
      }

      const absCos = Math.abs(Math.cos((rotY * Math.PI) / 180));

      const shadow = shadowRef.current;
      if (shadow) {
        const shadowScale = 0.45 + 0.55 * absCos;
        shadow.style.transform = `translateX(-50%) scaleX(${shadowScale.toFixed(3)})`;
        shadow.style.opacity = (0.32 + 0.22 * absCos).toFixed(3);
      }

      /* -------------------- Dynamic specular sheen ---------------- */
      const sheenShift = ((rotY % 360) + 360) % 360;
      const sweep = (sheenShift / 360) * Math.PI * 2;
      const bandFront = 50 + Math.sin(sweep) * 44;
      const bandBack = 100 - bandFront;
      const angleFront = 105 + sheenShift * 0.8 + rotX * 1.25;
      const angleBack = 105 - sheenShift * 0.8 - rotX * 1.25;
      const shiftFront = (bandFront - 50) * 1.8;
      const shiftBack = (bandBack - 50) * 1.8;

      const frontGrad = frontSheenGradRef.current;
      if (frontGrad) {
        frontGrad.setAttribute(
          'gradientTransform',
          `rotate(${angleFront.toFixed(1)} 100 100) translate(${shiftFront.toFixed(1)} 0)`,
        );
      }

      const backGrad = backSheenGradRef.current;
      if (backGrad) {
        backGrad.setAttribute(
          'gradientTransform',
          `rotate(${angleBack.toFixed(1)} 100 100) translate(${shiftBack.toFixed(1)} 0)`,
        );
      }

      /* ------------------------- Facing callback ------------------ */
      updateFacing(rotY);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [updateFacing]);

  /* --------------------------- Pointer handlers ------------------------- */
  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* pointer capture unsupported — dragging still works */
    }
    isDraggingRef.current = true;
    targetRotYRef.current = null;
    velYRef.current = 0;
    velXRef.current = 0;
    lastPointerRef.current = { x: e.clientX, y: e.clientY };
    setDragging(true);
  }, []);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!isDraggingRef.current) return;
      const last = lastPointerRef.current;
      if (!last) return;

      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      if (dx === 0 && dy === 0) return;

      lastPointerRef.current = { x: e.clientX, y: e.clientY };

      const appliedY = dx * DRAG_Y_SENS;
      const appliedX = -dy * DRAG_X_SENS;

      rotYRef.current += appliedY;
      rotXRef.current = clamp(rotXRef.current + appliedX, -MAX_TILT, MAX_TILT);
      updateFacing(rotYRef.current);

      velYRef.current = velYRef.current * 0.35 + appliedY * 0.65;
      velXRef.current = velXRef.current * 0.35 + appliedX * 0.65;
    },
    [updateFacing],
  );

  const endDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    lastPointerRef.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* nothing to release */
    }
  }, []);

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      triggerFlip();
    },
    [triggerFlip],
  );

  /* ------------------------------- Markup ------------------------------- */
  const slices: React.ReactElement[] = [];
  for (let i = 0; i < SLICE_COUNT; i += 1) {
    const z = SLICE_Z_START + i * SLICE_Z_STEP;
    const gradientId = `medal-rim-${instanceId}-${spec.id}-${i}`;
    const isEven = i % 2 === 0;
    slices.push(
      <svg
        key={`stage3d-slice-${i}`}
        width={size}
        height={size}
        viewBox="0 0 200 200"
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          transform: `translateZ(${z.toFixed(2)}px)`,
          pointerEvents: 'none',
          overflow: 'visible',
        }}
      >
        <defs>
          <linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
            {isEven ? (
              <>
                <stop offset="0%" stopColor={palette.bevelLight} />
                <stop offset="35%" stopColor={palette.rimEdge} />
                <stop offset="70%" stopColor={palette.rimEdgeDark} />
                <stop offset="100%" stopColor={palette.rimEdge} />
              </>
            ) : (
              <>
                <stop offset="0%" stopColor={palette.rimEdge} />
                <stop offset="35%" stopColor={palette.rimEdgeDark} />
                <stop offset="70%" stopColor={palette.rimEdge} />
                <stop offset="100%" stopColor={palette.bevelLight} />
              </>
            )}
          </linearGradient>
        </defs>
        {renderSilhouetteSvgElement(spec.silhouette, `url(#${gradientId})`)}
      </svg>,
    );
  }

  const frontSheenId = `medal-sheen-front-${instanceId}-${spec.id}`;
  const backSheenId = `medal-sheen-back-${instanceId}-${spec.id}`;

  const faceContainerBase: React.CSSProperties = {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    backfaceVisibility: 'hidden',
    WebkitBackfaceVisibility: 'hidden',
  };

  const artProps = {
    spec,
    unlocked,
    isDark,
    size,
    mode: '3d' as const,
    uidPrefix: 'stage3d',
    achievedDate,
    formattedValue,
    progressPct,
    verifiedLabel,
    lockedLabel,
  };

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={handleDoubleClick}
      style={{
        position: 'relative',
        width: size,
        height: size + 18,
        perspective: `${Math.round(size * 5)}px`,
        perspectiveOrigin: '50% 45%',
        touchAction: 'none',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        WebkitTapHighlightColor: 'transparent',
        cursor: dragging ? 'grabbing' : 'grab',
      }}
    >
      <div
        ref={stageRef}
        style={{
          position: 'relative',
          width: size,
          height: size,
          transformStyle: 'preserve-3d',
          transform: 'rotateX(10deg) rotateY(-32deg) scale(0.84)',
          willChange: 'transform',
        }}
      >
        {/* --- Extruded forged-metal rim (11 slices, -6px → +6px) --- */}
        {slices}

        {/* ------------------------------ Front ---------------------- */}
        <div
          style={{
            ...faceContainerBase,
            transform: `translateZ(${FACE_Z}px)`,
          }}
        >
          <AchievementMedalArt {...artProps} side="front" />
          <svg
            width={size}
            height={size}
            viewBox="0 0 200 200"
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              opacity: sheenOpacity,
              mixBlendMode: 'screen',
            }}
          >
            <defs>
              <linearGradient
                ref={frontSheenGradRef}
                id={frontSheenId}
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1="0"
                x2="200"
                y2="200"
              >
                <stop offset="0%" stopColor={palette.sheenColor} stopOpacity={0} />
                <stop offset="30%" stopColor={palette.sheenColor} stopOpacity={0} />
                <stop offset="41%" stopColor={palette.sheenColor} stopOpacity={0.22} />
                <stop offset="46%" stopColor={palette.sheenColor} stopOpacity={0.95} />
                <stop offset="51%" stopColor={palette.sheenColor} stopOpacity={0.15} />
                <stop offset="57%" stopColor={palette.sheenColor} stopOpacity={0.42} />
                <stop offset="64%" stopColor={palette.sheenColor} stopOpacity={0} />
                <stop offset="100%" stopColor={palette.sheenColor} stopOpacity={0} />
              </linearGradient>
            </defs>
            {renderSilhouetteSvgElement(spec.silhouette, `url(#${frontSheenId})`)}
          </svg>
        </div>

        {/* ------------------------------- Back ---------------------- */}
        <div
          style={{
            ...faceContainerBase,
            transform: `rotateY(180deg) translateZ(${FACE_Z}px)`,
          }}
        >
          <AchievementMedalArt {...artProps} side="back" />
          <svg
            width={size}
            height={size}
            viewBox="0 0 200 200"
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              opacity: unlocked ? 0.16 : 0.08,
            }}
          >
            <defs>
              <linearGradient
                ref={backSheenGradRef}
                id={backSheenId}
                gradientUnits="userSpaceOnUse"
                x1="0"
                y1="0"
                x2="200"
                y2="200"
              >
                <stop offset="0%" stopColor={palette.sheenColor} stopOpacity={0} />
                <stop offset="22%" stopColor={palette.sheenColor} stopOpacity={0.55} />
                <stop offset="50%" stopColor={palette.sheenColor} stopOpacity={1} />
                <stop offset="78%" stopColor={palette.sheenColor} stopOpacity={0.55} />
                <stop offset="100%" stopColor={palette.sheenColor} stopOpacity={0} />
              </linearGradient>
            </defs>
            {renderSilhouetteSvgElement(spec.silhouette, `url(#${backSheenId})`)}
          </svg>
        </div>
      </div>

      {/* ------------------------ Soft floor shadow --------------------- */}
      <div
        ref={shadowRef}
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: '50%',
          top: size + 2,
          width: size * 0.62,
          height: 14,
          borderRadius: '50%',
          background:
            'radial-gradient(ellipse at center, rgba(2, 6, 23, 0.44) 0%, ' +
            'rgba(2, 6, 23, 0.20) 45%, rgba(2, 6, 23, 0) 72%)',
          transform: 'translateX(-50%) scaleX(1)',
          pointerEvents: 'none',
          willChange: 'transform, opacity',
        }}
      />
    </div>
  );
}
