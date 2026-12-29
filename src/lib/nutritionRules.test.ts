import {
  MIN_FAT_CALORIE_RATIO,
  MIN_FAT_GRAMS_PER_KG,
  NUTRITION_GOAL_COEFFICIENTS,
  computeBodyweightTrend,
  computeNutritionAdherenceDetails,
  resolveFullMacroTargets,
  resolveNutritionTargets,
  type NutritionDailyPoint,
  type NutritionPeriodSummary,
} from '@/src/lib/nutrition';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const makeDailyPoint = (
  overrides: Partial<NutritionDailyPoint> & { date: string },
): NutritionDailyPoint => {
  const { date, ...rest } = overrides;
  return {
    date,
    label: date.slice(5),
    calories: 2000,
    protein: 180,
    carbs: 200,
    fat: 60,
    hitProteinGoal: true,
    ...rest,
  };
};

const makeSummary = (
  overrides: Partial<NutritionPeriodSummary> = {},
): NutritionPeriodSummary => ({
  totalDays: 7,
  loggedDays: 0,
  macroLoggedDays: 0,
  proteinGoalDays: 0,
  proteinAdherenceRate: null,
  avgProtein: null,
  avgCalories: null,
  avgCarbs: null,
  avgFat: null,
  topStatusTags: [],
  dailySeries: [],
  ...overrides,
});

const WEIGHT_90 = 90;

/* -------------------------------------------------------------------------- */
/* 1. resolveNutritionTargets                                                 */
/* -------------------------------------------------------------------------- */

