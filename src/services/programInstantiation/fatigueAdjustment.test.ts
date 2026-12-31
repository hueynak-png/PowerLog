import type { PlannedSet } from '@/src/domain/types';
import { roundToPlateIncrement } from '@/src/lib/e1rm';
import { buildAdjustmentSummary, sanitizeAndApplyAdjustments } from './fatigueAdjustment';
import type { AiAdjustmentPatch, SanitizedAdjustment } from './fatigueAdjustment';

/**
 * PlannedSet is intentionally constructed loosely — the adjustment logic only reads
 * `id`, `plannedExerciseId`, `targetLoad` and `baseTargetLoad`.
 */
const makeSet = (
  id: string,
  plannedExerciseId: string,
  targetLoad: number | null,
  baseTargetLoad: number | null = targetLoad,
): PlannedSet =>
  ({
    id,
    plannedExerciseId,
    targetLoad,
    baseTargetLoad,
    setNumber: 1,
    targetReps: 5,
    targetRpe: 8,
  }) as unknown as PlannedSet;

const makePatch = (
  plannedSetId: string,
  overrides: Partial<AiAdjustmentPatch> = {},
): AiAdjustmentPatch => ({
  plannedSetId,
  action: 'adjust_load',
  reason: 'Fatigue detected',
  ...overrides,
});

const makeExerciseSets = (count: number, exerciseId = 'ex-1'): PlannedSet[] =>
  Array.from({ length: count }, (_, i) => makeSet(`${exerciseId}-s${i + 1}`, exerciseId, 100));

describe('sanitizeAndApplyAdjustments — deload / peak / test weeks', () => {
  const set = makeSet('s1', 'ex-1', 100);

  it.each(['deload', 'peak', 'test'])('blocks an upward loadMultiplier on a %s week', (weekPhase) => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { action: 'adjust_load', loadMultiplier: 1.05 })],
      weekPhase,
      'main',
      'squat',
    );

    expect(results).toHaveLength(0);
  });

  it.each(['deload', 'peak', 'test'])('still allows a downward loadMultiplier on a %s week', (weekPhase) => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { action: 'adjust_load', loadMultiplier: 0.95 })],
      weekPhase,
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBeCloseTo(0.95, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(95, 6);
  });

  it.each(['deload', 'peak', 'test'])(
    'applies a neutral load when no loadMultiplier is supplied on a %s week',
    (weekPhase) => {
      const results = sanitizeAndApplyAdjustments(
        [set],
        [makePatch('s1', { action: 'adjust_load' })],
        weekPhase,
        'main',
        'squat',
      );

      expect(results).toHaveLength(1);
      expect(results[0].loadMultiplier).toBeCloseTo(1.0, 6);
      expect(results[0].newTargetLoad).toBeCloseTo(100, 6);
    },
  );

  it('allows upward adjustments on regular (non-taper) weeks', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { action: 'adjust_load', loadMultiplier: 1.05 })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBeCloseTo(1.05, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(105, 6);
  });
});

describe('sanitizeAndApplyAdjustments — accessory guard', () => {
  const set = makeSet('s1', 'ex-1', 100);

  it('skips accessory sets when the reason does not mention "accessory"', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.95, reason: 'Athlete reported high fatigue' })],
      'accumulation',
      'accessory',
      'squat',
    );

    expect(results).toHaveLength(0);
  });

  it('applies accessory adjustments when the reason mentions "accessory"', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.95, reason: 'Lower accessory volume this week' })],
      'accumulation',
      'accessory',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBeCloseTo(0.95, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(95, 6);
  });

  it('matches the "accessory" keyword case-insensitively', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.95, reason: 'ACCESSORY fatigue noted' })],
      'accumulation',
      'accessory',
      'squat',
    );

    expect(results).toHaveLength(1);
  });

  it('treats a capitalised exerciseRole as accessory', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.95, reason: 'Fatigue detected' })],
      'accumulation',
      'Accessory',
      'squat',
    );

    expect(results).toHaveLength(0);
  });

  it('does not apply the accessory guard to primary work', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.95, reason: 'Fatigue detected' })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
  });
});

