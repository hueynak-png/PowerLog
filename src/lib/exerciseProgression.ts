import type { CyclePhase, ExerciseRole, WorkoutSet } from '@/src/domain/types';
import { getPhaseDefaultTargetRpe, type SetLoadGuidance } from './setGuidance';

export interface PreviousWorkingSet {
  actualWeight: number | null;
  actualReps: number | null;
  actualRpe: number | null;
}

export interface NextExercisePrescriptionInput {
  previousSets: PreviousWorkingSet[];
  equipment?: string;
  exerciseRole?: ExerciseRole;
  muscleGroups?: string[];
  targetSets: number;
  targetReps?: number | null;
  targetRepRange?: string | null;
  targetRpe?: number | null;
  phase?: CyclePhase;
}

export interface NextExercisePrescription {
  recommendedWeight: number | null;
  recommendedReps: number | null;
  action: 'increase_load' | 'increase_reps' | 'hold' | 'reduce_load' | 'deload' | 'calibrate';
  noteZh: string;
  noteEn: string;
}

export const parseRepRange = (
  repRange?: string | null,
  fallbackReps?: number | null,
): { min: number; max: number } | null => {
  const fallback = (): { min: number; max: number } | null => {
    if (typeof fallbackReps === 'number' && Number.isFinite(fallbackReps) && fallbackReps > 0) {
      const rounded = Math.round(fallbackReps);
      if (rounded > 0) {
        return { min: rounded, max: rounded };
      }
    }
    return null;
  };

  if (typeof repRange === 'string') {
    const normalized = repRange.replace(/\s+/g, ' ').trim();

    const rangeMatch = normalized.match(/(\d+(?:\.\d+)?)\s*[-–—~]\s*(\d+(?:\.\d+)?)/);
    if (rangeMatch) {
      const first = Math.round(Number(rangeMatch[1]));
      const second = Math.round(Number(rangeMatch[2]));
      if (Number.isFinite(first) && Number.isFinite(second) && first > 0 && second > 0) {
        return {
          min: Math.min(first, second),
          max: Math.max(first, second),
        };
      }
    }

    const singleMatch = normalized.match(/(\d+(?:\.\d+)?)/);
    if (singleMatch) {
      const value = Math.round(Number(singleMatch[1]));
      if (Number.isFinite(value) && value > 0) {
        return { min: value, max: value };
      }
    }
  }

  return fallback();
};

export const getLoadIncrementForEquipment = (
  equipment?: string,
  currentLoad = 0,
  muscleGroups?: string[],
): number => {
  const eq = (equipment ?? '').trim().toLowerCase();

  if (eq === 'dumbbell') {
    return currentLoad > 0 && currentLoad < 20 ? 2 : 2.5;
  }

  if (eq === 'machine') {
    const isLargeLowerBody = (muscleGroups ?? []).some((group) =>
      /quad|hamstring|glute|leg|lower/i.test(group),
    );
    if (currentLoad >= 60 && isLargeLowerBody) {
      return 5;
    }
    return 2.5;
  }

  return 2.5;
};

export const roundToIncrement = (value: number, increment: number): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }

  if (!Number.isFinite(increment) || increment <= 0) {
    return Math.max(0, Math.round(value * 10) / 10);
  }

  const rounded = Math.round(Math.round(value / increment) * increment * 10) / 10;
  return Math.max(0, rounded);
};

const selectWorkingLoad = (sets: Array<{ actualWeight: number }>): number => {
  const counts = new Map<number, { count: number; lastIndex: number }>();

  sets.forEach((set, index) => {
    const weight = Math.round(set.actualWeight * 10) / 10;
    const existing = counts.get(weight);
    if (existing) {
      existing.count += 1;
      existing.lastIndex = index;
    } else {
      counts.set(weight, { count: 1, lastIndex: index });
    }
  });

  let bestWeight = sets[0].actualWeight;
  let bestCount = 0;
  let bestLastIndex = -1;

  counts.forEach((entry, weight) => {
    const isHigherCount = entry.count > bestCount;
    const isTieBreak =
      entry.count === bestCount &&
      (weight > bestWeight || (weight === bestWeight && entry.lastIndex > bestLastIndex));

    if (isHigherCount || isTieBreak) {
      bestWeight = weight;
      bestCount = entry.count;
      bestLastIndex = entry.lastIndex;
    }
  });

  return bestWeight;
};

