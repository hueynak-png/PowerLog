import { describe, expect, it } from '@jest/globals';
import type { WorkoutSet } from '@/src/domain/types';
import type { SetLoadGuidance } from './setGuidance';
import {
  computeNextExercisePrescription,
  computeNextSetSuggestedWeight,
  getLoadIncrementForEquipment,
  parseRepRange,
  roundToIncrement,
} from './exerciseProgression';

const makePreviousSet = (
  actualWeight: number | null,
  actualReps: number | null,
  actualRpe: number | null = null,
) => ({
  actualWeight,
  actualReps,
  actualRpe,
});

const makeWorkoutSet = (overrides: Partial<WorkoutSet> = {}): WorkoutSet =>
  ({
    completed: true,
    isWarmup: false,
    setNumber: 1,
    actualWeight: null,
    ...overrides,
  } as unknown as WorkoutSet);

const makeGuidance = (
  action: SetLoadGuidance['action'],
  adjustmentPercent: number,
): SetLoadGuidance =>
  ({
    action,
    adjustmentPercent,
  } as unknown as SetLoadGuidance);

describe('parseRepRange', () => {
  it('parses hyphenated rep ranges', () => {
    expect(parseRepRange('8-12', null)).toEqual({ min: 8, max: 12 });
  });

  it('parses en-dash rep ranges', () => {
    expect(parseRepRange('10–15', null)).toEqual({ min: 10, max: 15 });
  });

  it('parses single rep values', () => {
    expect(parseRepRange('6', null)).toEqual({ min: 6, max: 6 });
  });

  it('uses fallback reps when the rep range is missing or invalid', () => {
    expect(parseRepRange(null, 10)).toEqual({ min: 10, max: 10 });
    expect(parseRepRange('not a range', 8)).toEqual({ min: 8, max: 8 });
    expect(parseRepRange('0', 7)).toEqual({ min: 7, max: 7 });
  });

  it('returns null when there is no valid range or fallback', () => {
    expect(parseRepRange('not a range', null)).toBeNull();
    expect(parseRepRange(undefined, null)).toBeNull();
  });
});

describe('getLoadIncrementForEquipment', () => {
  it('uses a 2 kg step for dumbbells under 20 kg', () => {
    expect(getLoadIncrementForEquipment('dumbbell', 14)).toBe(2);
    expect(getLoadIncrementForEquipment('Dumbbell', 19.5)).toBe(2);
  });

  it('uses a 2.5 kg step for dumbbells at or above 20 kg', () => {
    expect(getLoadIncrementForEquipment('dumbbell', 20)).toBe(2.5);
    expect(getLoadIncrementForEquipment('dumbbell', 30)).toBe(2.5);
  });

  it('uses a 5 kg step for lower-body machine loads at or above 60 kg', () => {
    expect(getLoadIncrementForEquipment('machine', 60, ['quadriceps'])).toBe(5);
    expect(getLoadIncrementForEquipment('machine', 80, ['hamstrings'])).toBe(5);
    expect(getLoadIncrementForEquipment('machine', 60, ['glutes'])).toBe(5);
  });

  it('uses a 2.5 kg step for upper-body machines and lower-body machines below 60 kg', () => {
    expect(getLoadIncrementForEquipment('machine', 60, ['chest'])).toBe(2.5);
    expect(getLoadIncrementForEquipment('machine', 60)).toBe(2.5);
    expect(getLoadIncrementForEquipment('machine', 50, ['quadriceps'])).toBe(2.5);
  });

  it('uses a 2.5 kg step for cable, barbell, and unknown equipment', () => {
    expect(getLoadIncrementForEquipment('cable', 40)).toBe(2.5);
    expect(getLoadIncrementForEquipment('barbell', 100)).toBe(2.5);
    expect(getLoadIncrementForEquipment(undefined, 40)).toBe(2.5);
  });
});

describe('roundToIncrement', () => {
  it('rounds to the nearest equipment increment', () => {
    expect(roundToIncrement(42.4, 2.5)).toBe(42.5);
    expect(roundToIncrement(43.6, 5)).toBe(45);
  });

  it('rounds to one decimal place when the increment is invalid', () => {
    expect(roundToIncrement(12.34, 0)).toBe(12.3);
    expect(roundToIncrement(12.36, -2)).toBe(12.4);
  });

  it('returns zero for non-finite values or negative results', () => {
    expect(roundToIncrement(Number.NaN, 2.5)).toBe(0);
    expect(roundToIncrement(-3, 2.5)).toBe(0);
  });
});

