export interface RgbaFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface BarbellPatchTrackerOptions {
  patchRadius?: number;
  searchRadius?: number;
  stride?: number;
  minScore?: number;
}

export interface TrackStepResult {
  x: number;
  y: number;
  score: number;
  occluded: boolean;
}

interface PatchFeatures {
  luma: Float32Array;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  meanR: number;
  meanG: number;
  meanB: number;
  chromaR: number;
  chromaG: number;
  chromaB: number;
  lumaNorm: number;
}

interface SearchResult {
  x: number;
  y: number;
  score: number;
}

function clamp(value: number, lo: number, hi: number): number {
  if (value < lo) return lo;
  if (value > hi) return hi;
  return value;
}

export class BarbellPatchTracker {
  private readonly patchRadius: number;
  private readonly searchRadius: number;
  private readonly minScore: number;
  private readonly offsets: Int32Array;
  private readonly maxOffset: number;
  private readonly sampleCount: number;

  private anchorPatch: PatchFeatures | null = null;
  private recentPatch: PatchFeatures | null = null;
  private recentIsAnchor = true;
  private initialized = false;
  private consecutiveOccluded = 0;

  private seedX = 0;
  private seedY = 0;
  private lastX = 0;
  private lastY = 0;
  private vx = 0;
  private vy = 0;
  private lastTimeMs: number | null = null;

  constructor(options: BarbellPatchTrackerOptions = {}) {
    const opts = options || {};

    let patchRadius = opts.patchRadius !== undefined ? Number(opts.patchRadius) : 12;
    if (!Number.isFinite(patchRadius) || patchRadius < 1) patchRadius = 12;
    patchRadius = Math.floor(patchRadius);

    let searchRadius = opts.searchRadius !== undefined ? Number(opts.searchRadius) : 26;
    if (!Number.isFinite(searchRadius) || searchRadius < 1) searchRadius = 26;
    searchRadius = Math.floor(searchRadius);

    let stride = opts.stride !== undefined ? Number(opts.stride) : 2;
    if (!Number.isFinite(stride) || stride < 1) stride = 2;
    stride = Math.floor(stride);
    if (stride > patchRadius * 2) stride = Math.max(1, patchRadius * 2);

    let minScore = opts.minScore !== undefined ? Number(opts.minScore) : 0.42;
    if (!Number.isFinite(minScore)) minScore = 0.42;

    this.patchRadius = patchRadius;
    this.searchRadius = searchRadius;
    this.minScore = minScore;

    const offs: number[] = [];
    for (let o = -patchRadius; o <= patchRadius; o += stride) {
      offs.push(o);
    }

    let maxOff = 0;
    for (let i = 0; i < offs.length; i++) {
      const abs = Math.abs(offs[i]);
      if (abs > maxOff) maxOff = abs;
    }

    this.offsets = new Int32Array(offs);
    this.maxOffset = maxOff;
    this.sampleCount = offs.length * offs.length;
  }

  get lastTimestampMs(): number | null {
    return this.lastTimeMs;
  }

  initialize(frame: RgbaFrame, seedX: number, seedY: number): boolean {
    if (!this.isValidFrame(frame)) {
      this.initialized = false;
      this.anchorPatch = null;
      this.recentPatch = null;
      this.recentIsAnchor = true;
      this.consecutiveOccluded = 0;
      return false;
    }

    const sx = this.clampSeedX(frame, seedX);
    const sy = this.clampSeedY(frame, seedY);

    const anchor = this.extractPatch(frame, sx, sy);
    this.anchorPatch = anchor;
    this.recentPatch = this.clonePatch(anchor);
    this.recentIsAnchor = true;
    this.consecutiveOccluded = 0;

    this.seedX = sx;
    this.seedY = sy;
    this.lastX = sx;
    this.lastY = sy;
    this.vx = 0;
    this.vy = 0;
    this.lastTimeMs = null;
    this.initialized = true;

    return true;
  }

