import { describe, expect, it } from '@jest/globals';

import type { Exercise, WorkoutSet } from '@/src/domain/types';
import {
  checkConsecutiveOvershoot,
  checkMainLiftCompletion,
  checkMissedReps,
  checkRpeOvershoot,
  generateSuggestions,
} from '@/src/lib/localRulesEngine';

const buildSet = (overrides: Partial<WorkoutSet>): WorkoutSet => ({
  id: 'set-1',
  workoutExerciseId: 'we-1',
  setNumber: 1,
  completed: true,
  isWarmup: false,
  ...overrides,
});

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

const expectMessageIncludesExercise = (
  suggestion: { message?: string } | null | undefined,
  exercise: Exercise,
): void => {
  expect(suggestion).toBeTruthy();
  const message = suggestion?.message ?? '';
  expect(message.includes(exercise.nameEn) || message.includes(exercise.nameZh)).toBe(true);
};

describe('checkRpeOvershoot', () => {
  it('returns -5 for deviation >= 1.5 and -3.5 for deviation 1.0', () => {
    expect(checkRpeOvershoot(buildSet({ plannedRpe: 8, actualRpe: 9.5 }))).toMatchObject({
      type: 'reduce_weight',
      severity: 'warning',
      suggestedAdjustmentPercent: -5,
    });

    expect(checkRpeOvershoot(buildSet({ plannedRpe: 8, actualRpe: 9.0 }))).toMatchObject({
      type: 'reduce_weight',
      severity: 'warning',
      suggestedAdjustmentPercent: -3.5,
    });
  });

  it('ignores deviations below 1.0, warmups, and incomplete sets', () => {
    expect(checkRpeOvershoot(buildSet({ plannedRpe: 8, actualRpe: 8.5 }))).toBeNull();
    expect(checkRpeOvershoot(buildSet({ plannedRpe: 8, actualRpe: 9.5, isWarmup: true }))).toBeNull();
    expect(checkRpeOvershoot(buildSet({ plannedRpe: 8, actualRpe: 9.5, completed: false }))).toBeNull();
    expect(checkRpeOvershoot(buildSet({ plannedRpe: 8 }))).toBeNull();
  });

  it('includes the exercise name when exercise is provided', () => {
    const exercise = buildExercise('competition');
    const suggestion = checkRpeOvershoot(
      buildSet({ plannedRpe: 8, actualRpe: 9.5 }),
      exercise,
    );

    expect(suggestion).toMatchObject({ type: 'reduce_weight' });
    expectMessageIncludesExercise(suggestion, exercise);
  });
});

describe('checkConsecutiveOvershoot', () => {
  it('flags two consecutive completed working sets that overshoot', () => {
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 9.0 }),
    ];

    expect(checkConsecutiveOvershoot(sets)).toMatchObject({
      type: 'stop_adding',
      severity: 'alert',
    });
  });

  it('does not flag a single overshooting set or non-consecutive overshoots', () => {
    expect(
      checkConsecutiveOvershoot([
        buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 }),
      ]),
    ).toBeNull();

    const nonConsecutive = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 8.0 }),
      buildSet({ id: '3', setNumber: 3, plannedRpe: 8, actualRpe: 9.5 }),
    ];

    expect(checkConsecutiveOvershoot(nonConsecutive)).toBeNull();
  });

  it('does not count warmup overshoots', () => {
    const sets = [
      buildSet({ id: 'w1', setNumber: 0, plannedRpe: 6, actualRpe: 8, isWarmup: true }),
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 }),
    ];

    expect(checkConsecutiveOvershoot(sets)).toBeNull();
  });

  it('includes the exercise name when exercise is provided', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 9.5 }),
    ];

    const suggestion = checkConsecutiveOvershoot(sets, exercise);

    expect(suggestion).toMatchObject({ type: 'stop_adding', severity: 'alert' });
    expectMessageIncludesExercise(suggestion, exercise);
  });
});

describe('checkMainLiftCompletion', () => {
  it('flags main lift completion below 80 percent based on working sets', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: 'w1', completed: true, isWarmup: true }),
      buildSet({ id: '1', setNumber: 1, completed: true }),
      buildSet({ id: '2', setNumber: 2, completed: true }),
      buildSet({ id: '3', setNumber: 3, completed: true }),
      buildSet({ id: '4', setNumber: 4, completed: false }),
    ];

    const suggestion = checkMainLiftCompletion(sets, exercise);

    expect(suggestion).toMatchObject({
      type: 'main_lift_underperformed',
      severity: 'warning',
    });
    expectMessageIncludesExercise(suggestion, exercise);
  });

  it('does not flag at 80 percent or 100 percent completion', () => {
    const exercise = buildExercise('competition');

    const at80Percent = [
      buildSet({ id: '1', setNumber: 1, completed: true }),
      buildSet({ id: '2', setNumber: 2, completed: true }),
      buildSet({ id: '3', setNumber: 3, completed: true }),
      buildSet({ id: '4', setNumber: 4, completed: true }),
      buildSet({ id: '5', setNumber: 5, completed: false }),
    ];

    expect(checkMainLiftCompletion(at80Percent, exercise)).toBeNull();

    const fullCompletion = [
      buildSet({ id: '1', setNumber: 1, completed: true }),
      buildSet({ id: '2', setNumber: 2, completed: true }),
    ];

    expect(checkMainLiftCompletion(fullCompletion, exercise)).toBeNull();
  });

  it('does not flag warmup-only sets', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: 'w1', setNumber: 0, completed: true, isWarmup: true }),
      buildSet({ id: 'w2', setNumber: 0, completed: true, isWarmup: true }),
    ];

    expect(checkMainLiftCompletion(sets, exercise)).toBeNull();
  });
});