describe('sanitizeAndApplyAdjustments — reactive volume reduction', () => {
  const removalPatches = (sets: PlannedSet[]): AiAdjustmentPatch[] =>
    sets.map((s) => makePatch(s.id, { action: 'reduce_sets', reason: 'Reactive volume reduction' }));

  it('caps removals at 50% for a 4-set exercise (at most 2 removed)', () => {
    const sets = makeExerciseSets(4, 'ex-1');

    const results = sanitizeAndApplyAdjustments(
      sets,
      removalPatches(sets),
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(2);
    expect(results.every((r) => r.removeSet === true)).toBe(true);
  });

  it('caps removals at 50% for a 3-set exercise (at most 1 removed)', () => {
    const sets = makeExerciseSets(3, 'ex-1');

    const results = sanitizeAndApplyAdjustments(
      sets,
      removalPatches(sets),
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].removeSet).toBe(true);
  });

  it('removes at most 1 of 2 sets', () => {
    const sets = makeExerciseSets(2, 'ex-1');

    const results = sanitizeAndApplyAdjustments(
      sets,
      removalPatches(sets),
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].removeSet).toBe(true);
  });

  it('never removes the only set of an exercise (1 set -> 0 removed)', () => {
    const sets = makeExerciseSets(1, 'ex-1');

    const results = sanitizeAndApplyAdjustments(
      sets,
      removalPatches(sets),
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(0);
  });

  it('returns removal results with neutral load data and the patch reason', () => {
    const sets = makeExerciseSets(2, 'ex-1');

    const results = sanitizeAndApplyAdjustments(
      sets,
      [makePatch('ex-1-s1', { action: 'reduce_sets', reason: 'Back-off due to fatigue' })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].set.id).toBe('ex-1-s1');
    expect(results[0].loadMultiplier).toBeCloseTo(1.0, 6);
    expect(results[0].newTargetLoad).toBe(100);
    expect(results[0].rpeDelta).toBe(0);
    expect(results[0].removeSet).toBe(true);
    expect(results[0].reason).toBe('Back-off due to fatigue');
  });

  it('treats removeSet: true as a volume reduction even when action is adjust_load', () => {
    const sets = makeExerciseSets(2, 'ex-1');

    const results = sanitizeAndApplyAdjustments(
      sets,
      [
        makePatch('ex-1-s1', { action: 'adjust_load', removeSet: true, loadMultiplier: 0.9 }),
        makePatch('ex-1-s2', { action: 'adjust_load', removeSet: true, loadMultiplier: 0.9 }),
      ],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].removeSet).toBe(true);
    // Removal wins over the load adjustment, so load data stays neutral.
    expect(results[0].loadMultiplier).toBeCloseTo(1.0, 6);
    expect(results[0].newTargetLoad).toBe(100);
  });

  it('enforces the volume cap independently per plannedExerciseId', () => {
    const ex1 = makeExerciseSets(4, 'ex-1');
    const ex2 = makeExerciseSets(2, 'ex-2');

    const results = sanitizeAndApplyAdjustments(
      [...ex1, ...ex2],
      removalPatches([...ex1, ...ex2]),
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(3);
    expect(results.filter((r) => r.set.plannedExerciseId === 'ex-1')).toHaveLength(2);
    expect(results.filter((r) => r.set.plannedExerciseId === 'ex-2')).toHaveLength(1);
    expect(results.every((r) => r.removeSet === true)).toBe(true);
  });
});

