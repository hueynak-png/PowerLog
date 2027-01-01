import { describe, expect, it } from '@jest/globals';

import type {
  Exercise,
  SetFormAnalysisRecord,
  WorkoutExercise,
  WorkoutSet,
} from '@/src/domain/types';
import { calculateWorkoutSummary } from '@/src/lib/workoutSummary';

const buildSet = (overrides: Partial<WorkoutSet>): WorkoutSet => ({
  id: 'set-1',
  workoutExerciseId: 'we-1',
  setNumber: 1,
  completed: true,
  isWarmup: false,
  ...overrides,
});

const buildExercise = (overrides: Partial<Exercise>): Exercise => ({
  id: 'ex-1',
  nameEn: 'Squat',
  nameZh: '深蹲',
  category: 'barbell',
  liftFamily: 'squat',
  role: 'competition',
  muscleGroups: ['quads'],
  isCustom: false,
  ...overrides,
});

const buildWorkoutExercise = (overrides: Partial<WorkoutExercise>): WorkoutExercise => ({
  id: 'we-1',
  workoutSessionId: 'ws-1',
  exerciseId: 'ex-1',
  orderIndex: 0,
  ...overrides,
});

describe('workoutSummary', () => {
  it('returns zero values for an empty workout', () => {
    const summary = calculateWorkoutSummary([], 0);

    expect(summary).toEqual({
      durationSeconds: 0,
      completionRate: 0,
      totalVolume: 0,
      warmupVolume: 0,
      effectiveSets: 0,
      setsCompleted: 0,
      setsTotal: 0,
      mainLiftPerformance: [],
      rpeDistribution: { recovery: 0, low: 0, medium: 0, high: 0 },
      suggestions: [],
    });
  });

  it('excludes warmups from working volume, counts, completion rate, and main lift performance', () => {
    const exercises = [
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-1', exerciseId: 'ex-1' }),
        exercise: buildExercise({ id: 'ex-1', role: 'competition' }),
        sets: [
          buildSet({ id: 'w1', actualWeight: 60, actualReps: 8, actualRpe: 5, completed: true, isWarmup: true }),
          buildSet({ id: 'w2', actualWeight: 80, actualReps: 3, actualRpe: 6, completed: true, isWarmup: true }),
          buildSet({ id: '1', actualWeight: 100, actualReps: 5, actualRpe: 8, completed: true }),
          buildSet({ id: '2', actualWeight: 110, actualReps: 3, actualRpe: 8.5, completed: true }),
          buildSet({ id: '3', actualWeight: 105, actualReps: 4, actualRpe: 8, completed: false }),
        ],
      },
    ];

    const summary = calculateWorkoutSummary(exercises, 1200);

    expect(summary.totalVolume).toBe(830);
    expect(summary.warmupVolume).toBe(720);
    expect(summary.effectiveSets).toBe(2);
    expect(summary.setsCompleted).toBe(2);
    expect(summary.setsTotal).toBe(3);
    expect(summary.completionRate).toBeCloseTo(2 / 3);
    expect(summary.mainLiftPerformance).toEqual([
      {
        exerciseId: 'ex-1',
        exerciseNameEn: 'Squat',
        exerciseNameZh: '深蹲',
        topWeight: 110,
        topReps: 5,
        avgRpe: 8.25,
        allSetsCompleted: false,
      },
    ]);
  });

  it('counts continuous RPE bands with recovery and zero dead zones', () => {
    const exercises = [
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-1' }),
        exercise: buildExercise({ role: 'accessory' }),
        sets: [
          buildSet({ id: 'w1', actualRpe: 6, completed: true, isWarmup: true }),
          buildSet({ id: 'inc', actualRpe: 9, completed: false, isWarmup: false }),
          buildSet({ id: 'rec1', actualRpe: 5.5, completed: true }),
          buildSet({ id: 'low1', actualRpe: 6, completed: true }),
          buildSet({ id: 'low2', actualRpe: 7.25, completed: true }),
          buildSet({ id: 'med1', actualRpe: 7.5, completed: true }),
          buildSet({ id: 'med2', actualRpe: 8.75, completed: true }),
          buildSet({ id: 'high1', actualRpe: 9, completed: true }),
          buildSet({ id: 'high2', actualRpe: 9.5, completed: true }),
          buildSet({ id: 'unlogged', actualRpe: undefined, completed: true }),
        ],
      },
    ];

    const summary = calculateWorkoutSummary(exercises, 600);

    expect(summary.rpeDistribution).toEqual({
      recovery: 1,
      low: 2,
      medium: 2,
      high: 2,
    });
    expect(summary.effectiveSets).toBe(7);
  });

  it('forwards phase and pain options to rule generation', () => {
    const exercises = [
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-1', exerciseId: 'ex-1' }),
        exercise: buildExercise({ id: 'ex-1', role: 'competition' }),
        sets: [buildSet({ id: '1', plannedRpe: 8, actualRpe: 6, completed: true })],
      },
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-2', exerciseId: 'ex-2' }),
        exercise: buildExercise({ id: 'ex-2', role: 'accessory', nameEn: 'Leg Press', nameZh: '腿举' }),
        sets: [buildSet({ id: '2', workoutExerciseId: 'we-2', plannedRpe: 8, actualRpe: 6, completed: true })],
      },
    ];

    const summary = calculateWorkoutSummary(exercises, 900, {
      currentPhase: 'deload',
      painExerciseIds: ['ex-2'],
    });

    expect(summary.suggestions.map((s) => s.type)).toEqual(['pain_alert']);
  });

  it('aggregates one increase suggestion for main lift undershoot while skipping accessory and back-off sets', () => {
    const exercises = [
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-1', exerciseId: 'ex-1' }),
        exercise: buildExercise({ id: 'ex-1', role: 'competition', nameEn: 'Squat', nameZh: '深蹲' }),
        sets: [
          buildSet({ id: 'sq-1', workoutExerciseId: 'we-1', setNumber: 1, plannedRpe: 8, actualRpe: 8 }),
          buildSet({ id: 'sq-2', workoutExerciseId: 'we-1', setNumber: 2, plannedRpe: 8, actualRpe: 7 }),
          buildSet({ id: 'sq-3', workoutExerciseId: 'we-1', setNumber: 3, plannedRpe: 8, actualRpe: 8 }),
          buildSet({ id: 'sq-4', workoutExerciseId: 'we-1', setNumber: 4, plannedRpe: 8, actualRpe: 7 }),
          buildSet({ id: 'sq-5', workoutExerciseId: 'we-1', setNumber: 5, plannedRpe: 8, actualRpe: 7 }),
        ],
      },
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-2', exerciseId: 'ex-2', orderIndex: 1 }),
        exercise: buildExercise({ id: 'ex-2', role: 'accessory', nameEn: 'Leg Press', nameZh: '腿举' }),
        sets: [
          buildSet({ id: 'lp-1', workoutExerciseId: 'we-2', setNumber: 1, plannedRpe: 8, actualRpe: 6.5 }),
          buildSet({ id: 'lp-2', workoutExerciseId: 'we-2', setNumber: 2, plannedRpe: 8, actualRpe: 6.5 }),
        ],
      },
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-3', exerciseId: 'ex-3', orderIndex: 2 }),
        exercise: buildExercise({ id: 'ex-3', role: 'competition', nameEn: 'Deadlift', nameZh: '硬拉' }),
        sets: [
          buildSet({ id: 'dl-1', workoutExerciseId: 'we-3', setNumber: 1, plannedRpe: 8, actualRpe: 8 }),
          buildSet({
            id: 'dl-2',
            workoutExerciseId: 'we-3',
            setNumber: 2,
            setLabel: 'Back-off',
            plannedRpe: 6,
            actualRpe: 4.5,
          }),
        ],
      },
    ];

    const summary = calculateWorkoutSummary(exercises, 1800);

    const increaseSuggestions = summary.suggestions.filter(
      (suggestion) => suggestion.type === 'increase_weight',
    );

    expect(increaseSuggestions).toHaveLength(1);
    expect(increaseSuggestions[0]?.message).toMatch(/Squat|深蹲/);
    expect(summary.suggestions).toHaveLength(1);
  });

  it('incorporates linked form analyses into highlights and suppresses conflicting load increases', () => {
    const exercises = [
      {
        workoutExercise: buildWorkoutExercise({ id: 'we-1', exerciseId: 'ex-sq' }),
        exercise: buildExercise({ id: 'ex-sq', role: 'competition', nameEn: 'Squat', nameZh: '深蹲' }),
        sets: [
          buildSet({ id: 'sq-1', workoutExerciseId: 'we-1', setNumber: 1, plannedRpe: 8.5, actualRpe: 6.5 }),
          buildSet({ id: 'sq-2', workoutExerciseId: 'we-1', setNumber: 2, plannedRpe: 8.5, actualRpe: 6.5 }),
        ],
      },
    ];

    const formAnalyses: SetFormAnalysisRecord[] = [
      {
        id: 'fa-1',
        workoutSetId: 'sq-2',
        workoutSessionId: 'ws-1',
        exerciseId: 'ex-sq',
        exerciseNameEn: 'Squat',
        exerciseNameZh: '深蹲',
        liftFamily: 'squat',
        analyzedAt: '2026-05-04T10:30:00Z',
        analyzedDate: '2026-05-04',
        source: 'video',
        weightKg: 140,
        repCount: 5,
        velocityLossPct: 32,
        calibrated: true,
        firstRepMcvMs: 0.62,
        lastRepMcvMs: 0.42,
        suggestedRpe: 8.5,
        actualRpeAtSave: 6.5,
        depthPassRate: 0.6,
        avgTorsoLeanDeg: 44,
        maxBarDriftNorm: 0.09,
        flagSummary: { insufficient_depth: 2 },
        reps: [],
        aiFeedback: null,
      },
    ];

    const summary = calculateWorkoutSummary(exercises, 1800, { formAnalyses });
    expect(summary.formHighlights).toBeDefined();
    expect(summary.formHighlights?.analyzedSetsCount).toBe(1);
    expect(summary.formHighlights?.avgVelocityLossPct).toBe(32);
    expect(summary.suggestions.some((s) => s.type === 'increase_weight')).toBe(false);
    expect(summary.suggestions.some((s) => s.type === 'stop_adding')).toBe(true);
  });
});
