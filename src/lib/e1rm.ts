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

export const calculateE1rmRpe = (weight: number, reps: number, rpe: number | null): number => {
  if (!isValidWeight(weight) || !isValidReps(reps)) {
    return 0;
  }

  const rir = rpe != null ? Math.max(0, 10 - rpe) : 0;

  if (reps === 1) {
    if (rir === 0) {
      return weight;
    }
    return weight * (1 + rir / 30);
  }

  return weight * (1 + (reps + rir) / 30);
};

export default function calculateE1rm(weight: number, reps: number): number {
  return calculateE1rmEpley(weight, reps);
}
