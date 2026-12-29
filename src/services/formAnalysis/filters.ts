interface OneEuroFilterOptions {
  minCutoff?: number;
  beta?: number;
  dCutoff?: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteOrZero(value: unknown): number {
  return isFiniteNumber(value) ? value : 0;
}

export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;

  private initialized = false;
  private prevValue = 0;
  private prevDerivative = 0;
  private lastTimestampSec: number | null = null;

  constructor(options: OneEuroFilterOptions = {}) {
    this.minCutoff = OneEuroFilter.sanitizePositive(options.minCutoff, 1.0);
    this.beta = OneEuroFilter.sanitizeNonNegative(options.beta, 0.05);
    this.dCutoff = OneEuroFilter.sanitizePositive(options.dCutoff, 1.0);
  }

  filter(value: number, timestampSec: number): number {
    if (!isFiniteNumber(value)) {
      return this.initialized ? this.prevValue : 0;
    }

    const ts = isFiniteNumber(timestampSec)
      ? timestampSec
      : this.lastTimestampSec !== null
        ? this.lastTimestampSec
        : 0;

    if (!this.initialized) {
      this.initialized = true;
      this.prevValue = value;
      this.prevDerivative = 0;
      this.lastTimestampSec = ts;
      return value;
    }

    let dt = ts - (this.lastTimestampSec ?? ts);
    if (!isFiniteNumber(dt) || dt <= 0) {
      dt = 1 / 240;
    }
    this.lastTimestampSec = ts;

    const rawDerivative = (value - this.prevValue) / dt;
    const derivativeAlpha = OneEuroFilter.alpha(dt, this.dCutoff);
    const filteredDerivative =
      derivativeAlpha * rawDerivative +
      (1 - derivativeAlpha) * this.prevDerivative;

    const cutoff =
      this.minCutoff + this.beta * Math.abs(filteredDerivative);
    const valueAlpha = OneEuroFilter.alpha(dt, cutoff);

    const filteredValue =
      valueAlpha * value + (1 - valueAlpha) * this.prevValue;

    this.prevValue = filteredValue;
    this.prevDerivative = filteredDerivative;

    return filteredValue;
  }

  reset(): void {
    this.initialized = false;
    this.prevValue = 0;
    this.prevDerivative = 0;
    this.lastTimestampSec = null;
  }

  private static alpha(dt: number, cutoff: number): number {
    const safeDt = isFiniteNumber(dt) && dt > 0 ? dt : 1 / 240;
    const safeCutoff =
      isFiniteNumber(cutoff) && cutoff > 0 ? cutoff : 1e-6;
    const tau = 1 / (2 * Math.PI * safeCutoff);
    return 1 / (1 + tau / safeDt);
  }

  private static sanitizePositive(
    value: number | undefined,
    fallback: number
  ): number {
    return isFiniteNumber(value) && value > 0 ? value : fallback;
  }

  private static sanitizeNonNegative(
    value: number | undefined,
    fallback: number
  ): number {
    return isFiniteNumber(value) && value >= 0 ? value : fallback;
  }
}

export class Point2DOneEuroFilter {
  private readonly xFilter: OneEuroFilter;
  private readonly yFilter: OneEuroFilter;

  constructor(options?: OneEuroFilterOptions) {
    this.xFilter = new OneEuroFilter(options);
    this.yFilter = new OneEuroFilter(options);
  }

  filter(
    point: { x: number; y: number },
    timestampSec: number
  ): { x: number; y: number } {
    return {
      x: this.xFilter.filter(finiteOrZero(point?.x), timestampSec),
      y: this.yFilter.filter(finiteOrZero(point?.y), timestampSec),
    };
  }

  reset(): void {
    this.xFilter.reset();
    this.yFilter.reset();
  }
}

const SG_SMOOTH_7: readonly number[] = [-2, 3, 6, 7, 6, 3, -2];
const SG_SMOOTH_5: readonly number[] = [-3, 12, 17, 12, -3];
const SG_DERIV_7: readonly number[] = [-3, -2, -1, 0, 1, 2, 3];
const SG_DERIV_5: readonly number[] = [-2, -1, 0, 1, 2];

function mirroredIndex(index: number, length: number): number {
  if (length <= 1) {
    return 0;
  }

  let idx = index;
  let guard = 0;

  while ((idx < 0 || idx >= length) && guard < 64) {
    if (idx < 0) {
      idx = -idx;
    } else {
      idx = 2 * length - 2 - idx;
    }
    guard++;
  }

  if (idx < 0) {
    return 0;
  }
  if (idx >= length) {
    return length - 1;
  }
  return idx;
}

