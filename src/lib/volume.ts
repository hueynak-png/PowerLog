import type { WorkoutSet } from '@/src/domain/types';

export const calculateSetVolume = (weight: number, reps: number): number => weight * reps;

const getCompletedSetVolume = (set: WorkoutSet): number => {
  if (!set.completed) {
    return 0;
  }

  const weight = set.actualWeight ?? set.plannedWeight ?? 0;
  const reps = set.actualReps ?? set.plannedReps ?? 0;

  return calculateSetVolume(weight, reps);
};

export const getWorkingSets = (sets: WorkoutSet[]): WorkoutSet[] =>
  sets.filter((set) => !set.isWarmup);

export const calculateTotalVolume = (sets: WorkoutSet[]): number =>
  getWorkingSets(sets).reduce((total, set) => total + getCompletedSetVolume(set), 0);

export const calculateWarmupVolume = (sets: WorkoutSet[]): number =>
  sets
    .filter((set) => set.isWarmup)
    .reduce((total, set) => total + getCompletedSetVolume(set), 0);

export const calculateCompletionRate = (sets: WorkoutSet[]): number => {
  const workingSets = getWorkingSets(sets);
  if (workingSets.length === 0) {
    return 0;
  }

  const completed = workingSets.filter((set) => set.completed).length;
  return completed / workingSets.length;
};

export const isEffectiveSet = (set: WorkoutSet): boolean =>
  set.completed && !set.isWarmup && (typeof set.actualRpe !== 'number' || set.actualRpe >= 6);

export const countEffectiveSets = (sets: WorkoutSet[]): number =>
  sets.filter(isEffectiveSet).length;