  track(frame: RgbaFrame, timestampMs?: number): TrackStepResult {
    if (
      !this.initialized ||
      !this.anchorPatch ||
      !this.recentPatch ||
      !this.isValidFrame(frame)
    ) {
      this.consecutiveOccluded++;
      return { x: this.lastX, y: this.lastY, score: 0, occluded: true };
    }

    if (typeof timestampMs === 'number' && Number.isFinite(timestampMs)) {
      this.lastTimeMs = timestampMs;
    }

    const vxStep = clamp(this.vx * 0.45, -14, 14);
    const vyStep = clamp(this.vy * 0.45, -14, 14);
    const predX = this.clampFloatX(frame, this.lastX + vxStep);
    const predY = this.clampFloatY(frame, this.lastY + vyStep);

    let best = this.searchGrid(frame, predX, predY, this.searchRadius, 2);
    best = this.searchGrid(frame, best.x, best.y, 2, 1);

    if (best.score < this.minScore) {
      let alt: SearchResult;
      if (this.consecutiveOccluded >= 2) {
        const wideRadius = Math.round(
          Math.min(
            Math.max(frame.width, frame.height) * 0.35,
            this.searchRadius * 2.6
          )
        );
        alt = this.searchGrid(frame, this.lastX, this.lastY, Math.max(2, wideRadius), 4);
        alt = this.searchGrid(frame, alt.x, alt.y, 2, 1);
      } else {
        const wideRadius = Math.max(2, Math.round(this.searchRadius * 1.6));
        alt = this.searchGrid(frame, this.lastX, this.lastY, wideRadius, 3);
        alt = this.searchGrid(frame, alt.x, alt.y, 2, 1);
      }
      if (alt.score > best.score) {
        best = alt;
      }
    }

    const bx = best.x;
    const by = best.y;
    const baseScore = best.score;
    const loX = this.minCenterX(frame);
    const hiX = this.maxCenterX(frame);
    const loY = this.minCenterY(frame);
    const hiY = this.maxCenterY(frame);

    let offsetX = 0;
    let offsetY = 0;

    if (bx - 1 >= loX && bx + 1 <= hiX) {
      const sL = this.scoreAt(frame, bx - 1, by);
      const sR = this.scoreAt(frame, bx + 1, by);
      const denom = sL - 2 * baseScore + sR;
      if (denom < -1e-7) {
        let off = (0.5 * (sL - sR)) / denom;
        if (off > 0.5) off = 0.5;
        else if (off < -0.5) off = -0.5;
        if (Number.isFinite(off)) offsetX = off;
      }
    }

    if (by - 1 >= loY && by + 1 <= hiY) {
      const sU = this.scoreAt(frame, bx, by - 1);
      const sD = this.scoreAt(frame, bx, by + 1);
      const denom = sU - 2 * baseScore + sD;
      if (denom < -1e-7) {
        let off = (0.5 * (sU - sD)) / denom;
        if (off > 0.5) off = 0.5;
        else if (off < -0.5) off = -0.5;
        if (Number.isFinite(off)) offsetY = off;
      }
    }

    if (baseScore < this.minScore) {
      this.consecutiveOccluded++;
      this.vx *= 0.5;
      this.vy *= 0.5;
      return { x: this.lastX, y: this.lastY, score: baseScore, occluded: true };
    }

    this.consecutiveOccluded = 0;

    const nextX = this.clampFloatX(frame, bx + offsetX);
    const nextY = this.clampFloatY(frame, by + offsetY);
    const prevX = this.lastX;
    const prevY = this.lastY;

    this.vx = nextX - prevX;
    this.vy = nextY - prevY;
    this.lastX = nextX;
    this.lastY = nextY;

    if (baseScore >= 0.78) {
      const mx = this.clampSeedX(frame, nextX);
      const my = this.clampSeedY(frame, nextY);
      const matched = this.extractPatch(frame, mx, my);
      this.adaptRecent(matched);
    }

    return { x: nextX, y: nextY, score: baseScore, occluded: false };
  }

  resetVelocity(): void {
    this.vx = 0;
    this.vy = 0;
  }

  resetToSeed(): void {
    this.vx = 0;
    this.vy = 0;
    this.lastTimeMs = null;
    this.consecutiveOccluded = 0;

    if (!this.initialized || !this.anchorPatch) return;

    this.lastX = this.seedX;
    this.lastY = this.seedY;
    this.recentPatch = this.clonePatch(this.anchorPatch);
    this.recentIsAnchor = true;
  }

  private isValidFrame(frame: RgbaFrame): boolean {
    if (!frame) return false;
    const w = frame.width;
    const h = frame.height;
    if (!(w > 0) || !(h > 0)) return false;
    if (!frame.data) return false;
    return frame.data.length >= w * h * 4;
  }

  private minCenterX(frame: RgbaFrame): number {
    const r = this.patchRadius;
    const max = frame.width - 1 - r;
    if (max < r) return Math.floor((frame.width - 1) / 2);
    return r;
  }

  private maxCenterX(frame: RgbaFrame): number {
    const r = this.patchRadius;
    const max = frame.width - 1 - r;
    if (max < r) return Math.floor((frame.width - 1) / 2);
    return max;
  }

  private minCenterY(frame: RgbaFrame): number {
    const r = this.patchRadius;
    const max = frame.height - 1 - r;
    if (max < r) return Math.floor((frame.height - 1) / 2);
    return r;
  }

