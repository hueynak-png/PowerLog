import type {
  CyclePhase,
  Exercise,
  MainLiftPerformance,
  RpeDistribution,
  WorkoutExercise,
  WorkoutSet,
  WorkoutSummary,
} from '@/src/domain/types';
import {
  calculateCompletionRate,
  calculateTotalVolume,
  calculateWarmupVolume,
  countEffectiveSets,
  getWorkingSets,
} from '@/src/lib/volume';
import { generateSuggestions } from '@/src/lib/localRulesEngine';
import { isMainLift } from '@/src/lib/rpe';

interface WorkoutExerciseWithDetails {
  workoutExercise: WorkoutExercise;
  exercise: Exercise;
  sets: WorkoutSet[];
}

export interface WorkoutSummaryOptions {
  currentPhase?: CyclePhase;
  painExerciseIds?: string[];
}

const createEmptyRpeDistribution = (): RpeDistribution => ({
  recovery: 0,
  low: 0,
  medium: 0,
  high: 0,
});

const calculateAverage = (values: number[]): number => {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
};

const isInRecoveryRpeBand = (rpe: number): boolean => rpe < 6;
const isInLowRpeBand = (rpe: number): boolean => rpe >= 6 && rpe < 7.5;
const isInMediumRpeBand = (rpe: number): boolean => rpe >= 7.5 && rpe < 9;
const isInHighRpeBand = (rpe: number): boolean => rpe >= 9;

export function calculateWorkoutSummary(
  exercises: WorkoutExerciseWithDetails[],
  durationSeconds: number,
  options?: WorkoutSummaryOptions,
): WorkoutSummary {
  const allSets = exercises.flatMap((entry) => entry.sets);
  const workingSets = getWorkingSets(allSets);
  const setsTotal = workingSets.length;
  const setsCompleted = workingSets.filter((set) => set.completed).length;

  const totalVolume = calculateTotalVolume(allSets);
  const warmupVolume = calculateWarmupVolume(allSets);
  const effectiveSets = countEffectiveSets(allSets);
  const completionRate = calculateCompletionRate(allSets);

  const mainLiftPerformance: MainLiftPerformance[] = exercises
    .filter((entry) => isMainLift(entry.exercise))
    .map((entry) => {
      const entryWorkingSets = getWorkingSets(entry.sets);
      const completedWorkingSets = entryWorkingSets.filter((set) => set.completed);
      const weightValues = completedWorkingSets
        .map((set) => set.actualWeight)
        .filter((value): value is number => typeof value === 'number');
      const repValues = completedWorkingSets
        .map((set) => set.actualReps)
        .filter((value): value is number => typeof value === 'number');
      const rpeValues = completedWorkingSets
        .map((set) => set.actualRpe)
        .filter((value): value is number => typeof value === 'number');

      return {
        exerciseId: entry.exercise.id,
        exerciseNameEn: entry.exercise.nameEn,
        exerciseNameZh: entry.exercise.nameZh,
        topWeight: weightValues.length > 0 ? Math.max(...weightValues) : 0,
        topReps: repValues.length > 0 ? Math.max(...repValues) : 0,
        avgRpe: calculateAverage(rpeValues),
        allSetsCompleted:
          entryWorkingSets.length > 0 && entryWorkingSets.every((set) => set.completed),
      };
    });

  const rpeDistribution = exercises.reduce<RpeDistribution>((distribution, entry) => {
    for (const set of entry.sets) {
      if (!set.completed || set.isWarmup || typeof set.actualRpe !== 'number') {
        continue;
      }

      if (isInRecoveryRpeBand(set.actualRpe)) {
        distribution.recovery = (distribution.recovery ?? 0) + 1;
      } else if (isInLowRpeBand(set.actualRpe)) {
        distribution.low += 1;
      } else if (isInMediumRpeBand(set.actualRpe)) {
        distribution.medium += 1;
      } else if (isInHighRpeBand(set.actualRpe)) {
        distribution.high += 1;
      }
    }

    return distribution;
  }, createEmptyRpeDistribution());

  const suggestions = exercises.flatMap((entry) =>
    generateSuggestions(entry.sets, entry.exercise, {
      currentPhase: options?.currentPhase,
      hasPain: options?.painExerciseIds?.includes(entry.exercise.id),
    }),
  );

  return {
    durationSeconds,
    completionRate,
    totalVolume,
    warmupVolume,
    effectiveSets,
    setsCompleted,
    setsTotal,
    mainLiftPerformance,
    rpeDistribution,
    suggestions,
  };
}

export type { WorkoutExerciseWithDetails };