describe('sanitizeAndApplyAdjustments — RPE-only sets', () => {
  const rpeOnlySet = makeSet('s1', 'ex-1', null, null);

  it('skips adjust_load when the set has no target load', () => {
    const results = sanitizeAndApplyAdjustments(
      [rpeOnlySet],
      [makePatch('s1', { action: 'adjust_load', loadMultiplier: 0.95 })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(0);
  });

  it('applies adjust_rpe without touching the load', () => {
    const results = sanitizeAndApplyAdjustments(
      [rpeOnlySet],
      [makePatch('s1', { action: 'adjust_rpe', rpeDelta: -0.25, reason: 'Keep RPE in check' })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].rpeDelta).toBeCloseTo(-0.25, 6);
    expect(results[0].loadMultiplier).toBeCloseTo(1.0, 6);
    expect(results[0].newTargetLoad).toBeUndefined();
    expect(results[0].removeSet).toBeUndefined();
    expect(results[0].reason).toBe('Keep RPE in check');
  });

  it.each([
    [-2, -0.5],
    [-0.9, -0.5],
    [0.3, 0.3],
    [0.9, 0.5],
    [2, 0.5],
  ])('clamps rpeDelta %s to %s', (input, expected) => {
    const results = sanitizeAndApplyAdjustments(
      [rpeOnlySet],
      [makePatch('s1', { action: 'adjust_rpe', rpeDelta: input })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].rpeDelta).toBeCloseTo(expected as number, 6);
  });

  it('skips adjust_rpe when rpeDelta is missing', () => {
    const results = sanitizeAndApplyAdjustments(
      [rpeOnlySet],
      [makePatch('s1', { action: 'adjust_rpe' })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(0);
  });

  it('treats sets with a load as load-bearing (RPE delta is clamped but load is still applied)', () => {
    const loadedSet = makeSet('s1', 'ex-1', 100, 100);

    const results = sanitizeAndApplyAdjustments(
      [loadedSet],
      [makePatch('s1', { action: 'adjust_load', loadMultiplier: 0.95, rpeDelta: -2 })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].newTargetLoad).toBeCloseTo(95, 6);
    expect(results[0].rpeDelta).toBeCloseTo(-0.5, 6);
  });
});

describe('sanitizeAndApplyAdjustments — load multiplier clamping', () => {
  const set = makeSet('s1', 'ex-1', 100);

  it('clamps the lower bound to 0.90 for normal readiness', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.5 })],
      'accumulation',
      'main',
      'squat',
      { overallReadiness: 'normal' },
    );

    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBeCloseTo(0.9, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(90, 6);
  });

  it('uses 0.90 as the default lower bound when readiness is not supplied', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.4 })],
      'accumulation',
      'main',
      'squat',
    );

    expect(results[0].loadMultiplier).toBeCloseTo(0.9, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(90, 6);
  });

  it('clamps the upper bound to 1.05 on regular weeks', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 1.5 })],
      'accumulation',
      'main',
      'squat',
      { overallReadiness: 'fresh' },
    );

    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBeCloseTo(1.05, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(105, 6);
  });

  it('allows fatigued readiness to drop down to 0.85', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.5 })],
      'accumulation',
      'main',
      'squat',
      { overallReadiness: 'fatigued' },
    );

    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBeCloseTo(0.85, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(85, 6);
  });

  it('still caps fatigued readiness at 1.05 upward', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 1.5 })],
      'accumulation',
      'main',
      'squat',
      { overallReadiness: 'fatigued' },
    );

    expect(results[0].loadMultiplier).toBeCloseTo(1.05, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(105, 6);
  });

  it('does not alter multipliers that already sit inside the allowed band', () => {
    const results = sanitizeAndApplyAdjustments(
      [set],
      [makePatch('s1', { loadMultiplier: 0.95 }), makePatch('s1', { loadMultiplier: 1.05 })],
      'accumulation',
      'main',
      'squat',
      { overallReadiness: 'normal' },
    );

    // Later patch wins for the same plannedSetId.
    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBeCloseTo(1.05, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(105, 6);
  });
});