describe('checkMissedReps', () => {
  it('returns stop_adding -7.5 when 2 or more reps are missed', () => {
    const exercise = buildExercise('competition');
    const suggestion = checkMissedReps(
      [buildSet({ plannedReps: 5, actualReps: 3 })],
      exercise,
    );

    expect(suggestion).toMatchObject({
      type: 'stop_adding',
      severity: 'alert',
      suggestedAdjustmentPercent: -7.5,
    });
    expectMessageIncludesExercise(suggestion, exercise);
  });

  it('returns reduce_weight -5 when 1 rep is missed', () => {
    const exercise = buildExercise('competition');
    const suggestion = checkMissedReps(
      [buildSet({ plannedReps: 5, actualReps: 4 })],
      exercise,
    );

    expect(suggestion).toMatchObject({
      type: 'reduce_weight',
      severity: 'warning',
      suggestedAdjustmentPercent: -5,
    });
    expectMessageIncludesExercise(suggestion, exercise);
  });

  it('ignores warmup and incomplete sets', () => {
    expect(
      checkMissedReps([buildSet({ plannedReps: 5, actualReps: 2, isWarmup: true })]),
    ).toBeNull();
    expect(
      checkMissedReps([buildSet({ plannedReps: 5, actualReps: 2, completed: false })]),
    ).toBeNull();
    expect(checkMissedReps([buildSet({ plannedReps: 5 })])).toBeNull();
  });
});

