import type { NutritionEntry, Profile } from '@/src/domain/types';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import {
  ADAPTIVE_TDEE_MAX_WEEKLY_STEP_KCAL,
  ADAPTIVE_TDEE_MAX_WEEKLY_STEP_PCT,
  KCAL_PER_KG_BODYWEIGHT,
  computeAdaptiveTdee,
  computeEwmaWeightSeries,
} from '@/src/lib/adaptiveTdee';

const shiftDate = (baseDate: string, days: number): string => {
  const d = parseLocalDate(baseDate);
  d.setDate(d.getDate() + days);
  return formatLocalDate(d);
};

const makeProfile = (overrides: Partial<Profile> = {}): Profile => ({
  id: 'profile-1',
  name: 'Athlete',
  preferredUnit: 'kg',
  defaultSessionDuration: 75,
  preferredTrainingDaysPerWeek: 4,
  nutritionGoal: 'cut',
  calorieTarget: 2250,
  proteinTargetGrams: 180,
  ...overrides,
});

const makeNutrition = (
  date: string,
  calories: number,
  overrides: Partial<NutritionEntry> = {},
): NutritionEntry => ({
  id: `n-${date}`,
  date,
  statusTags: [],
  totalCalories: calories,
  totalProtein: 180,
  totalCarbs: 220,
  totalFat: 70,
  ...overrides,
});

describe('computeEwmaWeightSeries', () => {
  it('filters invalid entries, averages duplicate dates, and smooths single-day water spikes', () => {
    const series = computeEwmaWeightSeries([
      { date: 'invalid-date', bodyweight: 90 },
      { date: '2026-05-01', bodyweight: 0 },
      { date: '2026-05-01', bodyweight: 90.0 },
      { date: '2026-05-01', bodyweight: 90.4 }, // avg 90.2
      { date: '2026-05-02', bodyweight: 91.7 }, // +1.5 kg sodium/water spike
      { date: '2026-05-03', bodyweight: 90.1 },
    ]);

    expect(series).toHaveLength(3);
    expect(series[0]).toEqual({ date: '2026-05-01', rawKg: 90.2, trendKg: 90.2 });
    // Water spike smoothed significantly (only +0.225 kg instead of +1.5 kg)
    expect(series[1].rawKg).toBe(91.7);
    expect(series[1].trendKg).toBeCloseTo(90.43, 2);
    expect(series[2].trendKg).toBeLessThan(90.43);
  });

  it('uses gap-aware alpha when days are skipped between weigh-ins', () => {
    const consecutive = computeEwmaWeightSeries([
      { date: '2026-05-01', bodyweight: 90 },
      { date: '2026-05-02', bodyweight: 88 },
    ]);
    const gapped = computeEwmaWeightSeries([
      { date: '2026-05-01', bodyweight: 90 },
      { date: '2026-05-04', bodyweight: 88 }, // 3-day gap
    ]);

    // Larger gap reacts faster toward the new observation than a 1-day step
    expect(gapped[1].trendKg).toBeLessThan(consecutive[1].trendKg);
  });
});

