/**
 * Off-main-thread Barbell Patch Tracking Worker (Blob Worker).
 *
 * Ports the exact RGB + ZNCC + parabolic sub-pixel + wide re-acquisition
 * algorithm from `BarbellPatchTracker` (`barbellTracker.ts`) into a
 * self-contained Blob Worker so Expo/Metro web static export works with zero
 * custom bundler plugins, keeps the main thread smooth, and matches
 * `BarbellPatchTracker` accuracy on colored IPF plates in busy gyms.
 * Automatically falls back to main-thread `BarbellPatchTracker` when `Worker`
 * or `Blob` is unavailable (e.g. Jest/Node or strict CSP).
 */

import {
  BarbellPatchTracker,
  type BarbellPatchTrackerOptions,
  type TrackStepResult,
  type RgbaFrame,
} from './barbellTracker';

export interface AsyncBarbellTracker {
  readonly isWorkerBacked: boolean;
  initialize(frame: RgbaFrame, seedX: number, seedY: number): Promise<boolean>;
  track(frame: RgbaFrame, timeMs: number): Promise<TrackStepResult>;
  resetToSeed(): Promise<void>;
  dispose(): void;
}

export const BARBELL_WORKER_SCRIPT = `
'use strict';

let state = null;

function clamp(v, lo, hi) {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function buildOffsets(patchRadius, stride) {
  const offs = [];
  for (let o = -patchRadius; o <= patchRadius; o += stride) {
    offs.push(o);
  }
  let maxOff = 0;
  for (let i = 0; i < offs.length; i++) {
    const abs = Math.abs(offs[i]);
    if (abs > maxOff) maxOff = abs;
  }
  return { offsets: new Int32Array(offs), maxOffset: maxOff, sampleCount: offs.length * offs.length };
}

function minCenterX(w, r) {
  const max = w - 1 - r;
  return max < r ? Math.floor((w - 1) / 2) : r;
}
function maxCenterX(w, r) {
  const max = w - 1 - r;
  return max < r ? Math.floor((w - 1) / 2) : max;
}
function minCenterY(h, r) {
  const max = h - 1 - r;
  return max < r ? Math.floor((h - 1) / 2) : r;
}
function maxCenterY(h, r) {
  const max = h - 1 - r;
  return max < r ? Math.floor((h - 1) / 2) : max;
}
function clampSeedX(w, r, v) {
  const lo = minCenterX(w, r);
  const hi = maxCenterX(w, r);
  const rv = Number.isFinite(v) ? Math.round(v) : lo;
  return clamp(rv, lo, hi);
}
function clampSeedY(h, r, v) {
  const lo = minCenterY(h, r);
  const hi = maxCenterY(h, r);
  const rv = Number.isFinite(v) ? Math.round(v) : lo;
  return clamp(rv, lo, hi);
}
function clampFloatX(w, r, v) {
  const lo = minCenterX(w, r);
  const hi = maxCenterX(w, r);
  return clamp(Number.isFinite(v) ? v : lo, lo, hi);
}
function clampFloatY(h, r, v) {
  const lo = minCenterY(h, r);
  const hi = maxCenterY(h, r);
  return clamp(Number.isFinite(v) ? v : lo, lo, hi);
}

function extractPatch(data, width, height, cx, cy, offsets, maxOff, sampleCount) {
  const count = offsets.length;
  const n = sampleCount;
  const luma = new Float32Array(n);
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);

  const safe = cx >= maxOff && cx <= width - 1 - maxOff && cy >= maxOff && cy <= height - 1 - maxOff;
  let sumL = 0;
  let idx = 0;

  for (let yi = 0; yi < count; yi++) {
    const oy = offsets[yi];
    for (let xi = 0; xi < count; xi++) {
      const ox = offsets[xi];
      let px = cx + ox;
      let py = cy + oy;
      if (!safe) {
        if (px < 0) px = 0;
        else if (px >= width) px = width - 1;
        if (py < 0) py = 0;
        else if (py >= height) py = height - 1;
      }
      const i4 = (py * width + px) * 4;
      const cr = data[i4];
      const cg = data[i4 + 1];
      const cb = data[i4 + 2];
      const cl = 0.299 * cr + 0.587 * cg + 0.114 * cb;
      r[idx] = cr;
      g[idx] = cg;
      b[idx] = cb;
      luma[idx] = cl;
      sumL += cl;
      idx++;
    }
  }

  const meanL = sumL / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const v = luma[i] - meanL;
    luma[i] = v;
    sq += v * v;
  }
  const norm = Math.sqrt(sq);
  const lumaNorm = norm > 1e-5 ? norm : 0;
  if (lumaNorm > 0) {
    const inv = 1 / norm;
    for (let i = 0; i < n; i++) luma[i] *= inv;
  } else {
    luma.fill(0);
  }

  return { luma, r, g, b, lumaNorm };
}

function clonePatch(p) {
  return {
    luma: new Float32Array(p.luma),
    r: new Float32Array(p.r),
    g: new Float32Array(p.g),
    b: new Float32Array(p.b),
    lumaNorm: p.lumaNorm,
  };
}

function adaptRecent(recent, matched, n) {
  const beta = 0.85;
  const alpha = 0.15;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    recent.luma[i] = beta * recent.luma[i] + alpha * matched.luma[i];
    recent.r[i] = beta * recent.r[i] + alpha * matched.r[i];
    recent.g[i] = beta * recent.g[i] + alpha * matched.g[i];
    recent.b[i] = beta * recent.b[i] + alpha * matched.b[i];
    sq += recent.luma[i] * recent.luma[i];
  }
  const norm = Math.sqrt(sq);
  if (norm > 1e-5) {
    const inv = 1 / norm;
    for (let i = 0; i < n; i++) recent.luma[i] *= inv;
    recent.lumaNorm = norm;
  } else {
    recent.luma.fill(0);
    recent.lumaNorm = 0;
  }
}

function scoreAt(st, data, width, height, cx, cy) {
  const anchor = st.anchorPatch;
  if (!anchor) return 0;
  const recent = st.recentPatch;
  const useRecent = !st.recentIsAnchor && recent !== null;

  const offsets = st.offsets;
  const count = offsets.length;
  const n = st.sampleCount;
  const maxOff = st.maxOffset;

  const al = anchor.luma;
  const ar = anchor.r;
  const ag = anchor.g;
  const ab = anchor.b;

  let sumC = 0;
  let sumC2 = 0;
  let sumPCa = 0;
  let sumAbsA = 0;
  let sumPCr = 0;
  let sumAbsR = 0;

  const safe = cx >= maxOff && cx <= width - 1 - maxOff && cy >= maxOff && cy <= height - 1 - maxOff;
  let idx = 0;

  if (useRecent && recent) {
    const rl = recent.luma;
    const rr = recent.r;
    const rg = recent.g;
    const rb = recent.b;

    for (let yi = 0; yi < count; yi++) {
      const oy = offsets[yi];
      for (let xi = 0; xi < count; xi++) {
        const ox = offsets[xi];
        let px = cx + ox;
        let py = cy + oy;
        if (!safe) {
          if (px < 0) px = 0;
          else if (px >= width) px = width - 1;
          if (py < 0) py = 0;
          else if (py >= height) py = height - 1;
        }
        const i4 = (py * width + px) * 4;
        const cr = data[i4];
        const cg = data[i4 + 1];
        const cb = data[i4 + 2];
        const cl = 0.299 * cr + 0.587 * cg + 0.114 * cb;

        sumC += cl;
        sumC2 += cl * cl;
        sumPCa += al[idx] * cl;
        sumPCr += rl[idx] * cl;
        sumAbsA += Math.abs(cr - ar[idx]) + Math.abs(cg - ag[idx]) + Math.abs(cb - ab[idx]);
        sumAbsR += Math.abs(cr - rr[idx]) + Math.abs(cg - rg[idx]) + Math.abs(cb - rb[idx]);
        idx++;
      }
    }
  } else {
    for (let yi = 0; yi < count; yi++) {
      const oy = offsets[yi];
      for (let xi = 0; xi < count; xi++) {
        const ox = offsets[xi];
        let px = cx + ox;
        let py = cy + oy;
        if (!safe) {
          if (px < 0) px = 0;
          else if (px >= width) px = width - 1;
          if (py < 0) py = 0;
          else if (py >= height) py = height - 1;
        }
        const i4 = (py * width + px) * 4;
        const cr = data[i4];
        const cg = data[i4 + 1];
        const cb = data[i4 + 2];
        const cl = 0.299 * cr + 0.587 * cg + 0.114 * cb;

        sumC += cl;
        sumC2 += cl * cl;
        sumPCa += al[idx] * cl;
        sumAbsA += Math.abs(cr - ar[idx]) + Math.abs(cg - ag[idx]) + Math.abs(cb - ab[idx]);
        idx++;
      }
    }
  }

  const meanC = sumC / n;
  let varC = sumC2 - n * meanC * meanC;
  if (varC < 0) varC = 0;
  const varValid = varC > 1e-6;
  const invSqrtVar = varValid ? 1 / Math.sqrt(varC) : 0;

  let znccA = 0;
  if (varValid && anchor.lumaNorm > 1e-4) {
    znccA = clamp(sumPCa * invSqrtVar, -1, 1);
  }
  const rgbA = clamp(1 - sumAbsA / (3 * n * 95), 0, 1);
  const scoreA = anchor.lumaNorm <= 1e-4
    ? 0.15 * 0.5 + 0.85 * rgbA
    : 0.55 * (0.5 * (znccA + 1)) + 0.45 * rgbA;

  if (!useRecent || !recent) return scoreA;

  let znccR = 0;
  if (varValid && recent.lumaNorm > 1e-4) {
    znccR = clamp(sumPCr * invSqrtVar, -1, 1);
  }
  const rgbR = clamp(1 - sumAbsR / (3 * n * 95), 0, 1);
  const scoreR = recent.lumaNorm <= 1e-4
    ? 0.15 * 0.5 + 0.85 * rgbR
    : 0.55 * (0.5 * (znccR + 1)) + 0.45 * rgbR;

  return 0.7 * scoreA + 0.3 * scoreR;
}

function searchGrid(st, data, width, height, centerX, centerY, radius, step) {
  const loX = minCenterX(width, st.patchRadius);
  const hiX = maxCenterX(width, st.patchRadius);
  const loY = minCenterY(height, st.patchRadius);
  const hiY = maxCenterY(height, st.patchRadius);

  const baseX = clamp(Number.isFinite(centerX) ? Math.round(centerX) : loX, loX, hiX);
  const baseY = clamp(Number.isFinite(centerY) ? Math.round(centerY) : loY, loY, hiY);
  const r = Math.max(0, Math.floor(radius));
  const s = Math.max(1, Math.floor(step));
  const kMax = Math.floor(r / s);

  let bestScore = -Infinity;
  let bestX = baseX;
  let bestY = baseY;

  for (let ky = -kMax; ky <= kMax; ky++) {
    const cy = clamp(baseY + ky * s, loY, hiY);
    for (let kx = -kMax; kx <= kMax; kx++) {
      const cx = clamp(baseX + kx * s, loX, hiX);
      const sc = scoreAt(st, data, width, height, cx, cy);
      if (sc > bestScore) {
        bestScore = sc;
        bestX = cx;
        bestY = cy;
      }
    }
  }
  if (bestScore === -Infinity) bestScore = 0;
  return { x: bestX, y: bestY, score: bestScore };
}

self.onmessage = function(event) {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'init') {
    const data = new Uint8ClampedArray(msg.buffer);
    const w = msg.width;
    const h = msg.height;
    if (!(w > 0) || !(h > 0) || data.length < w * h * 4) {
      state = null;
      self.postMessage({ id: msg.id, ok: false });
      return;
    }

    let patchRadius = Number.isFinite(msg.patchRadius) && msg.patchRadius >= 1 ? Math.floor(msg.patchRadius) : 12;
    let searchRadius = Number.isFinite(msg.searchRadius) && msg.searchRadius >= 1 ? Math.floor(msg.searchRadius) : 26;
    let stride = Number.isFinite(msg.stride) && msg.stride >= 1 ? Math.floor(msg.stride) : 2;
    if (stride > patchRadius * 2) stride = Math.max(1, patchRadius * 2);
    const minScore = Number.isFinite(msg.minScore) ? msg.minScore : 0.42;

    const { offsets, maxOffset, sampleCount } = buildOffsets(patchRadius, stride);
    const sx = clampSeedX(w, patchRadius, msg.seedX);
    const sy = clampSeedY(h, patchRadius, msg.seedY);
    const anchor = extractPatch(data, w, h, sx, sy, offsets, maxOffset, sampleCount);

    state = {
      patchRadius,
      searchRadius,
      minScore,
      offsets,
      maxOffset,
      sampleCount,
      anchorPatch: anchor,
      recentPatch: clonePatch(anchor),
      recentIsAnchor: true,
      consecutiveOccluded: 0,
      seedX: sx,
      seedY: sy,
      lastX: sx,
      lastY: sy,
      vx: 0,
      vy: 0,
    };
    self.postMessage({ id: msg.id, ok: true });
    return;
  }

  if (msg.type === 'reset') {
    if (state && state.anchorPatch) {
      state.lastX = state.seedX;
      state.lastY = state.seedY;
      state.vx = 0;
      state.vy = 0;
      state.recentPatch = clonePatch(state.anchorPatch);
      state.recentIsAnchor = true;
      state.consecutiveOccluded = 0;
    }
    self.postMessage({ id: msg.id, ok: true });
    return;
  }

  if (msg.type === 'track') {
    if (!state || !state.anchorPatch || !state.recentPatch) {
      self.postMessage({ id: msg.id, result: { x: 0, y: 0, score: 0, occluded: true } });
      return;
    }
    const data = new Uint8ClampedArray(msg.buffer);
    const w = msg.width;
    const h = msg.height;
    if (!(w > 0) || !(h > 0) || data.length < w * h * 4) {
      state.consecutiveOccluded++;
      self.postMessage({ id: msg.id, result: { x: state.lastX, y: state.lastY, score: 0, occluded: true } });
      return;
    }

    const vxStep = clamp(state.vx * 0.45, -14, 14);
    const vyStep = clamp(state.vy * 0.45, -14, 14);
    const predX = clampFloatX(w, state.patchRadius, state.lastX + vxStep);
    const predY = clampFloatY(h, state.patchRadius, state.lastY + vyStep);

    let best = searchGrid(state, data, w, h, predX, predY, state.searchRadius, 2);
    best = searchGrid(state, data, w, h, best.x, best.y, 2, 1);

    if (best.score < state.minScore) {
      let alt;
      if (state.consecutiveOccluded >= 2) {
        const wideRadius = Math.round(Math.min(Math.max(w, h) * 0.35, state.searchRadius * 2.6));
        alt = searchGrid(state, data, w, h, state.lastX, state.lastY, Math.max(2, wideRadius), 4);
        alt = searchGrid(state, data, w, h, alt.x, alt.y, 2, 1);
      } else {
        const wideRadius = Math.max(2, Math.round(state.searchRadius * 1.6));
        alt = searchGrid(state, data, w, h, state.lastX, state.lastY, wideRadius, 3);
        alt = searchGrid(state, data, w, h, alt.x, alt.y, 2, 1);
      }
      if (alt.score > best.score) best = alt;
    }

    const bx = best.x;
    const by = best.y;
    const baseScore = best.score;
    const loX = minCenterX(w, state.patchRadius);
    const hiX = maxCenterX(w, state.patchRadius);
    const loY = minCenterY(h, state.patchRadius);
    const hiY = maxCenterY(h, state.patchRadius);

    let offsetX = 0;
    let offsetY = 0;

    if (bx - 1 >= loX && bx + 1 <= hiX) {
      const sL = scoreAt(state, data, w, h, bx - 1, by);
      const sR = scoreAt(state, data, w, h, bx + 1, by);
      const denom = sL - 2 * baseScore + sR;
      if (denom < -1e-7) {
        const off = clamp((0.5 * (sL - sR)) / denom, -0.5, 0.5);
        if (Number.isFinite(off)) offsetX = off;
      }
    }

    if (by - 1 >= loY && by + 1 <= hiY) {
      const sU = scoreAt(state, data, w, h, bx, by - 1);
      const sD = scoreAt(state, data, w, h, bx, by + 1);
      const denom = sU - 2 * baseScore + sD;
      if (denom < -1e-7) {
        const off = clamp((0.5 * (sU - sD)) / denom, -0.5, 0.5);
        if (Number.isFinite(off)) offsetY = off;
      }
    }

    if (baseScore < state.minScore) {
      state.consecutiveOccluded++;
      state.vx *= 0.5;
      state.vy *= 0.5;
      self.postMessage({
        id: msg.id,
        result: { x: state.lastX, y: state.lastY, score: baseScore, occluded: true },
      });
      return;
    }

    state.consecutiveOccluded = 0;

    const nextX = clampFloatX(w, state.patchRadius, bx + offsetX);
    const nextY = clampFloatY(h, state.patchRadius, by + offsetY);
    state.vx = nextX - state.lastX;
    state.vy = nextY - state.lastY;
    state.lastX = nextX;
    state.lastY = nextY;

    if (baseScore >= 0.78) {
      const mx = clampSeedX(w, state.patchRadius, nextX);
      const my = clampSeedY(h, state.patchRadius, nextY);
      const matched = extractPatch(data, w, h, mx, my, state.offsets, state.maxOffset, state.sampleCount);
      adaptRecent(state.recentPatch, matched, state.sampleCount);
      state.recentIsAnchor = false;
    }

    self.postMessage({
      id: msg.id,
      result: { x: nextX, y: nextY, score: baseScore, occluded: false },
    });
  }
};
`;