describe('sanitizeAndApplyAdjustments — per-set context overrides', () => {
  it('lets a per-set weekPhase override the top-level weekPhase', () => {
    const sets = [makeSet('s1', 'ex-1', 100), makeSet('s2', 'ex-1', 100)];
    const contextBySetId = new Map([['s1', { weekPhase: 'accumulation' }]]);

    const results = sanitizeAndApplyAdjustments(
      sets,
      [makePatch('s1', { loadMultiplier: 1.05 }), makePatch('s2', { loadMultiplier: 1.05 })],
      'deload',
      'main',
      'squat',
      { contextBySetId },
    );

    expect(results).toHaveLength(1);
    expect(results[0].set.id).toBe('s1');
    expect(results[0].loadMultiplier).toBeCloseTo(1.05, 6);
    expect(results[0].newTargetLoad).toBeCloseTo(105, 6);
  });

  it('lets a per-set exerciseRole override the top-level exerciseRole', () => {
    const sets = [makeSet('s1', 'ex-1', 100), makeSet('s2', 'ex-1', 100)];
    const contextBySetId = new Map([['s1', { exerciseRole: 'accessory' }]]);

    const results = sanitizeAndApplyAdjustments(
      sets,
      [
        makePatch('s1', { loadMultiplier: 0.95, reason: 'Fatigue detected' }),
        makePatch('s2', { loadMultiplier: 0.95, reason: 'Fatigue detected' }),
      ],
      'accumulation',
      'main',
      'squat',
      { contextBySetId },
    );

    expect(results).toHaveLength(1);
    expect(results[0].set.id).toBe('s2');
  });

  it('lets a per-set liftFamily override the top-level liftFamily (bench increments)', () => {
    const sets = [makeSet('s1', 'ex-1', 101.5), makeSet('s2', 'ex-1', 101.5)];
    const contextBySetId = new Map([['s1', { liftFamily: 'bench' }]]);

    const results = sanitizeAndApplyAdjustments(
      sets,
      [makePatch('s1', { loadMultiplier: 1.0 }), makePatch('s2', { loadMultiplier: 1.0 })],
      'accumulation',
      'main',
      'squat',
      { contextBySetId, plateIncrementKg: 2.5, benchIncrementKg: 1.25 },
    );

    const benchResult = results.find((r) => r.set.id === 's1');
    const squatResult = results.find((r) => r.set.id === 's2');

    expect(benchResult).toBeDefined();
    expect(squatResult).toBeDefined();
    expect(benchResult!.newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 1.25), 6);
    expect(squatResult!.newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 2.5), 6);
  });
});

describe('sanitizeAndApplyAdjustments — configurable plate increments', () => {
  const benchSet = makeSet('b1', 'ex-bench', 101.5);
  const squatSet = makeSet('q1', 'ex-squat', 101.5);
  const neutralBenchPatch = makePatch('b1', { loadMultiplier: 1.0 });
  const neutralSquatPatch = makePatch('q1', { loadMultiplier: 1.0 });

  it('uses benchIncrementKg (1.25 kg) for bench lifts', () => {
    const results = sanitizeAndApplyAdjustments(
      [benchSet],
      [neutralBenchPatch],
      'accumulation',
      'main',
      'bench',
      { benchIncrementKg: 1.25, plateIncrementKg: 2.5 },
    );

    expect(results).toHaveLength(1);
    expect(results[0].newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 1.25), 6);
  });

  it('uses plateIncrementKg (2.5 kg) for squat lifts', () => {
    const results = sanitizeAndApplyAdjustments(
      [squatSet],
      [neutralSquatPatch],
      'accumulation',
      'main',
      'squat',
      { benchIncrementKg: 1.25, plateIncrementKg: 2.5 },
    );

    expect(results).toHaveLength(1);
    expect(results[0].newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 2.5), 6);
  });

  it('falls back to plateIncrementKg when benchIncrementKg is not provided', () => {
    const results = sanitizeAndApplyAdjustments(
      [benchSet],
      [neutralBenchPatch],
      'accumulation',
      'main',
      'bench',
      { plateIncrementKg: 5 },
    );

    expect(results).toHaveLength(1);
    expect(results[0].newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 5), 6);
  });

  it('falls back to the 2.5 kg default when no increments are provided', () => {
    const results = sanitizeAndApplyAdjustments(
      [benchSet],
      [neutralBenchPatch],
      'accumulation',
      'main',
      'bench',
    );

    expect(results).toHaveLength(1);
    expect(results[0].newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 2.5), 6);
  });

  it('ignores non-positive benchIncrementKg values', () => {
    const results = sanitizeAndApplyAdjustments(
      [benchSet],
      [neutralBenchPatch],
      'accumulation',
      'main',
      'bench',
      { benchIncrementKg: 0, plateIncrementKg: 5 },
    );

    expect(results).toHaveLength(1);
    expect(results[0].newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 5), 6);
  });

  it('treats liftFamily case-insensitively when choosing increments', () => {
    const results = sanitizeAndApplyAdjustments(
      [benchSet],
      [neutralBenchPatch],
      'accumulation',
      'main',
      'Bench',
      { benchIncrementKg: 1.25, plateIncrementKg: 2.5 },
    );

    expect(results).toHaveLength(1);
    expect(results[0].newTargetLoad).toBeCloseTo(roundToPlateIncrement(101.5, 1.25), 6);
  });
});