describe('resolveNutritionTargets', () => {
  const emptyProfile = { proteinTargetGrams: 0, calorieTarget: 0 };

  it('applies the cut goal coefficients for a 90 kg bodyweight', () => {
    const result = resolveNutritionTargets(emptyProfile, WEIGHT_90, 'cut');

    expect(result.calorieTarget).toBe(2250);
    expect(result.proteinTarget).toBe(189);
    expect(result.isAutoCalories).toBe(true);
    expect(result.isAutoProtein).toBe(true);
  });

  it('applies the maintain goal coefficients for a 90 kg bodyweight', () => {
    const result = resolveNutritionTargets(emptyProfile, WEIGHT_90, 'maintain');

    expect(result.calorieTarget).toBe(2700);
    expect(result.proteinTarget).toBe(180);
    expect(result.isAutoCalories).toBe(true);
    expect(result.isAutoProtein).toBe(true);
  });

  it('applies the bulk goal coefficients for a 90 kg bodyweight', () => {
    const result = resolveNutritionTargets(emptyProfile, WEIGHT_90, 'bulk');

    expect(result.calorieTarget).toBe(3150);
    expect(result.proteinTarget).toBe(162);
    expect(result.isAutoCalories).toBe(true);
    expect(result.isAutoProtein).toBe(true);
  });

  it('applies the recomp goal coefficients for a 90 kg bodyweight', () => {
    const result = resolveNutritionTargets(emptyProfile, WEIGHT_90, 'recomp');

    // 29 kcal/kg * 90 = 2610 -> rounded to the nearest 50
    expect(result.calorieTarget).toBe(2600);
    // 2.0 g/kg * 90 = 180
    expect(result.proteinTarget).toBe(180);
    expect(result.isAutoCalories).toBe(true);
    expect(result.isAutoProtein).toBe(true);
  });

  it('matches the published goal coefficient table', () => {
    expect(NUTRITION_GOAL_COEFFICIENTS.cut).toEqual({ kcalPerKg: 25, proteinPerKg: 2.1 });
    expect(NUTRITION_GOAL_COEFFICIENTS.recomp).toEqual({ kcalPerKg: 29, proteinPerKg: 2.0 });
    expect(NUTRITION_GOAL_COEFFICIENTS.maintain).toEqual({ kcalPerKg: 30, proteinPerKg: 2.0 });
    expect(NUTRITION_GOAL_COEFFICIENTS.bulk).toEqual({ kcalPerKg: 35, proteinPerKg: 1.8 });
  });

  it('defaults to the maintain goal when no goal is provided', () => {
    const withGoal = resolveNutritionTargets(emptyProfile, WEIGHT_90, 'maintain');
    const withoutGoal = resolveNutritionTargets(emptyProfile, WEIGHT_90);

    expect(withoutGoal).toEqual(withGoal);
    expect(withoutGoal.calorieTarget).toBe(2700);
    expect(withoutGoal.proteinTarget).toBe(180);
  });

  it('falls back to the default targets when no bodyweight is available', () => {
    const result = resolveNutritionTargets(null, null, 'bulk');

    expect(result.calorieTarget).toBe(2400);
    expect(result.proteinTarget).toBe(150);
    expect(result.isAutoCalories).toBe(true);
    expect(result.isAutoProtein).toBe(true);
  });

  it('respects custom profile overrides regardless of goal and bodyweight', () => {
    const profile = { proteinTargetGrams: 220, calorieTarget: 3100 };
    const result = resolveNutritionTargets(profile, WEIGHT_90, 'cut');

    expect(result.proteinTarget).toBe(220);
    expect(result.calorieTarget).toBe(3100);
    expect(result.isAutoProtein).toBe(false);
    expect(result.isAutoCalories).toBe(false);
  });

  it('only auto-resolves the dimension that is not customised', () => {
    const result = resolveNutritionTargets(
      { proteinTargetGrams: 200, calorieTarget: 0 },
      WEIGHT_90,
      'bulk',
    );

    expect(result.proteinTarget).toBe(200);
    expect(result.isAutoProtein).toBe(false);
    expect(result.calorieTarget).toBe(3150);
    expect(result.isAutoCalories).toBe(true);
  });

  it('treats non-positive custom targets as "auto"', () => {
    const result = resolveNutritionTargets(
      { proteinTargetGrams: -10, calorieTarget: Number.NaN },
      WEIGHT_90,
      'maintain',
    );

    expect(result.proteinTarget).toBe(180);
    expect(result.calorieTarget).toBe(2700);
    expect(result.isAutoProtein).toBe(true);
    expect(result.isAutoCalories).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. resolveFullMacroTargets                                                 */
/* -------------------------------------------------------------------------- */

describe('resolveFullMacroTargets', () => {
  it('uses the bodyweight fat floor when it dominates (90 kg maintain)', () => {
    const result = resolveFullMacroTargets(
      { proteinTargetGrams: 0, calorieTarget: 0 },
      WEIGHT_90,
      'maintain',
    );

    // 90 * 0.7 = 63 g vs (2700 * 0.20) / 9 = 60 g
    expect(result.fatFloorGrams).toBe(63);
    expect(result.fatFloorGrams).toBe(
      Math.max(
        Math.round(WEIGHT_90 * MIN_FAT_GRAMS_PER_KG),
        Math.round((2700 * MIN_FAT_CALORIE_RATIO) / 9),
      ),
    );

    // 2700 - 180*4 - 63*9 = 1413 kcal -> /4 = 353.25 g carbs
    expect(result.carbTargetGrams).toBe(353);
    expect(result.goal).toBe('maintain');
  });

  it('computes the full plan for a 90 kg cut', () => {
    const result = resolveFullMacroTargets(
      { proteinTargetGrams: 0, calorieTarget: 0 },
      WEIGHT_90,
      'cut',
    );

    expect(result.calorieTarget).toBe(2250);
    expect(result.proteinTarget).toBe(189);
    expect(result.fatFloorGrams).toBe(63);
    // 2250 - 189*4 - 63*9 = 927 kcal -> /4 = 231.75 g
    expect(result.carbTargetGrams).toBe(232);
    expect(result.goal).toBe('cut');
  });

  it('computes the full plan for a 90 kg bulk', () => {
    const result = resolveFullMacroTargets(
      { proteinTargetGrams: 0, calorieTarget: 0 },
      WEIGHT_90,
      'bulk',
    );

    expect(result.calorieTarget).toBe(3150);
    expect(result.proteinTarget).toBe(162);
    // (3150 * 0.20) / 9 = 70 g > 90 * 0.7 = 63 g
    expect(result.fatFloorGrams).toBe(70);
    // 3150 - 162*4 - 70*9 = 1872 kcal -> /4 = 468 g
    expect(result.carbTargetGrams).toBe(468);
  });

  it('uses the calorie-ratio fat floor when it dominates', () => {
    const result = resolveFullMacroTargets(
      { proteinTargetGrams: 150, calorieTarget: 4000 },
      50,
      'maintain',
    );

    // (4000 * 0.20) / 9 = 88.89 -> 89 g vs 50 * 0.7 = 35 g
    expect(result.fatFloorGrams).toBe(89);
    expect(result.fatFloorGrams).toBeGreaterThan(Math.round(50 * MIN_FAT_GRAMS_PER_KG));

    // 4000 - 150*4 - 89*9 = 2599 kcal -> /4 = 649.75 g
    expect(result.carbTargetGrams).toBe(650);
  });

  it('drops the bodyweight floor when no bodyweight is available', () => {
    const result = resolveFullMacroTargets(null, null, 'maintain');

    expect(result.proteinTarget).toBe(150);
    expect(result.calorieTarget).toBe(2400);
    // (2400 * 0.20) / 9 = 53.33 -> 53 g
    expect(result.fatFloorGrams).toBe(53);
    // 2400 - 150*4 - 53*9 = 1323 kcal -> /4 = 330.75 g
    expect(result.carbTargetGrams).toBe(331);
  });

  it('never lets the carb target go negative when protein + fat exceed the budget', () => {
    const withoutWeight = resolveFullMacroTargets(
      { proteinTargetGrams: 300, calorieTarget: 1000 },
      null,
      'maintain',
    );

    expect(withoutWeight.fatFloorGrams).toBe(22); // (1000 * 0.20) / 9 = 22.22
    expect(withoutWeight.carbTargetGrams).toBe(0);

    const withWeight = resolveFullMacroTargets(
      { proteinTargetGrams: 400, calorieTarget: 2000 },
      WEIGHT_90,
      'cut',
    );

    expect(withWeight.fatFloorGrams).toBe(63);
    expect(withWeight.carbTargetGrams).toBe(0);
  });

  it('carries through the resolved base targets and defaults the goal', () => {
    const base = resolveNutritionTargets(
      { proteinTargetGrams: 0, calorieTarget: 0 },
      WEIGHT_90,
      'maintain',
    );
    const full = resolveFullMacroTargets(
      { proteinTargetGrams: 0, calorieTarget: 0 },
      WEIGHT_90,
    );

    expect(full.goal).toBe('maintain');
    expect(full.proteinTarget).toBe(base.proteinTarget);
    expect(full.calorieTarget).toBe(base.calorieTarget);
    expect(full.isAutoProtein).toBe(base.isAutoProtein);
    expect(full.isAutoCalories).toBe(base.isAutoCalories);
  });

  it('honours custom targets while still enforcing the fat floor', () => {
    const result = resolveFullMacroTargets(
      { proteinTargetGrams: 200, calorieTarget: 2600 },
      WEIGHT_90,
      'cut',
    );

    expect(result.proteinTarget).toBe(200);
    expect(result.calorieTarget).toBe(2600);
    expect(result.isAutoProtein).toBe(false);
    expect(result.isAutoCalories).toBe(false);
    // (2600 * 0.20) / 9 = 57.78 -> 58 vs 90 * 0.7 = 63
    expect(result.fatFloorGrams).toBe(63);
    // 2600 - 800 - 567 = 1233 -> /4 = 308.25
    expect(result.carbTargetGrams).toBe(308);
  });
});

/* -------------------------------------------------------------------------- */
/* 3. computeNutritionAdherenceDetails                                        */
/* -------------------------------------------------------------------------- */

describe('computeNutritionAdherenceDetails', () => {
  it('computes coverage and protein adherence rates for a full period', () => {
    const summary = makeSummary({
      totalDays: 7,
      macroLoggedDays: 5,
      proteinGoalDays: 3,
      proteinAdherenceRate: 60,
    });

    const details = computeNutritionAdherenceDetails(summary);

    // 5 / 7 = 71.43% -> 71
    expect(details.loggingCoverageRate).toBe(71);
    // 3 / 7 = 42.86% -> 43
    expect(details.overallProteinAdherenceRate).toBe(43);
    expect(details.isLowCoverageWarning).toBe(false);
    expect(details.fatFloorViolationDays).toBe(0);
  });

  it('rounds to whole percentages', () => {
    const details = computeNutritionAdherenceDetails(
      makeSummary({ totalDays: 10, macroLoggedDays: 7, proteinGoalDays: 5 }),
    );

    expect(details.loggingCoverageRate).toBe(70);
    expect(details.overallProteinAdherenceRate).toBe(50);
  });

  it('flags low coverage when only 2 of 7 days are logged', () => {
    const details = computeNutritionAdherenceDetails(
      makeSummary({ totalDays: 7, macroLoggedDays: 2, proteinGoalDays: 1 }),
    );

    expect(details.loggingCoverageRate).toBe(29); // 2 / 7
    expect(details.overallProteinAdherenceRate).toBe(14); // 1 / 7
    expect(details.isLowCoverageWarning).toBe(true);
  });

  it('only warns once the period is at least 4 days long', () => {
    const shortPeriod = computeNutritionAdherenceDetails(
      makeSummary({ totalDays: 3, macroLoggedDays: 1, proteinGoalDays: 0 }),
    );
    expect(shortPeriod.loggingCoverageRate).toBe(33);
    expect(shortPeriod.isLowCoverageWarning).toBe(false);

    const fourDayPeriod = computeNutritionAdherenceDetails(
      makeSummary({ totalDays: 4, macroLoggedDays: 1, proteinGoalDays: 0 }),
    );
    expect(fourDayPeriod.loggingCoverageRate).toBe(25);
    expect(fourDayPeriod.isLowCoverageWarning).toBe(true);
  });

  it('treats exactly 50% coverage as acceptable', () => {
    const details = computeNutritionAdherenceDetails(
      makeSummary({ totalDays: 4, macroLoggedDays: 2, proteinGoalDays: 2 }),
    );

    expect(details.loggingCoverageRate).toBe(50);
    expect(details.isLowCoverageWarning).toBe(false);
  });

  it('returns null rates and no warning when the period has no days', () => {
    const details = computeNutritionAdherenceDetails(
      makeSummary({ totalDays: 0, macroLoggedDays: 0, proteinGoalDays: 0 }),
      60,
    );

    expect(details.loggingCoverageRate).toBeNull();
    expect(details.overallProteinAdherenceRate).toBeNull();
    expect(details.isLowCoverageWarning).toBe(false);
    expect(details.fatFloorViolationDays).toBe(0);
  });

  it('counts days where fat falls below the fat floor', () => {
    const summary = makeSummary({
      totalDays: 5,
      macroLoggedDays: 4,
      proteinGoalDays: 2,
      dailySeries: [
        makeDailyPoint({ date: '2025-03-10', fat: 40 }),
        makeDailyPoint({ date: '2025-03-11', fat: 59 }),
        makeDailyPoint({ date: '2025-03-12', fat: 60 }),
        makeDailyPoint({ date: '2025-03-13', fat: 75 }),
      ],
    });

    const details = computeNutritionAdherenceDetails(summary, 60);

    // 40 and 59 violate; 60 is exactly on the floor and does not violate
    expect(details.fatFloorViolationDays).toBe(2);
    expect(details.loggingCoverageRate).toBe(80);
    expect(details.overallProteinAdherenceRate).toBe(40);
    expect(details.isLowCoverageWarning).toBe(false);
  });

  it('reports zero fat floor violations when no floor is supplied', () => {
    const summary = makeSummary({
      totalDays: 7,
      macroLoggedDays: 7,
      proteinGoalDays: 7,
      dailySeries: [
        makeDailyPoint({ date: '2025-03-10', fat: 5 }),
        makeDailyPoint({ date: '2025-03-11', fat: 0 }),
      ],
    });

    expect(computeNutritionAdherenceDetails(summary).fatFloorViolationDays).toBe(0);
    expect(computeNutritionAdherenceDetails(summary, 0).fatFloorViolationDays).toBe(0);
    expect(computeNutritionAdherenceDetails(summary, 60).fatFloorViolationDays).toBe(2);
  });

  it('combines the fat floor of resolveFullMacroTargets with the summary', () => {
    const targets = resolveFullMacroTargets(
      { proteinTargetGrams: 0, calorieTarget: 0 },
      WEIGHT_90,
      'maintain',
    );
    const summary = makeSummary({
      totalDays: 7,
      macroLoggedDays: 6,
      proteinGoalDays: 3,
      dailySeries: [
        makeDailyPoint({ date: '2025-03-10', fat: targets.fatFloorGrams - 1 }),
        makeDailyPoint({ date: '2025-03-11', fat: targets.fatFloorGrams }),
        makeDailyPoint({ date: '2025-03-12', fat: targets.fatFloorGrams + 20 }),
      ],
    });

    const details = computeNutritionAdherenceDetails(summary, targets.fatFloorGrams);

    expect(targets.fatFloorGrams).toBe(63);
    expect(details.fatFloorViolationDays).toBe(1);
    expect(details.loggingCoverageRate).toBe(86); // 6 / 7
    expect(details.overallProteinAdherenceRate).toBe(43); // 3 / 7
    expect(details.isLowCoverageWarning).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. computeBodyweightTrend                                                  */
/* -------------------------------------------------------------------------- */

describe('computeBodyweightTrend', () => {
  const RECENT_WINDOW_ANCHOR = '2025-03-14';

  it('detects a losing trend when the recent average drops', () => {
    const result = computeBodyweightTrend(
      [
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-03', bodyweight: 85 },
        { date: '2025-03-08', bodyweight: 83 },
        { date: '2025-03-10', bodyweight: 83 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(result.recent7dAvg).toBe(83);
    expect(result.prior7dAvg).toBe(85);
    expect(result.recentCount).toBe(2);
    expect(result.priorCount).toBe(2);
    expect(result.weeklyDeltaKg).toBe(-2);
    expect(result.weeklyDeltaPercent).toBe(-2.35);
    expect(result.trend).toBe('losing');
  });

  it('detects a gaining trend when the recent average rises', () => {
    const result = computeBodyweightTrend(
      [
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-03', bodyweight: 85 },
        { date: '2025-03-08', bodyweight: 87 },
        { date: '2025-03-10', bodyweight: 87 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(result.recent7dAvg).toBe(87);
    expect(result.prior7dAvg).toBe(85);
    expect(result.weeklyDeltaKg).toBe(2);
    expect(result.weeklyDeltaPercent).toBe(2.35);
    expect(result.trend).toBe('gaining');
  });

  it('detects a stable trend when the change stays within ±0.25%', () => {
    const result = computeBodyweightTrend(
      [
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-03', bodyweight: 85 },
        { date: '2025-03-08', bodyweight: 85.1 },
        { date: '2025-03-10', bodyweight: 85.1 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(result.recent7dAvg).toBe(85.1);
    expect(result.prior7dAvg).toBe(85);
    expect(result.weeklyDeltaKg).toBe(0.1);
    expect(result.weeklyDeltaPercent).toBe(0.12);
    expect(result.trend).toBe('stable');
  });

  it('returns insufficient when either window has fewer than 2 entries', () => {
    const oneRecent = computeBodyweightTrend(
      [
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-03', bodyweight: 85 },
        { date: '2025-03-10', bodyweight: 83 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(oneRecent.recentCount).toBe(1);
    expect(oneRecent.priorCount).toBe(2);
    expect(oneRecent.recent7dAvg).toBe(83);
    expect(oneRecent.prior7dAvg).toBe(85);
    expect(oneRecent.trend).toBe('insufficient');

    const onePrior = computeBodyweightTrend(
      [
        { date: '2025-03-03', bodyweight: 85 },
        { date: '2025-03-10', bodyweight: 83 },
        { date: '2025-03-12', bodyweight: 83 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(onePrior.recentCount).toBe(2);
    expect(onePrior.priorCount).toBe(1);
    expect(onePrior.trend).toBe('insufficient');
  });

  it('returns an insufficient result when there are no usable entries', () => {
    const result = computeBodyweightTrend([], RECENT_WINDOW_ANCHOR);

    expect(result.recent7dAvg).toBeNull();
    expect(result.prior7dAvg).toBeNull();
    expect(result.recentCount).toBe(0);
    expect(result.priorCount).toBe(0);
    expect(result.weeklyDeltaKg).toBeNull();
    expect(result.weeklyDeltaPercent).toBeNull();
    expect(result.trend).toBe('insufficient');
  });

  it('deduplicates same-day entries, keeping the first one', () => {
    const result = computeBodyweightTrend(
      [
        { date: '2025-03-08', bodyweight: 83 },
        { date: '2025-03-08', bodyweight: 999 },
        { date: '2025-03-10', bodyweight: 83 },
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-03', bodyweight: 85 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(result.recentCount).toBe(2);
    expect(result.recent7dAvg).toBe(83);
    expect(result.prior7dAvg).toBe(85);
    expect(result.trend).toBe('losing');
  });

  it('ignores entries with invalid dates or non-positive weights', () => {
    const result = computeBodyweightTrend(
      [
        { date: '', bodyweight: 80 },
        { date: '2025-03-09', bodyweight: 0 },
        { date: '2025-03-10', bodyweight: -5 },
        { date: '2025-03-11', bodyweight: Number.NaN },
        { date: '2025-03-08', bodyweight: 83 },
        { date: '2025-03-10', bodyweight: 83 },
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-03', bodyweight: 85 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(result.recentCount).toBe(2);
    expect(result.priorCount).toBe(2);
    expect(result.recent7dAvg).toBe(83);
    expect(result.trend).toBe('losing');
  });

  it('splits the windows on the exact day boundaries', () => {
    // recent window: 2025-03-08 .. 2025-03-14
    // prior window:  2025-03-01 .. 2025-03-07
    const result = computeBodyweightTrend(
      [
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-07', bodyweight: 85 },
        { date: '2025-03-08', bodyweight: 83 },
        { date: '2025-03-14', bodyweight: 83 },
        { date: '2025-02-28', bodyweight: 120 }, // before the prior window
        { date: '2025-03-15', bodyweight: 120 }, // after the anchor
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(result.priorCount).toBe(2);
    expect(result.recentCount).toBe(2);
    expect(result.prior7dAvg).toBe(85);
    expect(result.recent7dAvg).toBe(83);
    expect(result.trend).toBe('losing');
  });

  it('uses the latest entry date as the anchor when no reference date is given', () => {
    const result = computeBodyweightTrend([
      { date: '2025-03-01', bodyweight: 84 },
      { date: '2025-03-03', bodyweight: 84 },
      { date: '2025-03-10', bodyweight: 82 },
      { date: '2025-03-13', bodyweight: 82 },
    ]);

    // anchor settles on 2025-03-13
    expect(result.recent7dAvg).toBe(82);
    expect(result.prior7dAvg).toBe(84);
    expect(result.recentCount).toBe(2);
    expect(result.priorCount).toBe(2);
    expect(result.weeklyDeltaKg).toBe(-2);
    expect(result.weeklyDeltaPercent).toBe(-2.38);
    expect(result.trend).toBe('losing');
  });

  it('rounds the rolling averages to one decimal place', () => {
    const result = computeBodyweightTrend(
      [
        { date: '2025-03-01', bodyweight: 85 },
        { date: '2025-03-02', bodyweight: 85.4 },
        { date: '2025-03-08', bodyweight: 83 },
        { date: '2025-03-09', bodyweight: 83.3 },
      ],
      RECENT_WINDOW_ANCHOR,
    );

    expect(result.prior7dAvg).toBe(85.2); // (85 + 85.4) / 2 = 85.2
    expect(result.recent7dAvg).toBe(83.2); // (83 + 83.3) / 2 = 83.15 -> 83.2
    expect(result.trend).toBe('losing');
  });
});
