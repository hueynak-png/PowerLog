import { describe, expect, it } from '@jest/globals';

import type { WorkoutSet } from '@/src/domain/types';
import {
  calculateCompletionRate,
  calculateSetVolume,
  calculateTotalVolume,
  calculateWarmupVolume,
  countEffectiveSets,
  getWorkingSets,
  isEffectiveSet,
} from '@/src/lib/volume';

const buildSet = (overrides: Partial<WorkoutSet>): WorkoutSet => ({
  id: 'set-1',
  workoutExerciseId: 'we-1',
  setNumber: 1,
  completed: true,
  isWarmup: false,
  ...overrides,
});

describe('volume', () => {
  it('calculates set volume', () => {
    expect(calculateSetVolume(100, 5)).toBe(500);
  });

  it('filters non-warmup working sets', () => {
    const sets: WorkoutSet[] = [
      buildSet({ id: 'w1', isWarmup: true }),
      buildSet({ id: '1', isWarmup: false }),
      buildSet({ id: '2', isWarmup: false }),
    ];

    expect(getWorkingSets(sets).map((set) => set.id)).toEqual(['1', '2']);
  });

  it('calculates total volume from completed working sets only (excluding warmups)', () => {
    const sets: WorkoutSet[] = [
      buildSet({ id: 'w1', actualWeight: 60, actualReps: 10, completed: true, isWarmup: true }),
      buildSet({ id: '1', actualWeight: 100, actualReps: 5, completed: true }),
      buildSet({ id: '2', actualWeight: 80, actualReps: 8, completed: true }),
      buildSet({ id: '3', actualWeight: 60, actualReps: 10, completed: false }),
    ];

    expect(calculateTotalVolume(sets)).toBe(1140);
  });

  it('calculates warmup volume from completed warmup sets only', () => {
    const sets: WorkoutSet[] = [
      buildSet({ id: 'w1', actualWeight: 60, actualReps: 8, completed: true, isWarmup: true }),
      buildSet({ id: 'w2', actualWeight: 80, actualReps: 3, completed: false, isWarmup: true }),
      buildSet({ id: '1', actualWeight: 100, actualReps: 5, completed: true, isWarmup: false }),
    ];

    expect(calculateWarmupVolume(sets)).toBe(480);
  });

  it('calculates completion rate over working sets only', () => {
    const sets: WorkoutSet[] = [
      buildSet({ id: 'w1', completed: true, isWarmup: true }),
      buildSet({ id: 'w2', completed: true, isWarmup: true }),
      buildSet({ id: '1', completed: true }),
      buildSet({ id: '2', completed: false }),
      buildSet({ id: '3', completed: true }),
      buildSet({ id: '4', completed: false }),
    ];

    expect(calculateCompletionRate(sets)).toBe(0.5);
  });

  it('returns 0 completion rate for empty sets or warmup-only sets', () => {
    expect(calculateCompletionRate([])).toBe(0);
    expect(calculateCompletionRate([buildSet({ id: 'w1', completed: true, isWarmup: true })])).toBe(0);
  });

  it('identifies and counts effective sets (completed, non-warmup, RPE >= 6 or unlogged)', () => {
    const warmup = buildSet({ id: 'w1', completed: true, isWarmup: true, actualRpe: 6 });
    const incomplete = buildSet({ id: '1', completed: false, isWarmup: false, actualRpe: 8 });
    const recovery = buildSet({ id: '2', completed: true, isWarmup: false, actualRpe: 5.5 });
    const effectiveBorder = buildSet({ id: '3', completed: true, isWarmup: false, actualRpe: 6 });
    const effectiveUnlogged = buildSet({ id: '4', completed: true, isWarmup: false, actualRpe: undefined });

    expect(isEffectiveSet(warmup)).toBe(false);
    expect(isEffectiveSet(incomplete)).toBe(false);
    expect(isEffectiveSet(recovery)).toBe(false);
    expect(isEffectiveSet(effectiveBorder)).toBe(true);
    expect(isEffectiveSet(effectiveUnlogged)).toBe(true);

    expect(countEffectiveSets([warmup, incomplete, recovery, effectiveBorder, effectiveUnlogged])).toBe(2);
  });
});