describe('computeNextExercisePrescription', () => {
  it('calibrates when there is no previous history', () => {
    const result = computeNextExercisePrescription({
      previousSets: [],
      equipment: 'cable',
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 8,
    });

    expect(result.action).toBe('calibrate');
    expect(result.recommendedWeight).toBeNull();
    expect(result.recommendedReps).toBe(8);
  });

  it('increases load and resets to the bottom of the rep range after hitting the top', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(40, 12, 7.5),
        makePreviousSet(40, 12, 7.5),
        makePreviousSet(40, 12, 7.5),
      ],
      equipment: 'cable',
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 8,
    });

    expect(result.action).toBe('increase_load');
    expect(result.recommendedWeight).toBe(42.5);
    expect(result.recommendedReps).toBe(8);
  });

  it('keeps weight and adds a rep in the middle of the rep range', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(14, 10, 7.5),
        makePreviousSet(14, 10, 7.5),
        makePreviousSet(14, 10, 7.5),
      ],
      equipment: 'dumbbell',
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 8,
    });

    expect(result.action).toBe('increase_reps');
    expect(result.recommendedWeight).toBe(14);
    expect(result.recommendedReps).toBe(11);
  });

  it('increases load when RPE is far below target even without hitting the top rep', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(14, 10, 5.5),
        makePreviousSet(14, 10, 5.5),
        makePreviousSet(14, 10, 5.5),
      ],
      equipment: 'dumbbell',
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 8,
    });

    expect(result.action).toBe('increase_load');
    expect(result.recommendedWeight).toBe(16);
    expect(result.recommendedReps).toBe(8);
  });

  it('reduces load when RPE is well above target', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(50, 8, 9.5),
        makePreviousSet(50, 8, 9.5),
        makePreviousSet(50, 8, 9.5),
      ],
      equipment: 'machine',
      muscleGroups: ['chest'],
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 7.5,
    });

    expect(result.action).toBe('reduce_load');
    expect(result.recommendedWeight).toBe(47.5);
    expect(result.recommendedReps).toBe(8);
  });

  it('reduces load by 12.5% rounded to the equipment increment during a deload week', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(80, 10, 7.5),
        makePreviousSet(80, 10, 7.5),
        makePreviousSet(80, 10, 7.5),
      ],
      equipment: 'machine',
      muscleGroups: ['quadriceps'],
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 8,
      phase: 'deload',
    });

    expect(result.action).toBe('deload');
    expect(result.recommendedWeight).toBe(70);
    expect(result.recommendedReps).toBe(8);
  });

  it('selects the top ramp load from a calibration day and progresses from it', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(30, 12, 7),
        makePreviousSet(35, 12, 7),
        makePreviousSet(40, 12, 7),
      ],
      equipment: 'barbell',
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 8,
    });

    expect(result.action).toBe('increase_load');
    expect(result.recommendedWeight).toBe(42.5);
    expect(result.recommendedReps).toBe(8);
  });

  it('selects the modal working load from top-set plus back-off sets', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(50, 12, 7),
        makePreviousSet(50, 12, 7),
        makePreviousSet(45, 12, 7),
      ],
      equipment: 'barbell',
      targetSets: 3,
      targetRepRange: '8-12',
      targetRpe: 8,
    });

    expect(result.action).toBe('increase_load');
    expect(result.recommendedWeight).toBe(52.5);
    expect(result.recommendedReps).toBe(8);
  });

  it('holds the working load when reps are missed without excessive RPE', () => {
    const result = computeNextExercisePrescription({
      previousSets: [
        makePreviousSet(50, 7, 8),
        makePreviousSet(50, 7, 8),
        makePreviousSet(50, 7, 8),
      ],
      equipment: 'barbell',
      targetSets: 3,
      targetRepRange: '8',
      targetRpe: 8,
    });

    expect(result.action).toBe('hold');
    expect(result.recommendedWeight).toBe(50);
    expect(result.recommendedReps).toBe(8);
  });
});

describe('computeNextSetSuggestedWeight', () => {
  it('ensures at least one increment is added for add guidance when percentage rounding does not increase load', () => {
    const sets = [
      makeWorkoutSet({
        setNumber: 1,
        actualWeight: 40,
        completed: true,
        isWarmup: false,
      }),
    ];

    expect(
      computeNextSetSuggestedWeight(sets, makeGuidance('add', 2.5), 'cable'),
    ).toBe(42.5);
  });

  it('uses the dumbbell increment when adding load from 12 kg', () => {
    const sets = [
      makeWorkoutSet({
        setNumber: 1,
        actualWeight: 12,
        completed: true,
        isWarmup: false,
      }),
    ];

    expect(
      computeNextSetSuggestedWeight(sets, makeGuidance('add', 2.5), 'dumbbell'),
    ).toBe(14);
  });

  it('reduces load for reduce guidance', () => {
    const sets = [
      makeWorkoutSet({
        setNumber: 1,
        actualWeight: 60,
        completed: true,
        isWarmup: false,
      }),
    ];

    expect(
      computeNextSetSuggestedWeight(sets, makeGuidance('reduce', -5), 'barbell'),
    ).toBe(57.5);
  });

  it('returns the last completed working weight for hold guidance', () => {
    const sets = [
      makeWorkoutSet({
        setNumber: 1,
        actualWeight: 40,
        completed: true,
        isWarmup: true,
      }),
      makeWorkoutSet({
        setNumber: 2,
        actualWeight: 45,
        completed: true,
        isWarmup: false,
      }),
      makeWorkoutSet({
        setNumber: 3,
        actualWeight: 50,
        completed: false,
        isWarmup: false,
      }),
    ];

    expect(
      computeNextSetSuggestedWeight(sets, makeGuidance('hold', 0), 'cable'),
    ).toBe(45);
  });

  it('returns null when there are no completed working sets', () => {
    const sets = [
      makeWorkoutSet({
        setNumber: 1,
        actualWeight: 40,
        completed: true,
        isWarmup: true,
      }),
      makeWorkoutSet({
        setNumber: 2,
        actualWeight: 45,
        completed: false,
        isWarmup: false,
      }),
    ];

    expect(
      computeNextSetSuggestedWeight(sets, makeGuidance('add', 5), 'cable'),
    ).toBeNull();
    expect(
      computeNextSetSuggestedWeight([], makeGuidance('add', 5), 'cable'),
    ).toBeNull();
  });

  it('returns null when guidance is null', () => {
    const sets = [
      makeWorkoutSet({
        setNumber: 1,
        actualWeight: 40,
        completed: true,
        isWarmup: false,
      }),
    ];

    expect(computeNextSetSuggestedWeight(sets, null, 'cable')).toBeNull();
  });
});