describe('computeAdaptiveTdee', () => {
  it('converges accurately on true TDEE across a 28-day thermodynamic dataset with water noise', () => {
    const anchorDate = '2026-05-28';
    const startDate = shiftDate(anchorDate, -27);
    const trueTdee = 2700;
    const dailyIntake = 2200;
    const dailyLossKg = (trueTdee - dailyIntake) / KCAL_PER_KG_BODYWEIGHT;

    const bodyweightEntries = Array.from({ length: 28 }, (_, i) => {
      const date = shiftDate(startDate, i);
      const noise = i % 3 === 0 ? 0.25 : i % 3 === 1 ? -0.25 : 0;
      return {
        date,
        bodyweight: Number((90 - dailyLossKg * i + noise).toFixed(2)),
      };
    });

    const nutritionEntries = Array.from({ length: 28 }, (_, i) =>
      makeNutrition(shiftDate(startDate, i), dailyIntake),
    );

    const result = computeAdaptiveTdee({
      bodyweightEntries,
      nutritionEntries,
      profile: makeProfile({ calorieTarget: 2250, nutritionGoal: 'cut' }),
      referenceDateStr: anchorDate,
      windowDays: 14,
    });

    expect(result.confidence).toBe('high');
    expect(result.estimatedTdee).not.toBeNull();
    expect(Math.abs((result.estimatedTdee ?? 0) - trueTdee)).toBeLessThanOrEqual(60);
    expect(result.completeNutritionDays).toBe(14);
    expect(result.ignoredPartialNutritionDays).toBe(0);
  });

  it('gates on insufficient coverage and excludes partial/suspected-incomplete logs', () => {
    const anchorDate = '2026-05-14';
    const startDate = shiftDate(anchorDate, -13);

    const bodyweightEntries = [
      { date: shiftDate(startDate, 0), bodyweight: 90 },
      { date: shiftDate(startDate, 5), bodyweight: 89.8 },
      { date: shiftDate(startDate, 12), bodyweight: 89.5 },
    ];

    const nutritionEntries = [
      makeNutrition(shiftDate(startDate, 0), 2200),
      makeNutrition(shiftDate(startDate, 1), 2200, { isPartialLog: true }), // explicitly partial
      makeNutrition(shiftDate(startDate, 2), 600), // < 45% without 'low' tag -> suspected partial
      makeNutrition(shiftDate(startDate, 3), 2200),
    ];

    const result = computeAdaptiveTdee({
      bodyweightEntries,
      nutritionEntries,
      profile: makeProfile({ calorieTarget: 2250 }),
      referenceDateStr: anchorDate,
      windowDays: 14,
    });

    expect(result.confidence).toBe('insufficient');
    expect(result.shouldAdjust).toBe(false);
    expect(result.reasonCode).toBe('insufficient_data');
    expect(result.completeNutritionDays).toBe(2);
    expect(result.ignoredPartialNutritionDays).toBe(2);
    expect(result.missingWeightDaysForHigh).toBe(3);
    expect(result.missingNutritionDaysForHigh).toBe(8);
  });

  it('provides a low-confidence preview without recommending automatic adjustment', () => {
    const anchorDate = '2026-05-14';
    const startDate = shiftDate(anchorDate, -13);

    const bodyweightEntries = [0, 3, 7, 10, 13].map((offset) => ({
      date: shiftDate(startDate, offset),
      bodyweight: 90 - offset * 0.05,
    }));
    const nutritionEntries = [0, 1, 2, 3, 4, 5, 6, 7].map((offset) =>
      makeNutrition(shiftDate(startDate, offset), 2250),
    );

    const result = computeAdaptiveTdee({
      bodyweightEntries,
      nutritionEntries,
      profile: makeProfile({ calorieTarget: 2250 }),
      referenceDateStr: anchorDate,
      windowDays: 14,
    });

    expect(result.confidence).toBe('low');
    expect(result.estimatedTdee).not.toBeNull();
    expect(result.shouldAdjust).toBe(false);
    expect(result.reasonCode).toBe('low_confidence_preview');
  });

  it('caps weekly calorie cuts and respects safety calorie floors when fat loss stalls', () => {
    const anchorDate = '2026-05-28';
    const startDate = shiftDate(anchorDate, -27);

    // Weight flat at 90 kg while eating 2300 kcal -> TDEE ≈ 2300, target -0.5%/wk (~-495 kcal/d)
    const bodyweightEntries = Array.from({ length: 28 }, (_, i) => ({
      date: shiftDate(startDate, i),
      bodyweight: 90,
    }));
    const nutritionEntries = Array.from({ length: 28 }, (_, i) =>
      makeNutrition(shiftDate(startDate, i), 2300),
    );

    const result = computeAdaptiveTdee({
      bodyweightEntries,
      nutritionEntries,
      profile: makeProfile({ calorieTarget: 2300, nutritionGoal: 'cut' }),
      referenceDateStr: anchorDate,
      windowDays: 14,
    });

    expect(result.confidence).toBe('high');
    expect(result.shouldAdjust).toBe(true);
    expect(result.reasonCode).toBe('decrease_calories');
    expect(Math.abs(result.recommendedDeltaKcal)).toBeLessThanOrEqual(
      ADAPTIVE_TDEE_MAX_WEEKLY_STEP_KCAL,
    );
    expect(Math.abs(result.recommendedDeltaKcal)).toBeLessThanOrEqual(
      Math.round(2300 * ADAPTIVE_TDEE_MAX_WEEKLY_STEP_PCT),
    );
    expect(result.recommendedCalorieTarget).toBeGreaterThanOrEqual(90 * 20);
  });

  it('reports on_track when actual weekly rate is already aligned with target', () => {
    const anchorDate = '2026-05-28';
    const startDate = shiftDate(anchorDate, -27);
    const targetDailyLossKg = (0.005 * 90) / 7; // -0.5% BW/week

    const bodyweightEntries = Array.from({ length: 28 }, (_, i) => ({
      date: shiftDate(startDate, i),
      bodyweight: Number((90 - targetDailyLossKg * i).toFixed(2)),
    }));
    const nutritionEntries = Array.from({ length: 28 }, (_, i) =>
      makeNutrition(shiftDate(startDate, i), 2250),
    );

    const result = computeAdaptiveTdee({
      bodyweightEntries,
      nutritionEntries,
      profile: makeProfile({ calorieTarget: 2250, nutritionGoal: 'cut' }),
      referenceDateStr: anchorDate,
      windowDays: 14,
    });

    expect(result.confidence).toBe('high');
    expect(result.shouldAdjust).toBe(false);
    expect(result.reasonCode).toBe('on_track');
  });
});