describe('buildAdjustmentSummary', () => {
  const makeResult = (overrides: Partial<SanitizedAdjustment> = {}): SanitizedAdjustment => ({
    set: makeSet('s1', 'ex-1', 100),
    loadMultiplier: 1.0,
    newTargetLoad: 100,
    rpeDelta: 0,
    reason: 'test',
    ...overrides,
  });

  it('returns an empty string when there are no adjustments', () => {
    expect(buildAdjustmentSummary([])).toBe('');
  });

  it('formats a volume-reduction-only summary', () => {
    const results = [
      makeResult({ removeSet: true, newTargetLoad: 100 }),
      makeResult({ removeSet: true, newTargetLoad: 100 }),
    ];

    expect(buildAdjustmentSummary(results)).toBe('AI反应式削减了 2 组容量以控制疲劳');
  });

  it('formats a load-only summary with a negative average', () => {
    const results = [
      makeResult({ loadMultiplier: 0.95 }),
      makeResult({ loadMultiplier: 0.95 }),
    ];

    expect(buildAdjustmentSummary(results)).toBe('AI微调了 2 组，平均 -5.0%');
  });

  it('prefixes the percentage with "+" for upward adjustments', () => {
    const results = [makeResult({ loadMultiplier: 1.05 })];

    expect(buildAdjustmentSummary(results)).toBe('AI微调了 1 组，平均 +5.0%');
  });

  it('formats a neutral (0.0%) load adjustment', () => {
    const results = [makeResult({ loadMultiplier: 1.0 })];

    expect(buildAdjustmentSummary(results)).toBe('AI微调了 1 组，平均 0.0%');
  });

  it('averages only load adjustments and ignores removed sets in the average', () => {
    const results = [
      makeResult({ loadMultiplier: 0.9 }),
      makeResult({ loadMultiplier: 1.0 }),
      makeResult({ removeSet: true, loadMultiplier: 1.0 }),
    ];

    expect(buildAdjustmentSummary(results)).toBe(
      'AI微调了 2 组（平均 -5.0%），并反应式削减了 1 组容量',
    );
  });

  it('formats a combined load + volume summary', () => {
    const results = [
      makeResult({ loadMultiplier: 0.95 }),
      makeResult({ loadMultiplier: 0.95 }),
      makeResult({ removeSet: true }),
    ];

    expect(buildAdjustmentSummary(results)).toBe(
      'AI微调了 2 组（平均 -5.0%），并反应式削减了 1 组容量',
    );
  });

  it('summarises the output of sanitizeAndApplyAdjustments end-to-end', () => {
    const sets = [makeSet('s1', 'ex-1', 100), makeSet('s2', 'ex-1', 100)];

    const results = sanitizeAndApplyAdjustments(
      sets,
      [
        makePatch('s1', { action: 'adjust_load', loadMultiplier: 0.95, reason: 'Fatigue' }),
        makePatch('s2', { action: 'reduce_sets', reason: 'Fatigue' }),
      ],
      'accumulation',
      'main',
      'squat',
    );

    expect(results).toHaveLength(2);
    expect(buildAdjustmentSummary(results)).toBe(
      'AI微调了 1 组（平均 -5.0%），并反应式削减了 1 组容量',
    );
  });

  // --- P0-2 regression: pure RPE adjustments must not collapse into a 0.0% load summary ---
  it('reports target RPE for pure RPE-only adjustments instead of an average of 0.0%', () => {
    const results = [
      makeResult({ newTargetLoad: undefined, rpeDelta: -0.5, loadMultiplier: 1.0 }),
      makeResult({ newTargetLoad: undefined, rpeDelta: -0.5, loadMultiplier: 1.0 }),
    ];

    const summary = buildAdjustmentSummary(results);

    expect(summary).toContain('目标 RPE');
    expect(summary).not.toContain('平均 0.0%');
    expect(summary).toBe('AI微调了 2 组目标 RPE');
  });

  it('mentions both target RPE and volume reduction when sets are removed alongside pure RPE adjustments', () => {
    const results = [
      makeResult({ newTargetLoad: undefined, rpeDelta: -0.5, loadMultiplier: 1.0 }),
      makeResult({ removeSet: true, newTargetLoad: 100, rpeDelta: 0, loadMultiplier: 1.0 }),
    ];

    const summary = buildAdjustmentSummary(results);

    expect(summary).toContain('目标 RPE');
    expect(summary).toContain('削减了 1 组容量');
    expect(summary).toBe('AI微调了 1 组目标 RPE，并反应式削减了 1 组容量');
  });
});

