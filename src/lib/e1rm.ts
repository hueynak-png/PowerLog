const isValidWeight = (weight: number): boolean => Number.isFinite(weight) && weight > 0;

const isValidReps = (reps: number): boolean => Number.isFinite(reps) && reps > 0;

export const calculateE1rmEpley = (weight: number, reps: number): number => {
  if (!isValidWeight(weight) || !isValidReps(reps)) {
    return 0;
  }

  if (reps === 1) {
    return weight;
  }

  return weight * (1 + reps / 30);
};

export const calculateE1rmBrzycki = (weight: number, reps: number): number => {
  if (!isValidWeight(weight) || !isValidReps(reps)) {
    return 0;
  }

  if (reps === 1) {
    return weight;
  }

  if (reps >= 37) {
    return calculateE1rmEpley(weight, reps);
  }

  return weight * (36 / (37 - reps));
};

export const RTS_RPE_TABLE: Record<number, number[]> = {
  1: [1.0, 0.978, 0.955, 0.939, 0.922, 0.907, 0.892, 0.878, 0.863],
  2: [0.955, 0.939, 0.922, 0.907, 0.892, 0.878, 0.863, 0.85, 0.837],
  3: [0.922, 0.907, 0.892, 0.878, 0.863, 0.85, 0.837, 0.824, 0.811],
  4: [0.892, 0.878, 0.863, 0.85, 0.837, 0.824, 0.811, 0.799, 0.786],
  5: [0.863, 0.85, 0.837, 0.824, 0.811, 0.799, 0.786, 0.774, 0.762],
  6: [0.837, 0.824, 0.811, 0.799, 0.786, 0.774, 0.762, 0.751, 0.739],
  7: [0.811, 0.799, 0.786, 0.774, 0.762, 0.751, 0.739, 0.723, 0.707],
  8: [0.786, 0.774, 0.762, 0.751, 0.739, 0.723, 0.707, 0.694, 0.68],
  9: [0.762, 0.751, 0.739, 0.723, 0.707, 0.694, 0.68, 0.667, 0.653],
  10: [0.739, 0.723, 0.707, 0.694, 0.68, 0.667, 0.653, 0.64, 0.626],
};

export const getRtsPercent = (reps: number, rpe: number): number | null => {
  if (!Number.isFinite(reps) || reps < 1 || reps > 10) {
    return null;
  }

  if (!Number.isFinite(rpe) || rpe < 6 || rpe > 10) {
    return null;
  }

  const roundedReps = Math.round(reps);
  const row = RTS_RPE_TABLE[roundedReps];

  if (!row) {
    return null;
  }

  const index = (10 - rpe) * 2;

  if (Number.isInteger(index)) {
    const value = row[index];
    return typeof value === 'number' ? value : null;
  }

  const lowerIndex = Math.floor(index);
  const upperIndex = Math.ceil(index);
  const lower = row[lowerIndex];
  const upper = row[upperIndex];

  if (typeof lower !== 'number' || typeof upper !== 'number') {
    return null;
  }

  const fraction = index - lowerIndex;
  return lower + (upper - lower) * fraction;
};

const calculateEpleyWithRir = (weight: number, reps: number, rir: number): number => {
  if (reps === 1) {
    if (rir === 0) {
      return weight;
    }
    return weight * (1 + rir / 30);
  }

  return weight * (1 + (reps + rir) / 30);
};

export const calculateE1rmRpe = (weight: number, reps: number, rpe: number | null): number => {
  if (!isValidWeight(weight) || !isValidReps(reps)) {
    return 0;
  }

  if (rpe == null) {
    return reps === 1 ? weight : calculateE1rmEpley(weight, reps);
  }

  const pct = getRtsPercent(reps, rpe);

  if (pct != null && pct > 0) {
    return weight / pct;
  }

  const rir = Math.max(0, 10 - rpe);
  return calculateEpleyWithRir(weight, reps, rir);
};

export const calculateE1rmRts = (weight: number, reps: number, rpe: number): number => {
  if (!isValidWeight(weight) || !isValidReps(reps)) {
    return 0;
  }

  const pct = getRtsPercent(reps, rpe);

  if (pct != null && pct > 0) {
    return weight / pct;
  }

  const rir = Math.max(0, 10 - rpe);
  return calculateEpleyWithRir(weight, reps, rir);
};

export const isReliableE1rmSet = (reps: number, rpe?: number | null): boolean => {
  if (!(Number.isFinite(reps) && reps >= 1 && reps <= 6)) {
    return false;
  }

  if (typeof rpe === 'number' && Number.isFinite(rpe)) {
    return rpe >= 7 && rpe <= 10;
  }

  return reps <= 5;
};

export const STANDARD_BARBELL_INCREMENT = 2.5;
export const UPPER_PRESS_FINE_INCREMENT = 1.25;

export const roundToPlateIncrement = (
  weightKg: number,
  incrementKg = STANDARD_BARBELL_INCREMENT,
): number => {
  if (!Number.isFinite(weightKg)) {
    return 0;
  }

  if (!Number.isFinite(incrementKg) || incrementKg <= 0) {
    return weightKg;
  }

  return Math.round(weightKg / incrementKg) * incrementKg;
};

export const getDefaultPlateIncrement = (
  _liftFamily?: string,
  preferredIncrementKg?: number,
): number => {
  if (
    typeof preferredIncrementKg === 'number' &&
    Number.isFinite(preferredIncrementKg) &&
    preferredIncrementKg > 0
  ) {
    return preferredIncrementKg;
  }

  return STANDARD_BARBELL_INCREMENT;
};

export default function calculateE1rm(weight: number, reps: number): number {
  return calculateE1rmEpley(weight, reps);
}