describe('generateSuggestions', () => {
  it('returns a pain_alert with exercise name and suppresses increase_weight when hasPain is true', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 6.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 6.5 }),
    ];

    const suggestions = generateSuggestions(sets, exercise, { hasPain: true });
    const painAlert = suggestions.find((suggestion) => suggestion.type === 'pain_alert');

    expect(painAlert).toBeDefined();
    expectMessageIncludesExercise(painAlert, exercise);
    expect(
      suggestions.some((suggestion) => suggestion.type === 'increase_weight'),
    ).toBe(false);
  });

  it('returns a single stop_adding for consecutive overshoot without stacking per-set reduce_weight', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 9.5 }),
    ];

    const suggestions = generateSuggestions(sets, exercise);
    const stopAdding = suggestions.filter((suggestion) => suggestion.type === 'stop_adding');

    expect(stopAdding).toHaveLength(1);
    expect(stopAdding[0]).toMatchObject({ severity: 'alert' });
    expectMessageIncludesExercise(stopAdding[0], exercise);
    expect(
      suggestions.filter((suggestion) => suggestion.type === 'reduce_weight'),
    ).toHaveLength(0);
  });

  it('returns a single reduce_weight for one overshooting set', () => {
    const exercise = buildExercise('competition');
    const sets = [buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 })];

    const suggestions = generateSuggestions(sets, exercise);
    const reduceWeight = suggestions.filter(
      (suggestion) => suggestion.type === 'reduce_weight',
    );

    expect(reduceWeight).toHaveLength(1);
    expectMessageIncludesExercise(reduceWeight[0], exercise);
  });

  it('aggregates multiple undershooting sets into one increase_weight for the exercise', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 8.0 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 6.5 }),
      buildSet({ id: '3', setNumber: 3, plannedRpe: 8, actualRpe: 6.5 }),
    ];

    const suggestions = generateSuggestions(sets, exercise);
    const increaseWeight = suggestions.filter(
      (suggestion) => suggestion.type === 'increase_weight',
    );

    expect(increaseWeight).toHaveLength(1);
    expectMessageIncludesExercise(increaseWeight[0], exercise);
  });

  it('aggregates five sets with three low sets and a low final set into one increase_weight', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 7.0 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 8.0 }),
      buildSet({ id: '3', setNumber: 3, plannedRpe: 8, actualRpe: 8.0 }),
      buildSet({ id: '4', setNumber: 4, plannedRpe: 8, actualRpe: 6.5 }),
      buildSet({ id: '5', setNumber: 5, plannedRpe: 8, actualRpe: 7.0 }),
    ];

    const suggestions = generateSuggestions(sets, exercise);
    const increaseWeight = suggestions.filter(
      (suggestion) => suggestion.type === 'increase_weight',
    );

    expect(increaseWeight).toHaveLength(1);
    expectMessageIncludesExercise(increaseWeight[0], exercise);
  });

  it('does not generate increase_weight when only the first set is low and later sets hit planned RPE', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 7.0 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 8.0 }),
      buildSet({ id: '3', setNumber: 3, plannedRpe: 8, actualRpe: 8.0 }),
    ];

    const suggestions = generateSuggestions(sets, exercise);

    expect(
      suggestions.filter((suggestion) => suggestion.type === 'increase_weight'),
    ).toHaveLength(0);
  });

  it('does not generate increase_weight for an accessory exercise with all low RPE sets', () => {
    const accessoryExercise = buildExercise('accessory');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 6.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 6.5 }),
    ];

    const suggestions = generateSuggestions(sets, accessoryExercise);

    expect(
      suggestions.filter((suggestion) => suggestion.type === 'increase_weight'),
    ).toHaveLength(0);
  });

  it('does not generate increase_weight for low RPE Back-off sets', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 8.0 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 6.5, setLabel: 'Back-off' }),
      buildSet({ id: '3', setNumber: 3, plannedRpe: 8, actualRpe: 6.5, setLabel: 'Back-off' }),
    ];

    const suggestions = generateSuggestions(sets, exercise);

    expect(
      suggestions.filter((suggestion) => suggestion.type === 'increase_weight'),
    ).toHaveLength(0);
  });

  it('handles a single top set at 1.0 below plan versus 1.5 below plan', () => {
    const exercise = buildExercise('competition');

    const atOneBelow = generateSuggestions(
      [buildSet({ plannedRpe: 8, actualRpe: 7.0, setLabel: 'Top set' })],
      exercise,
    );

    expect(
      atOneBelow.filter((suggestion) => suggestion.type === 'increase_weight'),
    ).toHaveLength(0);

    const atOnePointFiveBelow = generateSuggestions(
      [buildSet({ plannedRpe: 8, actualRpe: 6.5, setLabel: 'Top set' })],
      exercise,
    );
    const increaseWeight = atOnePointFiveBelow.filter(
      (suggestion) => suggestion.type === 'increase_weight',
    );

    expect(increaseWeight).toHaveLength(1);
    expectMessageIncludesExercise(increaseWeight[0], exercise);
  });

  it('never emits contradictory increase_weight and reduce_weight/stop_adding for the same exercise', () => {
    const exercise = buildExercise('competition');
    // Set 1 overshot RPE strongly (+1.5), Sets 2-3 felt light (-1.5)
    const mixedSets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 9.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 6.5 }),
      buildSet({ id: '3', setNumber: 3, plannedRpe: 8, actualRpe: 6.5 }),
    ];

    const suggestions = generateSuggestions(mixedSets, exercise);
    const loadTypes = suggestions
      .map((s) => s.type)
      .filter((t) => ['pain_alert', 'stop_adding', 'reduce_weight', 'increase_weight'].includes(t));

    expect(loadTypes).toEqual(['reduce_weight']);
    expect(suggestions.some((s) => s.type === 'increase_weight')).toBe(false);
  });

  it('collapses missed reps and RPE overshoot into a single highest-severity load directive', () => {
    const exercise = buildExercise('competition');
    const sets = [
      buildSet({ id: '1', setNumber: 1, plannedReps: 5, actualReps: 3, plannedRpe: 8, actualRpe: 9.5 }),
      buildSet({ id: '2', setNumber: 2, plannedReps: 5, actualReps: 4, plannedRpe: 8, actualRpe: 9.0 }),
    ];

    const suggestions = generateSuggestions(sets, exercise);
    const loadDirectives = suggestions.filter((s) =>
      ['pain_alert', 'stop_adding', 'reduce_weight', 'increase_weight'].includes(s.type),
    );

    expect(loadDirectives).toHaveLength(1);
    expect(loadDirectives[0]).toMatchObject({ type: 'stop_adding', severity: 'alert' });
  });

  it('suppresses increase_weight and prefers conservative guidance when muscleReadinessPct < 50', () => {
    const exercise = buildExercise('competition');
    const lightSets = [
      buildSet({ id: '1', setNumber: 1, plannedRpe: 8, actualRpe: 6.5 }),
      buildSet({ id: '2', setNumber: 2, plannedRpe: 8, actualRpe: 6.5 }),
    ];

    const lowReadiness = generateSuggestions(lightSets, exercise, { muscleReadinessPct: 42 });
    expect(lowReadiness.some((s) => s.type === 'increase_weight')).toBe(false);
    expect(lowReadiness).toHaveLength(1);
    expect(lowReadiness[0]).toMatchObject({
      type: 'stop_adding',
      severity: 'info',
      suggestedAdjustmentPercent: 0,
    });
    expect(lowReadiness[0]?.message).toContain('42%');

    const healthyReadiness = generateSuggestions(lightSets, exercise, { muscleReadinessPct: 78 });
    expect(healthyReadiness.some((s) => s.type === 'increase_weight')).toBe(true);
  });
});
