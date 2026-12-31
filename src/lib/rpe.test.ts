import { describe, expect, it } from '@jest/globals';

import type { Exercise } from '@/src/domain/types';
import { getRpeDeviation, isMainLift } from '@/src/lib/rpe';

const buildExercise = (role: Exercise['role']): Exercise => ({
  id: 'ex-1',
  nameEn: 'Squat',
  nameZh: '深蹲',
  category: 'barbell',
  liftFamily: 'squat',
  role,
  muscleGroups: ['quads'],
  isCustom: false,
});

describe('rpe', () => {
  it('identifies main lifts', () => {
    expect(isMainLift(buildExercise('competition'))).toBe(true);
    expect(isMainLift(buildExercise('variation'))).toBe(true);
    expect(isMainLift(buildExercise('accessory'))).toBe(false);
  });

  it('calculates RPE deviation', () => {
    expect(getRpeDeviation(8, 8.5)).toBe(0.5);
  });
});
