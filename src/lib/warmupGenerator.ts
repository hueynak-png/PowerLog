export interface WarmupSetSpec {
  weightKg: number;
  reps: number;
  percentOfWorking: number;
}

export interface WarmupGeneratorOptions {
  workingWeightKg: number;
  barWeightKg?: number;
  plateIncrementKg?: number;
  isBarbell?: boolean;
}

const roundToIncrement = (value: number, increment: number): number => {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const step = increment > 0 ? increment : 2.5;
  return Math.round(value / step) * step;
};

/**
 * Generates a sensible progressive powerlifting warm-up ramp strictly below
 * the target working weight, rounded to standard plate increments and deduplicated.
 */
export function generateWarmupRamp({
  workingWeightKg,
  barWeightKg = 20,
  plateIncrementKg = 2.5,
  isBarbell = true,
}: WarmupGeneratorOptions): WarmupSetSpec[] {
  if (!Number.isFinite(workingWeightKg) || workingWeightKg <= 0) {
    return [];
  }

  const floorWeight = isBarbell ? Math.max(0, barWeightKg) : plateIncrementKg;
  if (workingWeightKg <= floorWeight) {
    return [];
  }

  const rawSteps: Array<{ weight: number; reps: number; pct: number }> = [];

  if (isBarbell && workingWeightKg >= 60) {
    rawSteps.push({ weight: barWeightKg, reps: 8, pct: Math.round((barWeightKg / workingWeightKg) * 100) });
    rawSteps.push({ weight: roundToIncrement(workingWeightKg * 0.45, plateIncrementKg), reps: 5, pct: 45 });
    rawSteps.push({ weight: roundToIncrement(workingWeightKg * 0.65, plateIncrementKg), reps: 3, pct: 65 });
    rawSteps.push({ weight: roundToIncrement(workingWeightKg * 0.8, plateIncrementKg), reps: 2, pct: 80 });
    if (workingWeightKg >= 100) {
      rawSteps.push({ weight: roundToIncrement(workingWeightKg * 0.9, plateIncrementKg), reps: 1, pct: 90 });
    }
  } else {
    rawSteps.push({
      weight: Math.max(floorWeight, roundToIncrement(workingWeightKg * 0.5, plateIncrementKg)),
      reps: 8,
      pct: 50,
    });
    if (workingWeightKg >= floorWeight + plateIncrementKg * 2) {
      rawSteps.push({
        weight: Math.max(floorWeight, roundToIncrement(workingWeightKg * 0.75, plateIncrementKg)),
        reps: 4,
        pct: 75,
      });
    }
  }

  const seenWeights = new Set<number>();
  const result: WarmupSetSpec[] = [];

  for (const step of rawSteps) {
    const normalized = Math.max(floorWeight, roundToIncrement(step.weight, plateIncrementKg));
    if (normalized <= 0 || normalized >= workingWeightKg) continue;
    if (seenWeights.has(normalized)) continue;
    seenWeights.add(normalized);
    result.push({
      weightKg: normalized,
      reps: step.reps,
      percentOfWorking: Math.min(95, Math.max(1, Math.round((normalized / workingWeightKg) * 100))),
    });
  }

  return result.sort((a, b) => a.weightKg - b.weightKg);
}