  private maxCenterY(frame: RgbaFrame): number {
    const r = this.patchRadius;
    const max = frame.height - 1 - r;
    if (max < r) return Math.floor((frame.height - 1) / 2);
    return max;
  }

  private clampSeedX(frame: RgbaFrame, value: number): number {
    const lo = this.minCenterX(frame);
    const hi = this.maxCenterX(frame);
    let v = Number.isFinite(value) ? Math.round(value) : lo;
    if (v < lo) v = lo;
    else if (v > hi) v = hi;
    return v;
  }

  private clampSeedY(frame: RgbaFrame, value: number): number {
    const lo = this.minCenterY(frame);
    const hi = this.maxCenterY(frame);
    let v = Number.isFinite(value) ? Math.round(value) : lo;
    if (v < lo) v = lo;
    else if (v > hi) v = hi;
    return v;
  }

  private clampFloatX(frame: RgbaFrame, value: number): number {
    const lo = this.minCenterX(frame);
    const hi = this.maxCenterX(frame);
    let v = Number.isFinite(value) ? value : lo;
    if (v < lo) v = lo;
    else if (v > hi) v = hi;
    return v;
  }

  private clampFloatY(frame: RgbaFrame, value: number): number {
    const lo = this.minCenterY(frame);
    const hi = this.maxCenterY(frame);
    let v = Number.isFinite(value) ? value : lo;
    if (v < lo) v = lo;
    else if (v > hi) v = hi;
    return v;
  }

  private searchGrid(
    frame: RgbaFrame,
    centerX: number,
    centerY: number,
    radius: number,
    step: number
  ): SearchResult {
    const loX = this.minCenterX(frame);
    const hiX = this.maxCenterX(frame);
    const loY = this.minCenterY(frame);
    const hiY = this.maxCenterY(frame);

    let baseX = Number.isFinite(centerX) ? Math.round(centerX) : loX;
    let baseY = Number.isFinite(centerY) ? Math.round(centerY) : loY;
    if (baseX < loX) baseX = loX;
    else if (baseX > hiX) baseX = hiX;
    if (baseY < loY) baseY = loY;
    else if (baseY > hiY) baseY = hiY;

    const r = Math.max(0, Math.floor(radius));
    const s = Math.max(1, Math.floor(step));
    const kMax = Math.floor(r / s);

    let bestScore = -Infinity;
    let bestX = baseX;
    let bestY = baseY;

    for (let ky = -kMax; ky <= kMax; ky++) {
      let cy = baseY + ky * s;
      if (cy < loY) cy = loY;
      else if (cy > hiY) cy = hiY;

      for (let kx = -kMax; kx <= kMax; kx++) {
        let cx = baseX + kx * s;
        if (cx < loX) cx = loX;
        else if (cx > hiX) cx = hiX;

        const score = this.scoreAt(frame, cx, cy);
        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestY = cy;
        }
      }
    }

    if (bestScore === -Infinity) bestScore = 0;