export function savitzkyGolaySmooth(
  values: number[],
  windowSize = 7
): number[] {
  const n = values.length;
  if (n === 0) {
    return [];
  }

  const requested = windowSize === 5 ? 5 : 7;
  let effectiveWindow: 0 | 5 | 7;

  if (requested === 7) {
    if (n >= 7) {
      effectiveWindow = 7;
    } else if (n >= 5) {
      effectiveWindow = 5;
    } else {
      effectiveWindow = 0;
    }
  } else {
    effectiveWindow = n >= 5 ? 5 : 0;
  }

  if (effectiveWindow === 0) {
    return values.slice();
  }

  const kernel = effectiveWindow === 7 ? SG_SMOOTH_7 : SG_SMOOTH_5;
  const denominator = effectiveWindow === 7 ? 21 : 35;
  const half = (effectiveWindow - 1) / 2;

  const result = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    let sum = 0;

    for (let j = -half; j <= half; j++) {
      const sourceIndex = mirroredIndex(i + j, n);
      sum += kernel[j + half] * finiteOrZero(values[sourceIndex]);
    }

    result[i] = sum / denominator;
  }

  return result;
}

function getTimestamp(timestampsSec: number[], index: number): number {
  const timestamp = timestampsSec[index];
  return isFiniteNumber(timestamp) ? timestamp : index;
}

function finiteDifference(
  values: number[],
  timestampsSec: number[],
  index: number
): number {
  const n = values.length;
  if (n <= 1) {
    return 0;
  }

  const currentValue = finiteOrZero(values[index]);
  const currentTime = getTimestamp(timestampsSec, index);

  if (index === 0) {
    const nextTime = getTimestamp(timestampsSec, 1);
    const dt = nextTime - currentTime;
    if (isFiniteNumber(dt) && dt > 0) {
      return (finiteOrZero(values[1]) - currentValue) / dt;
    }
    return 0;
  }

  if (index === n - 1) {
    const prevTime = getTimestamp(timestampsSec, n - 2);
    const dt = currentTime - prevTime;
    if (isFiniteNumber(dt) && dt > 0) {
      return (currentValue - finiteOrZero(values[n - 2])) / dt;
    }
    return 0;
  }

  const prevTime = getTimestamp(timestampsSec, index - 1);
  const nextTime = getTimestamp(timestampsSec, index + 1);
  const centralDt = nextTime - prevTime;

  if (isFiniteNumber(centralDt) && centralDt > 0) {
    return (
      (finiteOrZero(values[index + 1]) -
        finiteOrZero(values[index - 1])) /
      centralDt
    );
  }

  const forwardDt = nextTime - currentTime;
  if (isFiniteNumber(forwardDt) && forwardDt > 0) {
    return (finiteOrZero(values[index + 1]) - currentValue) / forwardDt;
  }

  const backwardDt = currentTime - prevTime;
  if (isFiniteNumber(backwardDt) && backwardDt > 0) {
    return (currentValue - finiteOrZero(values[index - 1])) / backwardDt;
  }

  return 0;
}

export function savitzkyGolayDerivative(
  values: number[],
  timestampsSec: number[],
  windowSize = 7
): number[] {
  const n = values.length;
  if (n === 0) {
    return [];
  }
  if (n === 1) {
    return [0];
  }

  const effectiveWindow = windowSize === 5 ? 5 : 7;
  const kernel = effectiveWindow === 7 ? SG_DERIV_7 : SG_DERIV_5;
  const denominator = effectiveWindow === 7 ? 28 : 10;
  const half = (effectiveWindow - 1) / 2;
  const canUseFullWindow = n >= effectiveWindow;

  const result = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    if (
      canUseFullWindow &&
      i - half >= 0 &&
      i + half < n
    ) {
      const startTime = getTimestamp(timestampsSec, i - half);
      const endTime = getTimestamp(timestampsSec, i + half);
      const span = endTime - startTime;
      const averageDt = span / (effectiveWindow - 1);

      if (isFiniteNumber(averageDt) && averageDt > 0) {
        let sum = 0;

        for (let j = -half; j <= half; j++) {
          sum += kernel[j + half] * finiteOrZero(values[i + j]);
        }

        result[i] = sum / (denominator * averageDt);
        continue;
      }
    }

    result[i] = finiteDifference(values, timestampsSec, i);
  }

  return result;
}