function canUseBlobWorker(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  );
}

export function createAsyncBarbellTracker(
  options: BarbellPatchTrackerOptions = {},
): AsyncBarbellTracker {
  if (canUseBlobWorker()) {
    try {
      const blob = new Blob([BARBELL_WORKER_SCRIPT], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new Worker(blobUrl);
      let nextId = 1;
      const pending = new Map<number, (payload: any) => void>();

      worker.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (!data || typeof data.id !== 'number') return;
        const resolver = pending.get(data.id);
        if (resolver) {
          pending.delete(data.id);
          resolver(data);
        }
      };

      const send = (payload: Record<string, unknown>, transfer?: Transferable[]): Promise<any> =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, resolve);
          try {
            worker.postMessage({ ...payload, id }, transfer ?? []);
          } catch (err) {
            pending.delete(id);
            reject(err);
          }
        });

      return {
        isWorkerBacked: true,
        async initialize(frame: RgbaFrame, seedX: number, seedY: number): Promise<boolean> {
          const copy = new Uint8ClampedArray(frame.data);
          const resp = await send(
            {
              type: 'init',
              buffer: copy.buffer,
              width: frame.width,
              height: frame.height,
              seedX,
              seedY,
              patchRadius: options.patchRadius ?? 12,
              searchRadius: options.searchRadius ?? 26,
              stride: options.stride ?? 2,
              minScore: options.minScore ?? 0.42,
            },
            [copy.buffer],
          );
          return Boolean(resp?.ok);
        },
        async track(frame: RgbaFrame, timeMs: number): Promise<TrackStepResult> {
          const copy = new Uint8ClampedArray(frame.data);
          const resp = await send(
            {
              type: 'track',
              buffer: copy.buffer,
              width: frame.width,
              height: frame.height,
              timeMs,
            },
            [copy.buffer],
          );
          return (resp?.result ?? { x: 0, y: 0, score: 0, occluded: true }) as TrackStepResult;
        },
        async resetToSeed(): Promise<void> {
          await send({ type: 'reset' });
        },
        dispose(): void {
          pending.clear();
          try {
            worker.terminate();
          } catch {
            // ignore
          }
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // ignore
          }
        },
      };
    } catch {
      // Fall back cleanly to synchronous tracker when Worker creation is blocked by CSP.
    }
  }

  const fallback = new BarbellPatchTracker(options);
  return {
    isWorkerBacked: false,
    async initialize(frame: RgbaFrame, seedX: number, seedY: number): Promise<boolean> {
      return fallback.initialize(frame, seedX, seedY);
    },
    async track(frame: RgbaFrame, timeMs: number): Promise<TrackStepResult> {
      return fallback.track(frame, timeMs);
    },
    async resetToSeed(): Promise<void> {
      fallback.resetToSeed();
    },
    dispose(): void {
      // no-op
    },
  };
}
