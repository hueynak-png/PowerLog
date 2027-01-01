import { describe, expect, it } from '@jest/globals';

import type { AdaptiveTdeeResult } from '@/src/lib/adaptiveTdee';
import type { MuscleRecoveryEntry } from '@/src/lib/muscleRecovery';
import { evaluateWeeklyDecision } from '@/src/lib/weeklyDecisionEngine';

const recoveredMuscles: MuscleRecoveryEntry[] = [
  { muscleGroup: 'Quads', recoveryPct: 86, status: 'recovered', hoursSinceTrained: 72, effectiveSets7d: 8, contributions: [] },
  { muscleGroup: 'Chest', recoveryPct: 82, status: 'recovered', hoursSinceTrained: 60, effectiveSets7d: 6, contributions: [] },
];

const fatiguedMuscles: MuscleRecoveryEntry[] = [
  { muscleGroup: 'Quads', recoveryPct: 44, status: 'fatigued', hoursSinceTrained: 20, effectiveSets7d: 12, contributions: [] },
  { muscleGroup: 'Hamstrings', recoveryPct: 48, status: 'fatigued', hoursSinceTrained: 20, effectiveSets7d: 10, contributions: [] },
];

const buildTdee = (overrides: Partial<AdaptiveTdeeResult> = {}): AdaptiveTdeeResult => ({
  windowDays: 28,
  anchorDate: '2026-05-10',
  confidence: 'high',
  estimatedTdee: 2600,
  currentBaseCalorieTarget: 2400,
  recommendedCalorieTarget: 2300,
  recommendedDeltaKcal: -100,
  shouldAdjust: true,
  avgValidDailyCalories: 2380,
  completeNutritionDays: 22,
  ignoredPartialNutritionDays: 1,
  nutritionCoverageRate: 79,
  weightDaysCount: 20,
  trendSpanDays: 25,
  startTrendWeightKg: 85,
  endTrendWeightKg: 84.7,
  weeklyWeightChangeKg: -0.1,
  weeklyWeightChangePct: -0.12,
  targetWeeklyWeightRatePct: -0.5,
  rateGapPct: 0.38,
  ewmaSeries: [],
  missingWeightDaysForHigh: 0,
  missingNutritionDaysForHigh: 0,
  reasonCode: 'decrease_calories',
  ...overrides,
});