describe('sanitizeAndApplyAdjustments — multilingual role guard & structural sanity (Phase 0C)', () => {
  it('accepts explicit Chinese accessory/pain/reduction rationales or accessoryOverride while rejecting generic Chinese fatigue boilerplate', () => {
    const sets = [
      makeSet('s1', 'ex-acc', 40),
      makeSet('s2', 'ex-acc', 40),
      makeSet('s3', 'ex-acc', 40),
      makeSet('s4', 'ex-acc', 40),
    ];

    const results = sanitizeAndApplyAdjustments(
      sets,
      [
        makePatch('s1', {
          action: 'adjust_load',
          loadMultiplier: 0.9,
          reason: '辅助动作上背疲劳降重',
        }),
        makePatch('s2', {
          action: 'reduce_sets',
          removeSet: true,
          reason: '肘部不适削减容量',
        }),
        makePatch('s3', {
          action: 'adjust_load',
          loadMultiplier: 0.9,
          reason: '运动员整体神经疲劳偏高',
        }),
        makePatch('s4', {
          action: 'adjust_load',
          loadMultiplier: 0.9,
          accessoryOverride: true,
          reason: '整体疲劳偏高需同步调整',
        }),
      ],
      'accumulation',
      'accessory',
      'accessory',
    );

    // s3 (generic Chinese fatigue boilerplate without accessory/pain/reduction keyword or override) is rejected
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.set.id)).toEqual(['s1', 's2', 's4']);
    expect(results[0].newTargetLoad).toBe(35);
    expect(results[1].removeSet).toBe(true);
    expect(results[2].newTargetLoad).toBe(35);
  });

  it('uses real exerciseRole metadata so competition/variation lifts are never blocked as accessories', () => {
    const sets = [makeSet('s1', 'ex-var', 120)];

    const results = sanitizeAndApplyAdjustments(
      sets,
      [
        makePatch('s1', {
          action: 'adjust_load',
          loadMultiplier: 1.05,
          reason: 'Strong bar speed',
        }),
      ],
      'accumulation',
      'variation',
      'accessory',
    );

    // Decision #6: AI is allowed to override deterministic +2.5% up to +5% (120 * 1.05 = 126 -> 125kg)
    expect(results).toHaveLength(1);
    expect(results[0].loadMultiplier).toBe(1.05);
    expect(results[0].newTargetLoad).toBe(125);
  });

  it('falls back cleanly to liftFamily when exerciseRole is unavailable', () => {
    const sets = [makeSet('s1', 'ex-fallback', 50)];

    const blockedGeneric = sanitizeAndApplyAdjustments(
      sets,
      [makePatch('s1', { action: 'adjust_load', loadMultiplier: 0.9, reason: 'Fatigue detected' })],
      'accumulation',
      undefined,
      'accessory',
    );
    expect(blockedGeneric).toHaveLength(0);

    const allowedPain = sanitizeAndApplyAdjustments(
      sets,
      [makePatch('s1', { action: 'adjust_load', loadMultiplier: 0.9, reason: 'Shoulder pain protection' })],
      'accumulation',
      undefined,
      'accessory',
    );
    expect(allowedPain).toHaveLength(1);
    expect(allowedPain[0].newTargetLoad).toBe(45);
  });

  it('rejects non-finite loadMultiplier and sanitizes non-finite rpeDelta safely', () => {
    const sets = [makeSet('s1', 'ex-main', 100), makeSet('s2', 'ex-main', 100)];

    const results = sanitizeAndApplyAdjustments(
      sets,
      [
        makePatch('s1', {
          action: 'adjust_load',
          loadMultiplier: Number.NaN,
          reason: 'Corrupt multiplier',
        }),
        makePatch('s2', {
          action: 'adjust_load',
          loadMultiplier: 0.95,
          rpeDelta: Number.POSITIVE_INFINITY,
          reason: 'Valid load with corrupt RPE delta',
        }),
      ],
      'accumulation',
      'competition',
      'squat',
    );

    expect(results).toHaveLength(1);
    expect(results[0].set.id).toBe('s2');
    expect(results[0].newTargetLoad).toBe(95);
    expect(results[0].rpeDelta).toBe(0);
  });
});
