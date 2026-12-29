import type { FormLiftFamily, FormRepMetric, PlateCalibration } from './types';

export const STANDARD_PLATE_DIAMETER_MM = 450;

type RepMetricWithOptionalMcv = Omit<FormRepMetric, 'meanConcentricVelocityMs'> & {
  meanConcentricVelocityMs?: number | null;
};

const MVT_BY_LIFT: Record<string, number> = {
  squat: 0.32,
  bench: 0.20,
  deadlift: 0.22,
  generic: 0.28,
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function getMvt(liftFamily: FormLiftFamily): number {
  return MVT_BY_LIFT[liftFamily] ?? MVT_BY_LIFT.generic;
}

function getVelocityLossScale(liftFamily: FormLiftFamily): number {
  switch (liftFamily) {
    case 'bench':
      return 1.12;
    case 'deadlift':
      return 1.05;
    default:
      return 1.0;
  }
}

function readVelocityPx(rep: FormRepMetric): number | null {
  const value = (rep as unknown as { meanConcentricVelocityPxPerSec?: unknown }).meanConcentricVelocityPxPerSec;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function createPlateCalibration(
  plateDiameterPx: number,
  plateDiameterMm = STANDARD_PLATE_DIAMETER_MM,
): PlateCalibration | null {
  if (!Number.isFinite(plateDiameterPx) || !Number.isFinite(plateDiameterMm)) {
    return null;
  }

  if (plateDiameterPx <= 5 || plateDiameterMm <= 0) {
    return null;
  }

  return {
    plateDiameterMm,
    plateDiameterPx,
    metersPerPixel: plateDiameterMm / 1000 / plateDiameterPx,
  };
}

export function computeVelocityLossPct(fastestVel: number, currentVel: number): number {
  if (!Number.isFinite(fastestVel) || fastestVel <= 0 || !Number.isFinite(currentVel)) {
    return 0;
  }

  const raw = ((fastestVel - currentVel) / fastestVel) * 100;
  const clamped = Math.max(0, Math.min(100, raw));
  return Math.round(clamped * 10) / 10;
}

export function estimateRpeFromVelocityLoss(
  velocityLossPct: number | null,
  liftFamily: FormLiftFamily,
  repCount: number,
): number | null {
  if (
    velocityLossPct == null ||
    !Number.isFinite(velocityLossPct) ||
    !Number.isFinite(repCount) ||
    repCount < 2
  ) {
    return null;
  }

  const effectiveVl = velocityLossPct * getVelocityLossScale(liftFamily);

  if (effectiveVl < 6) return 6.0;
  if (effectiveVl < 11) return 6.5;
  if (effectiveVl < 16) return 7.0;
  if (effectiveVl < 21) return 7.5;
  if (effectiveVl < 26) return 8.0;
  if (effectiveVl < 31) return 8.5;
  if (effectiveVl < 36) return 9.0;
  if (effectiveVl < 42) return 9.5;
  return 10.0;
}

export function estimateRpeFromMcv(
  lastRepMcvMs: number | null,
  liftFamily: FormLiftFamily,
): number | null {
  if (lastRepMcvMs == null || !Number.isFinite(lastRepMcvMs)) {
    return null;
  }

  const delta = lastRepMcvMs - getMvt(liftFamily);

  if (delta <= 0.03) return 10.0;
  if (delta <= 0.06) return 9.5;
  if (delta <= 0.10) return 9.0;
  if (delta <= 0.14) return 8.5;
  if (delta <= 0.19) return 8.0;
  if (delta <= 0.25) return 7.5;
  if (delta <= 0.32) return 7.0;
  if (delta <= 0.40) return 6.5;
  return 6.0;
}

export function applyCalibrationToReps(
  reps: FormRepMetric[],
  calibration: PlateCalibration | null,
  liftFamily: FormLiftFamily,
): {
  reps: FormRepMetric[];
  velocityLossPct: number | null;
  firstRepMcvMs: number | null;
  lastRepMcvMs: number | null;
  suggestedRpe: number | null;
} {
  const safeReps = Array.isArray(reps) ? reps : [];
  const pxVelocities = safeReps.map(readVelocityPx);

  const positiveVelocities = pxVelocities.filter((v): v is number => v != null && v > 0);
  let fastestPx = 0;
  if (positiveVelocities.length >= 3) {
    // Reject single-rep tracking glitches (> 1.75x median) from hijacking the 100% baseline.
    const sorted = [...positiveVelocities].sort((a, b) => a - b);
    const medianPx = sorted[Math.floor(sorted.length / 2)];
    const plausible = positiveVelocities.filter((v) => v <= medianPx * 1.75);
    fastestPx = plausible.length > 0 ? Math.max(...plausible) : Math.max(...positiveVelocities);
  } else if (positiveVelocities.length > 0) {
    fastestPx = Math.max(...positiveVelocities);
  }

  const calibratedReps: RepMetricWithOptionalMcv[] = safeReps.map((rep, index) => {
    const px = pxVelocities[index];
    const next = { ...rep } as RepMetricWithOptionalMcv;

    next.velocityLossPct = px != null ? computeVelocityLossPct(fastestPx, px) : 0;

    if (calibration && px != null) {
      next.meanConcentricVelocityMs = round2(px * calibration.metersPerPixel);
    } else {
      delete next.meanConcentricVelocityMs;
    }

    return next;
  });

  const processedReps = calibratedReps as FormRepMetric[];
  const repCount = processedReps.length;

  const firstPx = pxVelocities.length > 0 ? pxVelocities[0] : null;
  const lastPx = pxVelocities.length > 0 ? pxVelocities[pxVelocities.length - 1] : null;

  const firstRepMcvMs =
    calibration && firstPx != null ? round2(firstPx * calibration.metersPerPixel) : null;
  const lastRepMcvMs =
    calibration && lastPx != null ? round2(lastPx * calibration.metersPerPixel) : null;

  let velocityLossPct: number | null = null;
  if (repCount > 0 && lastPx != null) {
    velocityLossPct = computeVelocityLossPct(fastestPx, lastPx);
  }

  let suggestedRpe: number | null = null;
  if (repCount >= 2) {
    suggestedRpe = estimateRpeFromVelocityLoss(velocityLossPct, liftFamily, repCount);
  }

  if (suggestedRpe == null && repCount === 1 && calibration && lastRepMcvMs != null) {
    suggestedRpe = estimateRpeFromMcv(lastRepMcvMs, liftFamily);
  }

  return {
    reps: processedReps,
    velocityLossPct,
    firstRepMcvMs,
    lastRepMcvMs,
    suggestedRpe,
  };
}
