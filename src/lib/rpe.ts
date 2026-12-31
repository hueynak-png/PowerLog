import type { Exercise } from '@/src/domain/types';

export const isMainLift = (exercise: Exercise): boolean =>
  exercise.role === 'competition' || exercise.role === 'variation';

export const getRpeDeviation = (planned: number, actual: number): number => actual - planned;