export const computeNextExercisePrescription = (
  input: NextExercisePrescriptionInput,
): NextExercisePrescription => {
  const validSets = input.previousSets.filter(
    (s): s is PreviousWorkingSet & { actualWeight: number; actualReps: number } =>
      typeof s.actualWeight === 'number' &&
      Number.isFinite(s.actualWeight) &&
      s.actualWeight > 0 &&
      typeof s.actualReps === 'number' &&
      Number.isFinite(s.actualReps) &&
      s.actualReps > 0,
  );

  const range = parseRepRange(input.targetRepRange, input.targetReps);
  const minTarget =
    range?.min ?? (input.targetReps && input.targetReps > 0 ? Math.round(input.targetReps) : 8);
  const maxTarget = range?.max ?? minTarget;

  if (validSets.length === 0) {
    return {
      recommendedWeight: null,
      recommendedReps: minTarget,
      action: 'calibrate',
      noteZh: '首次记录：先找能标准完成目标次数且留 2–3 次余力（RPE 7–8）的重量',
      noteEn: 'First time: pick a weight leaving 2–3 reps in reserve (RPE 7–8)',
    };
  }

  const workingLoad = selectWorkingLoad(validSets);
  const step = getLoadIncrementForEquipment(input.equipment, workingLoad, input.muscleGroups);

  const rpeSets = validSets.filter(
    (s): s is PreviousWorkingSet & { actualWeight: number; actualReps: number; actualRpe: number } =>
      typeof s.actualRpe === 'number' && Number.isFinite(s.actualRpe),
  );
  const avgRpe =
    rpeSets.length > 0
      ? rpeSets.reduce((sum, s) => sum + s.actualRpe, 0) / rpeSets.length
      : null;

  const effectiveTargetRpe = input.targetRpe ?? getPhaseDefaultTargetRpe(input.phase) ?? 8;

  if (input.phase === 'deload') {
    const deloadWeight =
      workingLoad <= step
        ? workingLoad
        : Math.max(step, roundToIncrement(workingLoad * 0.875, step));

    return {
      recommendedWeight: deloadWeight,
      recommendedReps: minTarget,
      action: 'deload',
      noteZh: `减载周：较上次 ${workingLoad}kg 下调至 ${deloadWeight}kg`,
      noteEn: `Deload week: drop from ${workingLoad}kg to ${deloadWeight}kg`,
    };
  }

  const avgReps = Math.round(
    validSets.reduce((sum, s) => sum + s.actualReps, 0) / validSets.length,
  );
  const allHitMax = validSets.every((s) => s.actualReps >= maxTarget);
  const anyMissedMin = validSets.some((s) => s.actualReps < minTarget);
  const rpeTooHigh = avgRpe !== null && avgRpe >= effectiveTargetRpe + 1.5;
  const rpeComfortable = avgRpe === null || avgRpe <= effectiveTargetRpe + 0.5;
  const rpeVeryEasy = avgRpe !== null && avgRpe <= effectiveTargetRpe - 1.5;

  if (rpeTooHigh || (anyMissedMin && avgRpe !== null && avgRpe >= effectiveTargetRpe + 1)) {
    const reducedWeight = Math.max(
      0,
      roundToIncrement(Math.min(workingLoad - step, workingLoad * 0.95), step),
    );

    return {
      recommendedWeight: reducedWeight,
      recommendedReps: minTarget,
      action: 'reduce_load',
      noteZh: `上次 ${workingLoad}kg 偏重 → 回调至 ${reducedWeight}kg`,
      noteEn: `Last session ${workingLoad}kg was heavy -> reduce to ${reducedWeight}kg`,
    };
  }

  if ((allHitMax && rpeComfortable) || (!anyMissedMin && rpeVeryEasy)) {
    const nextWeight = roundToIncrement(workingLoad + step, step);
    const nextReps = range && range.max > range.min ? range.min : minTarget;
    const rpeTag = avgRpe !== null ? ` @RPE${avgRpe.toFixed(1)}` : '';

    return {
      recommendedWeight: nextWeight,
      recommendedReps: nextReps,
      action: 'increase_load',
      noteZh: `上次 ${workingLoad}kg×${avgReps}${rpeTag} 达标 → 本次 +${step}kg 至 ${nextWeight}kg`,
      noteEn: `Hit target at ${workingLoad}kg×${avgReps}${rpeTag} -> add ${step}kg to ${nextWeight}kg`,
    };
  }

  if (!anyMissedMin && !allHitMax && range && range.max > range.min) {
    const nextReps = Math.min(range.max, avgReps + 1);

    return {
      recommendedWeight: workingLoad,
      recommendedReps: nextReps,
      action: 'increase_reps',
      noteZh: `上次 ${workingLoad}kg×${avgReps} → 保持重量，争取做到 ${nextReps} 次`,
      noteEn: `Hold ${workingLoad}kg and aim for ${nextReps} reps`,
    };
  }

  return {
    recommendedWeight: workingLoad,
    recommendedReps: minTarget,
    action: 'hold',
    noteZh: `沿用上次 ${workingLoad}kg，稳固动作质量`,
    noteEn: `Repeat ${workingLoad}kg and focus on clean reps`,
  };
};

export const computeNextSetSuggestedWeight = (
  sets: WorkoutSet[],
  guidance: SetLoadGuidance | null,
  equipment?: string,
  muscleGroups?: string[],
): number | null => {
  if (!guidance) {
    return null;
  }

  const completedWorking = sets
    .filter((set) => set.completed && !set.isWarmup)
    .sort((a, b) => a.setNumber - b.setNumber);

  const validWorking = completedWorking.filter(
    (set): set is WorkoutSet & { actualWeight: number } =>
      typeof set.actualWeight === 'number' &&
      Number.isFinite(set.actualWeight) &&
      set.actualWeight > 0,
  );

  if (validWorking.length === 0) {
    return null;
  }

  const lastWeight = validWorking[validWorking.length - 1].actualWeight;

  if (guidance.action === 'hold') {
    return lastWeight;
  }

  const step = getLoadIncrementForEquipment(equipment, lastWeight, muscleGroups);
  const raw = lastWeight * (1 + guidance.adjustmentPercent / 100);
  const rounded = roundToIncrement(raw, step);

  if (guidance.action === 'add') {
    return rounded > lastWeight ? rounded : roundToIncrement(lastWeight + step, step);
  }

  return rounded < lastWeight
    ? rounded
    : Math.max(0, roundToIncrement(lastWeight - step, step));
};