    return { x: bestX, y: bestY, score: bestScore };
  }

  private scoreAt(frame: RgbaFrame, cx: number, cy: number): number {
    const anchor = this.anchorPatch;
    if (!anchor) return 0;

    const recent = this.recentPatch;
    const useRecent = !this.recentIsAnchor && recent !== null;

    const width = frame.width;
    const height = frame.height;
    const data = frame.data;
    const offsets = this.offsets;
    const count = offsets.length;
    const n = this.sampleCount;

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

    const maxOff = this.maxOffset;
    const safe =
      cx >= maxOff &&
      cx <= width - 1 - maxOff &&
      cy >= maxOff &&
      cy <= height - 1 - maxOff;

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

          sumAbsA +=
            Math.abs(cr - ar[idx]) +
            Math.abs(cg - ag[idx]) +
            Math.abs(cb - ab[idx]);
          sumAbsR +=
            Math.abs(cr - rr[idx]) +
            Math.abs(cg - rg[idx]) +
            Math.abs(cb - rb[idx]);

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

          sumAbsA +=
            Math.abs(cr - ar[idx]) +
            Math.abs(cg - ag[idx]) +
            Math.abs(cb - ab[idx]);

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
      znccA = sumPCa * invSqrtVar;
      if (znccA > 1) znccA = 1;
      else if (znccA < -1) znccA = -1;
    }

    let rgbA = 1 - sumAbsA / (3 * n * 95);
    if (rgbA < 0) rgbA = 0;
    else if (rgbA > 1) rgbA = 1;

    const scoreA =
      anchor.lumaNorm <= 1e-4
        ? 0.15 * 0.5 + 0.85 * rgbA
        : 0.55 * (0.5 * (znccA + 1)) + 0.45 * rgbA;

    if (!useRecent || !recent) {
      return scoreA;
    }

    let znccR = 0;
    if (varValid && recent.lumaNorm > 1e-4) {
      znccR = sumPCr * invSqrtVar;
      if (znccR > 1) znccR = 1;
      else if (znccR < -1) znccR = -1;
    }

    let rgbR = 1 - sumAbsR / (3 * n * 95);
    if (rgbR < 0) rgbR = 0;
    else if (rgbR > 1) rgbR = 1;

    const scoreR =
      recent.lumaNorm <= 1e-4
        ? 0.15 * 0.5 + 0.85 * rgbR
        : 0.55 * (0.5 * (znccR + 1)) + 0.45 * rgbR;

    return 0.7 * scoreA + 0.3 * scoreR;
  }

  private extractPatch(frame: RgbaFrame, cx: number, cy: number): PatchFeatures {
    const width = frame.width;
    const height = frame.height;
    const data = frame.data;
    const offsets = this.offsets;
    const count = offsets.length;
    const n = this.sampleCount;

    const luma = new Float32Array(n);
    const r = new Float32Array(n);
    const g = new Float32Array(n);
    const b = new Float32Array(n);

    const maxOff = this.maxOffset;
    const safe =
      cx >= maxOff &&
      cx <= width - 1 - maxOff &&
      cy >= maxOff &&
      cy <= height - 1 - maxOff;

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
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

        sumR += cr;
        sumG += cg;
        sumB += cb;
        sumL += cl;
        idx++;
      }
    }

    const meanL = sumL / n;
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const v = luma[i] - meanL;
      luma[i] = v;
      sq += luma[i] * luma[i];
    }

    const norm = Math.sqrt(sq);
    const lumaNorm = norm > 1e-5 ? norm : 0;

    if (lumaNorm > 0) {
      const inv = 1 / norm;
      for (let i = 0; i < n; i++) {
        luma[i] *= inv;
      }
    } else {
      luma.fill(0);
    }

    const meanR = sumR / n;
    const meanG = sumG / n;
    const meanB = sumB / n;
    const chromaSum = meanR + meanG + meanB + 1;

    return {
      luma,
      r,
      g,
      b,
      meanR,
      meanG,
      meanB,
      chromaR: meanR / chromaSum,
      chromaG: meanG / chromaSum,
      chromaB: meanB / chromaSum,
      lumaNorm
    };
  }

  private clonePatch(patch: PatchFeatures): PatchFeatures {
    return {
      luma: new Float32Array(patch.luma),
      r: new Float32Array(patch.r),
      g: new Float32Array(patch.g),
      b: new Float32Array(patch.b),
      meanR: patch.meanR,
      meanG: patch.meanG,
      meanB: patch.meanB,
      chromaR: patch.chromaR,
      chromaG: patch.chromaG,
      chromaB: patch.chromaB,
      lumaNorm: patch.lumaNorm
    };
  }

  private adaptRecent(matched: PatchFeatures): void {
    const recent = this.recentPatch;
    if (!recent) return;

    const n = this.sampleCount;
    const beta = 0.85;
    const alpha = 0.15;

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    for (let i = 0; i < n; i++) {
      recent.luma[i] = beta * recent.luma[i] + alpha * matched.luma[i];

      const rr = beta * recent.r[i] + alpha * matched.r[i];
      const rg = beta * recent.g[i] + alpha * matched.g[i];
      const rb = beta * recent.b[i] + alpha * matched.b[i];

      recent.r[i] = rr;
      recent.g[i] = rg;
      recent.b[i] = rb;

      sumR += rr;
      sumG += rg;
      sumB += rb;
    }

    let sq = 0;
    for (let i = 0; i < n; i++) {
      sq += recent.luma[i] * recent.luma[i];
    }

    const norm = Math.sqrt(sq);
    if (norm > 1e-5) {
      const inv = 1 / norm;
      for (let i = 0; i < n; i++) {
        recent.luma[i] *= inv;
      }
      recent.lumaNorm = norm;
    } else {
      recent.luma.fill(0);
      recent.lumaNorm = 0;
    }

    const meanR = sumR / n;
    const meanG = sumG / n;
    const meanB = sumB / n;
    const chromaSum = meanR + meanG + meanB + 1;

    recent.meanR = meanR;
    recent.meanG = meanG;
    recent.meanB = meanB;
    recent.chromaR = meanR / chromaSum;
    recent.chromaG = meanG / chromaSum;
    recent.chromaB = meanB / chromaSum;

    this.recentIsAnchor = false;
  }
}