describe('weeklyDecisionEngine', () => {
  it('returns insufficient_data when both sessions and nutrition logs are sparse', () => {
    const verdict = evaluateWeeklyDecision({
      locale: 'en',
      completedSessionsCount: 0,
      dailyNutritionLogs: [
        { date: '2026-05-04', dayType: 'rest', totalCalories: 1200, isPartialLog: true },
      ],
      adaptiveTdee: buildTdee({ confidence: 'insufficient', recommendedDeltaKcal: 0, shouldAdjust: false }),
    });

    expect(verdict.primaryCause).toBe('insufficient_data');
    expect(verdict.hasMeaningfulNutritionChange).toBe(false);
    expect(verdict.signalsSummary.ignoredPartialDays).toBe(1);
    expect(verdict.signalsSummary.validNutritionDays).toBe(0);
  });

  it('attributes strain to fueling_deficit when training-day resolved calories and protein fall short', () => {
    const verdict = evaluateWeeklyDecision({
      locale: 'zh',
      completedSessionsCount: 3,
      avgRpeDeviation: 0.9,
      missedRepsCount: 1,
      muscleRecovery: [
        { muscleGroup: 'Quads', recoveryPct: 60, status: 'recovering', hoursSinceTrained: 48, effectiveSets7d: 10, contributions: [] },
      ],
      dailyNutritionLogs: [
        {
          date: '2026-05-04',
          dayType: 'heavy',
          totalCalories: 2050,
          proteinGrams: 120,
          resolvedCalorieTarget: 2800,
          resolvedProteinTarget: 180,
        },
        {
          date: '2026-05-06',
          dayType: 'training',
          totalCalories: 1900,
          proteinGrams: 115,
          resolvedCalorieTarget: 2650,
          resolvedProteinTarget: 180,
        },
        {
          date: '2026-05-07',
          dayType: 'rest',
          totalCalories: 2150,
          proteinGrams: 160,
          resolvedCalorieTarget: 2200,
          resolvedProteinTarget: 180,
        },
      ],
      adaptiveTdee: buildTdee({ recommendedDeltaKcal: -100, shouldAdjust: true }),
    });

    expect(verdict.primaryCause).toBe('fueling_deficit');
    expect(verdict.trainingDayCalorieBiasPct).toBeLessThan(-15);
    expect(verdict.restDayAdherencePct).toBeGreaterThan(95);
    expect(verdict.headlineZh).toContain('供能不足');
  });

  it('diagnoses fatigue when pain/missed reps/RPE overshoot occur despite good fueling', () => {
    const verdict = evaluateWeeklyDecision({
      locale: 'en',
      completedSessionsCount: 3,
      avgRpeDeviation: 1.4,
      missedRepsCount: 2,
      hasPain: true,
      muscleRecovery: fatiguedMuscles,
      dailyNutritionLogs: [
        {
          date: '2026-05-04',
          dayType: 'heavy',
          totalCalories: 2780,
          proteinGrams: 182,
          resolvedCalorieTarget: 2800,
          resolvedProteinTarget: 180,
        },
        {
          date: '2026-05-05',
          dayType: 'rest',
          totalCalories: 2180,
          proteinGrams: 175,
          resolvedCalorieTarget: 2200,
          resolvedProteinTarget: 180,
        },
      ],
      adaptiveTdee: buildTdee({ recommendedDeltaKcal: 0, shouldAdjust: false }),
    });

    expect(verdict.primaryCause).toBe('fatigue');
    expect(verdict.hasMeaningfulNutritionChange).toBe(false);
    expect(verdict.nutritionAdherencePct).toBeGreaterThan(95);
  });

  it('diagnoses recovery_mismatch when muscle readiness lags despite high fueling adherence', () => {
    const verdict = evaluateWeeklyDecision({
      locale: 'zh',
      completedSessionsCount: 3,
      avgRpeDeviation: 0.4,
      missedRepsCount: 0,
      muscleRecovery: fatiguedMuscles,
      dailyNutritionLogs: [
        {
          date: '2026-05-04',
          dayType: 'heavy',
          totalCalories: 2750,
          proteinGrams: 180,
          resolvedCalorieTarget: 2800,
          resolvedProteinTarget: 180,
        },
        {
          date: '2026-05-05',
          dayType: 'rest',
          totalCalories: 2200,
          proteinGrams: 180,
          resolvedCalorieTarget: 2200,
          resolvedProteinTarget: 180,
        },
      ],
    });

    expect(verdict.primaryCause).toBe('recovery_mismatch');
    expect(verdict.avgMuscleReadinessPct).toBe(46);
  });

  it('signals ready_to_progress and gates no-op vs meaningful nutrition changes', () => {
    const noopVerdict = evaluateWeeklyDecision({
      locale: 'en',
      completedSessionsCount: 3,
      avgRpeDeviation: -0.2,
      missedRepsCount: 0,
      muscleRecovery: recoveredMuscles,
      dailyNutritionLogs: [
        { date: '2026-05-04', dayType: 'training', totalCalories: 2600, proteinGrams: 180, resolvedCalorieTarget: 2600, resolvedProteinTarget: 180 },
        { date: '2026-05-05', dayType: 'rest', totalCalories: 2200, proteinGrams: 180, resolvedCalorieTarget: 2200, resolvedProteinTarget: 180 },
      ],
      adaptiveTdee: buildTdee({ recommendedDeltaKcal: -25, shouldAdjust: false }),
      proposedCalorieDeltaKcal: -25,
    });

    expect(noopVerdict.primaryCause).toBe('ready_to_progress');
    expect(noopVerdict.hasMeaningfulNutritionChange).toBe(false);

    const actionableVerdict = evaluateWeeklyDecision({
      locale: 'en',
      completedSessionsCount: 3,
      avgRpeDeviation: 0,
      missedRepsCount: 0,
      muscleRecovery: recoveredMuscles,
      dailyNutritionLogs: [
        { date: '2026-05-04', dayType: 'training', totalCalories: 2600, proteinGrams: 180, resolvedCalorieTarget: 2600, resolvedProteinTarget: 180 },
        { date: '2026-05-05', dayType: 'rest', totalCalories: 2200, proteinGrams: 180, resolvedCalorieTarget: 2200, resolvedProteinTarget: 180 },
      ],
      adaptiveTdee: buildTdee({ confidence: 'high', recommendedDeltaKcal: -100, shouldAdjust: true }),
    });

    expect(actionableVerdict.hasMeaningfulNutritionChange).toBe(true);
  });
});
