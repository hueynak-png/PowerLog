import type {
  NutritionEntry,
  Profile,
  ProgramDay,
  WorkoutSession,
} from '@/src/domain/types';
import { formatLocalDate, parseLocalDate } from '@/src/lib/date';
import {
  buildWeeklyTrainingNutritionContext,
  classifyTrainingDay,
  type ClassifyTrainingDayInput,
  type WeeklyTrainingNutritionContext,
} from '@/src/lib/nutritionContext';
import { loadWeeklyTrainingNutritionContext } from '@/src/services/nutritionContextService';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  buildMacroDayPlan,
  computeAutoBoostForDay,
  computeDayTypeCalorieTargets,
  computeMaxSafeTrainingBoostPct,
  isAutoTrainingBoostEnabled,
  resolveDynamicNutritionPlan,
  ROLLOVER_MAX_DAILY_KCAL,
  ROLLOVER_MAX_DAILY_PCT,
  summarizeAutoBoostForWeek,
} from '@/src/lib/nutritionDynamicEngine';
import {
  MIN_FAT_CALORIE_RATIO,
  MIN_FAT_GRAMS_PER_KG,
  parseAiMealItems,
} from '@/src/lib/nutrition';

/* -------------------------------------------------------------------------- */
/* Test helpers                                                               */
/* -------------------------------------------------------------------------- */

const shiftDate = (dateStr: string, offsetDays: number): string => {
  const date = parseLocalDate(dateStr);
  date.setDate(date.getDate() + offsetDays);
  return formatLocalDate(date);
};

const makeScheduledDay = (
  title: string,
  mainFocus?: string,
): Pick<ProgramDay, 'title' | 'mainFocus'> =>
  mainFocus === undefined ? { title } : { title, mainFocus };

const makeSession = (
  date: string,
  overrides: Partial<WorkoutSession> = {},
): WorkoutSession => ({
  id: `session-${date}`,
  date,
  startedAt: `${date}T10:00:00`,
  completionRate: 100,
  aiSummaryStatus: 'not_requested',
  ...overrides,
});

const makeEntry = (
  date: string,
  calories: number,
  statusTags: string[] = [],
  overrides: Partial<NutritionEntry> = {},
): NutritionEntry => ({
  id: `entry-${date}`,
  date,
  statusTags,
  totalCalories: calories,
  ...overrides,
});

const createProfile = (overrides: Partial<Profile> = {}): Profile => ({
  id: 'profile-test',
  name: 'Test User',
  preferredUnit: 'kg',
  defaultSessionDuration: 60,
  preferredTrainingDaysPerWeek: 4,
  ...overrides,
});

const WEEK_REFERENCE = '2024-03-15';
const EMPTY_WEEK = buildWeeklyTrainingNutritionContext(WEEK_REFERENCE, [], 4);
const WEEK_START = EMPTY_WEEK.weekStartDate;
const WEEK_DATES = Array.from({ length: 7 }, (_, index) =>
  shiftDate(WEEK_START, index),
);

const CUT_90_BASE_AVG = 2250;
const CUT_90_PROTEIN = 189;
const TRAINING_TARGET = computeDayTypeCalorieTargets({
  baseAvgCalories: CUT_90_BASE_AVG,
  cyclingMode: 'training_rest',
  trainingDaysPerWeek: 4,
}).training;
const DAILY_CAP = Math.min(
  ROLLOVER_MAX_DAILY_KCAL,
  CUT_90_BASE_AVG * ROLLOVER_MAX_DAILY_PCT,
);
const EXPECTED_FAT_FLOOR = Math.max(
  Math.round((CUT_90_BASE_AVG * MIN_FAT_CALORIE_RATIO) / 9),
  Math.round(90 * MIN_FAT_GRAMS_PER_KG),
);

const CUT_PROFILE = createProfile({
  nutritionGoal: 'cut',
  nutritionCyclingMode: 'training_rest',
  nutritionRolloverMode: 'gentle_weekly',
  preferredTrainingDaysPerWeek: 4,
});

const buildContextFromKinds = (
  kinds: Array<'rest' | 'training' | 'heavy' | 'deload-training'>,
): WeeklyTrainingNutritionContext => {
  const dayInputs: ClassifyTrainingDayInput[] = WEEK_DATES.map((date, index) => {
    const kind = kinds[index] ?? 'rest';
    const pastCompleted =
      date < WEEK_REFERENCE
        ? [makeSession(date, { endedAt: `${date}T11:00:00`, durationSeconds: 3600 })]
        : undefined;

    if (kind === 'rest') {
      return { date, hasExplicitRestDay: true };
    }

    if (kind === 'heavy') {
      return {
        date,
        hasExplicitRestDay: false,
        scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
        sessionsOnDate: pastCompleted,
      };
    }

    if (kind === 'deload-training') {
      return {
        date,
        hasExplicitRestDay: false,
        scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
        isDeloadPhase: true,
        sessionsOnDate: pastCompleted,
      };
    }

    return {
      date,
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('上肢推', '卧推'),
      sessionsOnDate: pastCompleted,
    };
  });

  return buildWeeklyTrainingNutritionContext(WEEK_REFERENCE, dayInputs, 4);
};

const TODAY = WEEK_DATES[4];
const YESTERDAY = WEEK_DATES[3];

const buildTodayContext = (
  todayKind: 'rest' | 'training' | 'heavy',
): WeeklyTrainingNutritionContext => {
  if (todayKind === 'rest') {
    // 4 training days: index 2, 3, 5, 6. Today is rest.
    return buildContextFromKinds([
      'rest',
      'rest',
      'training',
      'training',
      'rest',
      'training',
      'training',
    ]);
  }

  if (todayKind === 'heavy') {
    // 4 non-rest days: index 3, 4(heavy), 5, 6.
    return buildContextFromKinds([
      'rest',
      'rest',
      'rest',
      'training',
      'heavy',
      'training',
      'training',
    ]);
  }

  // 4 training days: index 3, 4, 5, 6. Today is training.
  return buildContextFromKinds([
    'rest',
    'rest',
    'rest',
    'training',
    'training',
    'training',
    'training',
  ]);
};

/* -------------------------------------------------------------------------- */
/* 1. classification & weekly context                                         */
/* -------------------------------------------------------------------------- */

describe('nutritionContext - classifyTrainingDay', () => {
  it('marks an explicit rest day as rest with explicit_rest_day', () => {
    const result = classifyTrainingDay({
      date: WEEK_DATES[0],
      hasExplicitRestDay: true,
    });

    expect(result.autoDayType).toBe('rest');
    expect(result.effectiveDayType).toBe('rest');
    expect(result.reasonCode).toBe('explicit_rest_day');
    expect(result.hasExplicitRestDay).toBe(true);
    expect(result.hasScheduledProgramDay).toBe(false);
  });

  it('classifies scheduled lower-body/compound days and high working-set days as heavy', () => {
    const lower = classifyTrainingDay({
      date: WEEK_DATES[0],
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
    });

    expect(lower.autoDayType).toBe('heavy');
    expect(lower.reasonCode).toBe('scheduled_heavy_day');
    expect(lower.isLowerOrHeavyCompoundDay).toBe(true);
    expect(lower.hasScheduledProgramDay).toBe(true);

    const deadliftFocus = classifyTrainingDay({
      date: WEEK_DATES[1],
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('拉日', '硬拉'),
    });

    expect(deadliftFocus.autoDayType).toBe('heavy');
    expect(deadliftFocus.reasonCode).toBe('scheduled_heavy_day');
    expect(deadliftFocus.isLowerOrHeavyCompoundDay).toBe(true);

    const highSets = classifyTrainingDay({
      date: WEEK_DATES[2],
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('上肢容量', '推'),
      plannedWorkingSets: 18,
    });

    expect(highSets.autoDayType).toBe('heavy');
    expect(highSets.reasonCode).toBe('scheduled_heavy_day');
    expect(highSets.isLowerOrHeavyCompoundDay).toBe(true);
    expect(highSets.plannedWorkingSets).toBe(18);
  });

  it('classifies a normal planned day as training', () => {
    const result = classifyTrainingDay({
      date: WEEK_DATES[0],
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('上肢推', '卧推'),
      plannedWorkingSets: 12,
    });

    expect(result.autoDayType).toBe('training');
    expect(result.effectiveDayType).toBe('training');
    expect(result.reasonCode).toBe('scheduled_training_day');
    expect(result.isLowerOrHeavyCompoundDay).toBe(false);
  });

  it('does not mark a scheduled lower-body day heavy during a deload phase', () => {
    const result = classifyTrainingDay({
      date: WEEK_DATES[0],
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
      isDeloadPhase: true,
    });

    expect(result.isDeloadPhase).toBe(true);
    expect(result.isLowerOrHeavyCompoundDay).toBe(true);
    expect(result.autoDayType).toBe('training');
    expect(result.reasonCode).toBe('deload_phase');
  });

  it('lets completed and active workouts override an explicit rest day', () => {
    const completedDate = WEEK_DATES[0];
    const completed = classifyTrainingDay({
      date: completedDate,
      hasExplicitRestDay: true,
      sessionsOnDate: [
        makeSession(completedDate, {
          endedAt: `${completedDate}T11:00:00`,
          durationSeconds: 3600,
          totalVolume: 5000,
        }),
      ],
    });

    expect(completed.hasCompletedWorkout).toBe(true);
    expect(completed.hasActiveWorkout).toBe(false);
    expect(completed.autoDayType).toBe('training');
    expect(completed.effectiveDayType).toBe('training');
    expect(completed.reasonCode).toBe('completed_workout');
    expect(completed.completedVolume).toBe(5000);
    expect(completed.completedDurationSeconds).toBe(3600);

    const activeDate = WEEK_DATES[1];
    const active = classifyTrainingDay({
      date: activeDate,
      hasExplicitRestDay: true,
      sessionsOnDate: [makeSession(activeDate)],
    });

    expect(active.hasActiveWorkout).toBe(true);
    expect(active.hasCompletedWorkout).toBe(false);
    expect(active.autoDayType).toBe('training');
    expect(active.effectiveDayType).toBe('training');
    expect(active.reasonCode).toBe('active_workout');
  });

  it('applies manualOverride on top of automatic classification', () => {
    const result = classifyTrainingDay({
      date: WEEK_DATES[0],
      hasExplicitRestDay: true,
      manualOverride: 'training',
    });

    expect(result.autoDayType).toBe('rest');
    expect(result.effectiveDayType).toBe('training');
    expect(result.reasonCode).toBe('manual_override');
  });
});

describe('nutritionContext - buildWeeklyTrainingNutritionContext', () => {
  it('builds a full 7-day context and aggregates counts', () => {
    const inputs: ClassifyTrainingDayInput[] = [
      { date: WEEK_DATES[0], hasExplicitRestDay: true },
      {
        date: WEEK_DATES[1],
        hasExplicitRestDay: false,
        scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
      },
      {
        date: WEEK_DATES[2],
        hasExplicitRestDay: false,
        scheduledProgramDay: makeScheduledDay('上肢推', '卧推'),
      },
      {
        date: WEEK_DATES[3],
        hasExplicitRestDay: false,
        scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
        isDeloadPhase: true,
      },
      { date: WEEK_DATES[4], hasExplicitRestDay: true },
      {
        date: WEEK_DATES[5],
        hasExplicitRestDay: false,
        scheduledProgramDay: makeScheduledDay('上肢容量', '推'),
        plannedWorkingSets: 18,
      },
      { date: WEEK_DATES[6], hasExplicitRestDay: true },
    ];

    const context = buildWeeklyTrainingNutritionContext(
      WEEK_DATES[0],
      inputs,
      4,
    );

    expect(context.weekStartDate).toBe(WEEK_START);
    expect(context.weekEndDate).toBe(WEEK_DATES[6]);
    expect(Object.keys(context.days)).toHaveLength(7);

    expect(context.days[WEEK_DATES[0]].reasonCode).toBe('explicit_rest_day');
    expect(context.days[WEEK_DATES[1]].autoDayType).toBe('heavy');
    expect(context.days[WEEK_DATES[1]].reasonCode).toBe('scheduled_heavy_day');
    expect(context.days[WEEK_DATES[2]].autoDayType).toBe('training');
    expect(context.days[WEEK_DATES[2]].reasonCode).toBe(
      'scheduled_training_day',
    );
    expect(context.days[WEEK_DATES[3]].autoDayType).toBe('training');
    expect(context.days[WEEK_DATES[3]].reasonCode).toBe('deload_phase');
    expect(context.days[WEEK_DATES[5]].autoDayType).toBe('heavy');
    expect(context.days[WEEK_DATES[5]].reasonCode).toBe('scheduled_heavy_day');

    expect(context.isDeloadWeek).toBe(true);
    expect(context.plannedTrainingDaysCount).toBe(4);
    expect(context.plannedRestDaysCount).toBe(3);
  });

  it('falls back to preferredTrainingDaysPerWeek when no program day is scheduled', () => {
    const context = buildWeeklyTrainingNutritionContext(
      WEEK_REFERENCE,
      [],
      5,
    );

    expect(context.plannedTrainingDaysCount).toBe(5);
    expect(context.plannedRestDaysCount).toBe(2);
    expect(context.isDeloadWeek).toBe(false);

    for (const date of WEEK_DATES) {
      expect(context.days[date].autoDayType).toBe('rest');
      expect(context.days[date].reasonCode).toBe('no_training_scheduled');
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 2. calorie targets & macro day plans                                       */
/* -------------------------------------------------------------------------- */

describe('nutritionDynamicEngine - computeDayTypeCalorieTargets', () => {
  it('keeps all day types equal in flat mode', () => {
    const targets = computeDayTypeCalorieTargets({
      baseAvgCalories: 2250,
      cyclingMode: 'flat',
      trainingDaysPerWeek: 4,
      heavyDaysPerWeek: 2,
    });

    expect(targets).toEqual({
      rest: 2250,
      training: 2250,
      heavy: 2250,
    });
  });

  it('cycles calories up on training days and balances rest days (90kg cut, 4-on/3-off)', () => {
    const targets = computeDayTypeCalorieTargets({
      baseAvgCalories: 2250,
      cyclingMode: 'training_rest',
      trainingDaysPerWeek: 4,
      heavyDaysPerWeek: 0,
    });

    expect(targets.training).toBe(2480);
    expect(targets.rest).toBe(1940);
    expect(targets.heavy).toBe(targets.training);
    expect(targets.training).toBeGreaterThan(2250);
    expect(targets.rest).toBeLessThan(2250);

    const weeklyTotal = targets.training * 4 + targets.rest * 3;
    expect(Math.abs(weeklyTotal - 2250 * 7)).toBeLessThanOrEqual(40);
  });

  it('orders heavy > training > rest in intensity_tiered and conserves weekly calories', () => {
    const targets = computeDayTypeCalorieTargets({
      baseAvgCalories: 2250,
      cyclingMode: 'intensity_tiered',
      trainingDaysPerWeek: 4,
      heavyDaysPerWeek: 2,
    });

    expect(targets.heavy).toBeGreaterThan(targets.training);
    expect(targets.training).toBeGreaterThan(targets.rest);
    expect(targets.heavy).toBe(2570);
    expect(targets.training).toBe(2430);
    expect(targets.rest).toBe(1920);

    const weeklyTotal =
      targets.heavy * 2 + targets.training * 2 + targets.rest * 3;
    expect(Math.abs(weeklyTotal - 2250 * 7)).toBeLessThanOrEqual(40);
  });

  it('clamps boost percentage into the safe range', () => {
    const low = computeDayTypeCalorieTargets({
      baseAvgCalories: 2250,
      cyclingMode: 'training_rest',
      trainingDaysPerWeek: 4,
      boostPct: 0.01,
    });
    expect(low.training).toBe(2340);

    const high = computeDayTypeCalorieTargets({
      baseAvgCalories: 2250,
      cyclingMode: 'training_rest',
      trainingDaysPerWeek: 4,
      boostPct: 0.5,
    });
    expect(high.training).toBe(2700);
  });
});

describe('nutritionDynamicEngine - buildMacroDayPlan', () => {
  it('uses the three-line fat model by day type and stays above the physiological floor', () => {
    const base = {
      calories: 2400,
      protein: 180,
      bodyweightKg: 90,
      baseAvgCaloriesForFloor: 2250,
    };
    const training = buildMacroDayPlan({ ...base, dayType: 'training' });
    const rest = buildMacroDayPlan({ ...base, dayType: 'rest' });
    const heavy = buildMacroDayPlan({ ...base, dayType: 'heavy' });

    expect(EXPECTED_FAT_FLOOR).toBe(63);
    expect(training.fatFloor).toBe(EXPECTED_FAT_FLOOR);
    expect(rest.fatFloor).toBe(EXPECTED_FAT_FLOOR);
    expect(heavy.fatFloor).toBe(EXPECTED_FAT_FLOOR);

    expect(training.fat).toBe(72);
    expect(rest.fat).toBe(90);
    expect(heavy.fat).toBe(68);
    expect(training.fat).toBeGreaterThanOrEqual(training.fatFloor);
    expect(rest.fat).toBeGreaterThanOrEqual(rest.fatFloor);
    expect(heavy.fat).toBeGreaterThanOrEqual(heavy.fatFloor);
    expect(rest.fat).toBeGreaterThan(training.fat);
    expect(training.fat).toBeGreaterThan(heavy.fat);
  });

  it('never drops fat below the floor even when calories are tight', () => {
    const plan = buildMacroDayPlan({
      calories: 1200,
      protein: 180,
      bodyweightKg: 90,
      dayType: 'rest',
      baseAvgCaloriesForFloor: 2250,
    });

    expect(plan.fatFloor).toBe(EXPECTED_FAT_FLOOR);
    expect(plan.fat).toBeGreaterThanOrEqual(EXPECTED_FAT_FLOOR);
    expect(plan.fat).toBe(EXPECTED_FAT_FLOOR);
  });

  it('closes protein/carbs/fat to calories within rounding tolerance', () => {
    for (const dayType of ['rest', 'training', 'heavy'] as const) {
      const plan = buildMacroDayPlan({
        calories: 2400,
        protein: 180,
        bodyweightKg: 90,
        dayType,
        baseAvgCaloriesForFloor: 2250,
      });

      const macroKcal =
        plan.protein * 4 + plan.carbs * 4 + plan.fat * 9;
      expect(Math.abs(macroKcal - plan.calories)).toBeLessThanOrEqual(10);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 3. dynamic plan resolution & rollover guardrails                           */
/* -------------------------------------------------------------------------- */

describe('nutritionDynamicEngine - resolveDynamicNutritionPlan', () => {
  it('clamps a yesterday +800 kcal overage, locks protein, protects fat floor and rest-day weighting', () => {
    const restContext = buildTodayContext('rest');
    const overageEntry = makeEntry(YESTERDAY, TRAINING_TARGET + 800);
    const restPlan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: CUT_PROFILE,
      latestBodyweightKg: 90,
      weeklyTrainingContext: restContext,
      weekNutritionEntries: [overageEntry],
    });

    expect(restPlan.dayType).toBe('rest');
    expect(restPlan.breakdown.priorCumulativeDeviationKcal).toBe(800);
    expect(restPlan.breakdown.rolloverDeltaKcal).toBe(-DAILY_CAP);
    expect(Math.abs(restPlan.breakdown.rolloverDeltaKcal)).toBeLessThanOrEqual(
      DAILY_CAP,
    );
    expect(restPlan.breakdown.guardrailsTriggered).toContain('protein_locked');
    expect(restPlan.breakdown.guardrailsTriggered).toContain(
      'daily_cap_clamped',
    );
    expect(restPlan.effectiveTargets.protein).toBe(
      restPlan.dayBaselineTargets.protein,
    );
    expect(restPlan.effectiveTargets.protein).toBe(CUT_90_PROTEIN);
    expect(restPlan.effectiveTargets.fat).toBeGreaterThanOrEqual(
      restPlan.effectiveTargets.fatFloor,
    );
    expect(restPlan.effectiveTargets.fatFloor).toBe(EXPECTED_FAT_FLOOR);

    const trainingPlan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: CUT_PROFILE,
      latestBodyweightKg: 90,
      weeklyTrainingContext: buildTodayContext('training'),
      weekNutritionEntries: [overageEntry],
    });

    expect(trainingPlan.dayType).toBe('training');
    expect(trainingPlan.breakdown.rolloverDeltaKcal).toBe(-200);

    const heavyPlan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: CUT_PROFILE,
      latestBodyweightKg: 90,
      weeklyTrainingContext: buildTodayContext('heavy'),
      weekNutritionEntries: [overageEntry],
    });

    expect(heavyPlan.dayType).toBe('heavy');
    expect(heavyPlan.effectiveDayTypeForMacros).toBe('training');
    expect(heavyPlan.breakdown.rolloverDeltaKcal).toBe(-135);
    expect(heavyPlan.breakdown.guardrailsTriggered).toContain(
      'heavy_day_protected',
    );

    expect(
      Math.abs(restPlan.breakdown.rolloverDeltaKcal),
    ).toBeGreaterThan(Math.abs(trainingPlan.breakdown.rolloverDeltaKcal));
    expect(
      Math.abs(trainingPlan.breakdown.rolloverDeltaKcal),
    ).toBeGreaterThan(Math.abs(heavyPlan.breakdown.rolloverDeltaKcal));
  });

  it('gently replenishes a genuine low-intake day without a spike and keeps protein locked', () => {
    const restContext = buildTodayContext('rest');
    const lowEntry = makeEntry(YESTERDAY, 1400, ['low']);
    const plan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: CUT_PROFILE,
      latestBodyweightKg: 90,
      weeklyTrainingContext: restContext,
      weekNutritionEntries: [lowEntry],
    });

    expect(plan.breakdown.ignoredPartialDates).toEqual([]);
    expect(plan.breakdown.validPriorLoggedDays).toBe(1);
    expect(plan.breakdown.priorCumulativeDeviationKcal).toBe(
      1400 - TRAINING_TARGET,
    );
    expect(plan.breakdown.rolloverDeltaKcal).toBeGreaterThan(0);
    expect(plan.breakdown.rolloverDeltaKcal).toBeLessThanOrEqual(DAILY_CAP);
    expect(plan.breakdown.rolloverDeltaKcal).toBe(DAILY_CAP);
    expect(plan.breakdown.guardrailsTriggered).toContain('protein_locked');
    expect(plan.breakdown.guardrailsTriggered).toContain(
      'daily_cap_clamped',
    );
    expect(plan.effectiveTargets.protein).toBe(
      plan.dayBaselineTargets.protein,
    );
    expect(plan.effectiveTargets.protein).toBe(CUT_90_PROTEIN);
    expect(plan.effectiveTargets.calories).toBeLessThanOrEqual(
      plan.dayBaselineTargets.calories + DAILY_CAP + 10,
    );
  });

  it('ignores an unlabeled 400 kcal partial log and does not roll a fake surplus', () => {
    const restContext = buildTodayContext('rest');
    const partial = makeEntry(YESTERDAY, 400);
    const plan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: CUT_PROFILE,
      latestBodyweightKg: 90,
      weeklyTrainingContext: restContext,
      weekNutritionEntries: [partial],
    });

    expect(plan.breakdown.ignoredPartialDates).toContain(YESTERDAY);
    expect(plan.weeklyBudget.ignoredPartialDates).toContain(YESTERDAY);
    expect(plan.breakdown.validPriorLoggedDays).toBe(0);
    expect(plan.breakdown.priorCumulativeDeviationKcal).toBe(0);
    expect(plan.breakdown.rolloverDeltaKcal).toBe(0);
    expect(plan.breakdown.guardrailsTriggered).toContain(
      'partial_logs_ignored',
    );
    expect(plan.breakdown.guardrailsTriggered).toContain('protein_locked');
  });

  it('ignores an explicitly flagged partial log even when it has a low tag', () => {
    const restContext = buildTodayContext('rest');
    const partial = makeEntry(YESTERDAY, 1400, ['low'], {
      isPartialLog: true,
    });
    const plan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: CUT_PROFILE,
      latestBodyweightKg: 90,
      weeklyTrainingContext: restContext,
      weekNutritionEntries: [partial],
    });

    expect(plan.breakdown.ignoredPartialDates).toContain(YESTERDAY);
    expect(plan.weeklyBudget.ignoredPartialDates).toContain(YESTERDAY);
    expect(plan.breakdown.validPriorLoggedDays).toBe(0);
    expect(plan.breakdown.priorCumulativeDeviationKcal).toBe(0);
    expect(plan.breakdown.rolloverDeltaKcal).toBe(0);
    expect(plan.breakdown.guardrailsTriggered).toContain(
      'partial_logs_ignored',
    );
  });

  it('keeps rollover neutral in off mode while still reporting weekly budget and prior deviation', () => {
    const offProfile = createProfile({
      nutritionGoal: 'cut',
      nutritionCyclingMode: 'training_rest',
      nutritionRolloverMode: 'off',
      preferredTrainingDaysPerWeek: 4,
    });
    const restContext = buildTodayContext('rest');
    const overageEntry = makeEntry(YESTERDAY, TRAINING_TARGET + 800);
    const plan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: offProfile,
      latestBodyweightKg: 90,
      weeklyTrainingContext: restContext,
      weekNutritionEntries: [overageEntry],
      todayActualCalories: 1000,
    });

    expect(plan.rolloverMode).toBe('off');
    expect(plan.breakdown.rolloverDeltaKcal).toBe(0);
    expect(plan.breakdown.priorCumulativeDeviationKcal).toBe(800);
    expect(plan.breakdown.validPriorLoggedDays).toBe(1);
    expect(plan.effectiveTargets).toEqual(plan.dayBaselineTargets);

    expect(plan.weeklyBudget.weekStartDate).toBe(WEEK_START);
    expect(plan.weeklyBudget.weekEndDate).toBe(WEEK_DATES[6]);
    expect(plan.weeklyBudget.weeklyBudgetCalories).toBe(2250 * 7);
    expect(plan.weeklyBudget.consumedBeforeTodayCalories).toBe(
      TRAINING_TARGET + 800,
    );
    expect(plan.weeklyBudget.todayActualCalories).toBe(1000);
    expect(plan.weeklyBudget.weeklyConsumedCalories).toBe(
      TRAINING_TARGET + 800 + 1000,
    );
    expect(plan.weeklyBudget.weeklyRemainingCalories).toBe(
      2250 * 7 - (TRAINING_TARGET + 800 + 1000),
    );
    expect(plan.weeklyBudget.validLoggedDaysBeforeToday).toBe(1);
  });

  it('sets deloadMaintenanceAdvisory for cut goals during a deload week', () => {
    const deloadContext = buildContextFromKinds([
      'rest',
      'rest',
      'training',
      'training',
      'rest',
      'deload-training',
      'rest',
    ]);

    const cutPlan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: CUT_PROFILE,
      latestBodyweightKg: 90,
      weeklyTrainingContext: deloadContext,
      weekNutritionEntries: [],
    });

    expect(cutPlan.isDeloadWeek).toBe(true);
    expect(cutPlan.deloadMaintenanceAdvisory).toBe(true);

    const maintainPlan = resolveDynamicNutritionPlan({
      date: TODAY,
      profile: createProfile({
        nutritionGoal: 'maintain',
        nutritionCyclingMode: 'training_rest',
        nutritionRolloverMode: 'gentle_weekly',
      }),
      latestBodyweightKg: 90,
      weeklyTrainingContext: deloadContext,
      weekNutritionEntries: [],
    });

    expect(maintainPlan.isDeloadWeek).toBe(true);
    expect(maintainPlan.deloadMaintenanceAdvisory).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* 4. AI meal item metadata passthrough                                       */
/* -------------------------------------------------------------------------- */

describe('nutrition - parseAiMealItems', () => {
  it('passes through valid mealType, grams and confidence', () => {
    const items = parseAiMealItems([
      {
        nameZh: '鸡胸肉',
        nameEn: 'Chicken breast',
        serving: '100g',
        quantity: 2,
        unitCalories: 165,
        unitProtein: 31,
        unitCarbs: 0,
        unitFat: 3.6,
        mealType: 'lunch',
        grams: 200,
        confidence: 'high',
      },
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].mealType).toBe('lunch');
    expect(items[0].grams).toBe(200);
    expect(items[0].confidence).toBe('high');
  });

  it('omits invalid metadata instead of passing it through', () => {
    const items = parseAiMealItems([
      {
        nameZh: '测试食物',
        mealType: 'brunch',
        grams: -10,
        confidence: 'certain',
      },
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].mealType).toBeUndefined();
    expect(items[0].grams).toBeUndefined();
    expect(items[0].confidence).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Plan-driven auto training-day calorie boost                             */
/* -------------------------------------------------------------------------- */

describe('plan-driven auto training-day calorie boost', () => {
  it('treats undefined or 0 boostPct as auto mode and positive values as manual', () => {
    expect(isAutoTrainingBoostEnabled(null)).toBe(true);
    expect(isAutoTrainingBoostEnabled({ trainingDayCalorieBoostPct: undefined })).toBe(true);
    expect(isAutoTrainingBoostEnabled({ trainingDayCalorieBoostPct: 0 })).toBe(true);
    expect(isAutoTrainingBoostEnabled({ trainingDayCalorieBoostPct: 0.1 })).toBe(false);
  });

  it('caps maximum safe boost based on weekly training frequency to protect rest days', () => {
    expect(computeMaxSafeTrainingBoostPct(3)).toBe(0.18);
    expect(computeMaxSafeTrainingBoostPct(4)).toBe(0.17);
    expect(computeMaxSafeTrainingBoostPct(5)).toBe(0.09);
    expect(computeMaxSafeTrainingBoostPct(6)).toBe(0.04);
  });

  it('scales daily auto boost higher for heavy lower hypertrophy days and lower for short light days', () => {
    const heavyLowerDay = classifyTrainingDay({
      date: WEEK_DATES[0],
      hasExplicitRestDay: false,
      scheduledProgramDay: { title: '下肢力量', mainFocus: '深蹲', estimatedDuration: 90 },
      plannedWorkingSets: 20,
      avgPlannedRpe: 8.5,
      cyclePhase: 'accumulation',
    });

    const lightShortDay = classifyTrainingDay({
      date: WEEK_DATES[1],
      hasExplicitRestDay: false,
      scheduledProgramDay: { title: '手臂技术', mainFocus: '二头/三头', estimatedDuration: 40 },
      plannedWorkingSets: 9,
    });

    const heavyBoost = computeAutoBoostForDay(heavyLowerDay, { trainingDaysPerWeek: 4 });
    const lightBoost = computeAutoBoostForDay(lightShortDay, { trainingDaysPerWeek: 4 });

    expect(heavyBoost.boostPct).toBe(0.17);
    expect(heavyBoost.factors).toEqual(
      expect.arrayContaining(['phase_hypertrophy', 'heavy_compound', 'high_volume', 'long_session']),
    );
    expect(lightBoost.boostPct).toBe(0.06);
    expect(lightBoost.factors).toEqual(
      expect.arrayContaining(['low_volume', 'short_session']),
    );

    // At 5 training days/week, heavy day is frequency-capped to protect the 2 rest days
    const cappedBoost = computeAutoBoostForDay(heavyLowerDay, { trainingDaysPerWeek: 5 });
    expect(cappedBoost.boostPct).toBe(0.09);
    expect(cappedBoost.factors).toContain('frequency_capped');
  });

  it('narrows boost to +4% during deload weeks', () => {
    const deloadDay = classifyTrainingDay({
      date: WEEK_DATES[0],
      hasExplicitRestDay: false,
      scheduledProgramDay: { title: '下肢减载', mainFocus: '深蹲', estimatedDuration: 60 },
      plannedWorkingSets: 12,
      isDeloadPhase: true,
    });

    const result = computeAutoBoostForDay(deloadDay, {
      trainingDaysPerWeek: 4,
      isDeloadWeek: true,
    });

    expect(result.boostPct).toBe(0.04);
    expect(result.factors).toContain('deload_week');
  });

  it('conserves 7-day weekly calories under per-day auto boost in intensity_tiered mode', () => {
    const weeklyCtx = buildWeeklyTrainingNutritionContext(
      WEEK_REFERENCE,
      [
        {
          date: WEEK_DATES[0],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '深蹲下肢', mainFocus: '深蹲', estimatedDuration: 90 },
          plannedWorkingSets: 18,
          cyclePhase: 'accumulation',
          sessionsOnDate: [
            makeSession(WEEK_DATES[0], {
              endedAt: `${WEEK_DATES[0]}T11:30:00`,
              durationSeconds: 5400,
            }),
          ],
        },
        {
          date: WEEK_DATES[1],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '上肢推', mainFocus: '卧推', estimatedDuration: 65 },
          plannedWorkingSets: 14,
          cyclePhase: 'accumulation',
          sessionsOnDate: [
            makeSession(WEEK_DATES[1], {
              endedAt: `${WEEK_DATES[1]}T11:05:00`,
              durationSeconds: 3900,
            }),
          ],
        },
        { date: WEEK_DATES[2], hasExplicitRestDay: true },
        {
          date: WEEK_DATES[3],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '硬拉后链', mainFocus: '硬拉', estimatedDuration: 85 },
          plannedWorkingSets: 16,
          cyclePhase: 'accumulation',
          sessionsOnDate: [
            makeSession(WEEK_DATES[3], {
              endedAt: `${WEEK_DATES[3]}T11:25:00`,
              durationSeconds: 5100,
            }),
          ],
        },
        { date: WEEK_DATES[4], hasExplicitRestDay: true },
        {
          date: WEEK_DATES[5],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '轻训辅助', mainFocus: '肩臂', estimatedDuration: 40 },
          plannedWorkingSets: 9,
          cyclePhase: 'accumulation',
        },
        { date: WEEK_DATES[6], hasExplicitRestDay: true },
      ],
      4,
    );

    const summary = summarizeAutoBoostForWeek(weeklyCtx, 4);
    expect(summary.hasActiveProgramSchedule).toBe(true);
    expect(summary.maxTrainingBoostPct).toBeGreaterThan(summary.minTrainingBoostPct);

    const autoProfile = createProfile({
      nutritionGoal: 'cut',
      nutritionCyclingMode: 'intensity_tiered',
      nutritionRolloverMode: 'off',
      trainingDayCalorieBoostPct: 0,
      preferredTrainingDaysPerWeek: 4,
    });

    const dailyPlans = WEEK_DATES.map((date) =>
      resolveDynamicNutritionPlan({
        date,
        profile: autoProfile,
        latestBodyweightKg: 90,
        weeklyTrainingContext: weeklyCtx,
        weekNutritionEntries: [],
      }),
    );

    // Heavy squat day > bench day > light accessory day > rest day
    expect(dailyPlans[0].dayBaselineTargets.calories).toBeGreaterThan(
      dailyPlans[1].dayBaselineTargets.calories,
    );
    expect(dailyPlans[1].dayBaselineTargets.calories).toBeGreaterThan(
      dailyPlans[5].dayBaselineTargets.calories,
    );
    expect(dailyPlans[5].dayBaselineTargets.calories).toBeGreaterThan(
      dailyPlans[2].dayBaselineTargets.calories,
    );
    expect(dailyPlans[0].breakdown.isAutoBoost).toBe(true);
    expect(dailyPlans[0].breakdown.appliedBoostPct).toBeGreaterThan(0.12);

    // Strict 7-day conservation around 2250 * 7 = 15750 kcal
    const totalWeekKcal = dailyPlans.reduce(
      (sum, plan) => sum + plan.dayBaselineTargets.calories,
      0,
    );
    expect(Math.abs(totalWeekKcal - CUT_90_BASE_AVG * 7)).toBeLessThanOrEqual(45);
  });

  /* --- Hardened edge cases ------------------------------------------------ */

  it('classifies a missed past scheduled workout as rest unless manually overridden', () => {
    const missedYesterday = classifyTrainingDay({
      date: YESTERDAY,
      referenceDate: TODAY,
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
      sessionsOnDate: [],
    });

    expect(missedYesterday.autoDayType).toBe('rest');
    expect(missedYesterday.effectiveDayType).toBe('rest');
    expect(missedYesterday.reasonCode).toBe('missed_scheduled_workout');

    // Manual override still takes precedence (e.g., trained offline without logging)
    const offlineManualOverride = classifyTrainingDay({
      date: YESTERDAY,
      referenceDate: TODAY,
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
      sessionsOnDate: [],
      manualOverride: 'training',
    });

    expect(offlineManualOverride.autoDayType).toBe('rest');
    expect(offlineManualOverride.effectiveDayType).toBe('training');
    expect(offlineManualOverride.reasonCode).toBe('manual_override');

    // Today (not past) still respects the scheduled workout
    const scheduledToday = classifyTrainingDay({
      date: TODAY,
      referenceDate: TODAY,
      hasExplicitRestDay: false,
      scheduledProgramDay: makeScheduledDay('下肢力量', '深蹲'),
      sessionsOnDate: [],
    });
    expect(scheduledToday.autoDayType).toBe('heavy');
    expect(scheduledToday.reasonCode).toBe('scheduled_heavy_day');
  });

  it('finds program days postponed more than 2 weeks away via direct scheduled_date SQL query', async () => {
    // Active cycle is still on week 1, while a postponed week-1 day landed 3 weeks later on TODAY.
    const mockDb = {
      getFirstAsync: async (sql: string) => {
        if (sql.includes('FROM current_cycle')) {
          return {
            id: 'cycle-1',
            program_id: 'prog-1',
            goal: 'strength',
            current_week: 1,
            current_day: 1,
            current_phase: 'accumulation',
            training_days_per_week: 4,
            started_at: '2024-02-01',
            is_active: 1,
          };
        }
        return null;
      },
      getAllAsync: async (sql: string) => {
        if (sql.includes('FROM program_days pd') && sql.includes('pd.scheduled_date >=')) {
          return [
            {
              id: 'pd-postponed',
              program_week_id: 'pw-4',
              day_number: 2,
              title: '深蹲主项（顺延3周）',
              main_focus: '深蹲',
              estimated_duration: 90,
              scheduled_date: TODAY,
              week_number: 4,
              week_phase: 'deload',
            },
          ];
        }
        if (sql.includes('FROM planned_exercises')) {
          return [
            {
              id: 'pe-1',
              program_day_id: 'pd-postponed',
              exercise_id: 'ex-squat',
              order_index: 0,
              target_sets: 12,
              target_rpe: 7,
              target_percent: 0.7,
            },
          ];
        }
        return [];
      },
    } as unknown as PowerLogDatabase;

    const ctx = await loadWeeklyTrainingNutritionContext(mockDb, TODAY, CUT_PROFILE);
    expect(ctx.hasActiveProgramSchedule).toBe(true);
    expect(ctx.days[TODAY].hasScheduledProgramDay).toBe(true);
    expect(ctx.days[TODAY].programDayTitle).toBe('深蹲主项（顺延3周）');
    expect(ctx.days[TODAY].isDeloadPhase).toBe(true);
    expect(ctx.days[TODAY].cyclePhase).toBe('deload');
  });

  it('supports 7-day-a-week training with intensity_tiered heavy/light conservation (manual & auto)', () => {
    // Manual intensity_tiered with 7 training days (2 heavy + 5 regular)
    const manual7 = computeDayTypeCalorieTargets({
      baseAvgCalories: 2500,
      cyclingMode: 'intensity_tiered',
      trainingDaysPerWeek: 7,
      heavyDaysPerWeek: 2,
      boostPct: 0.1,
    });

    expect(manual7.heavy).toBeGreaterThan(2500);
    expect(manual7.training).toBeLessThan(2500);
    expect(Math.abs(manual7.heavy * 2 + manual7.training * 5 - 2500 * 7)).toBeLessThanOrEqual(40);

    // Auto intensity_tiered with 7 training days of distinct loads
    const week7Ctx = buildWeeklyTrainingNutritionContext(
      WEEK_REFERENCE,
      [
        {
          date: WEEK_DATES[0],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '深蹲下肢', mainFocus: '深蹲', estimatedDuration: 90 },
          plannedWorkingSets: 20,
          cyclePhase: 'accumulation',
          sessionsOnDate: [
            makeSession(WEEK_DATES[0], { endedAt: `${WEEK_DATES[0]}T11:30:00`, durationSeconds: 5400 }),
          ],
        },
        {
          date: WEEK_DATES[1],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '上肢推', mainFocus: '卧推', estimatedDuration: 65 },
          plannedWorkingSets: 14,
          cyclePhase: 'accumulation',
          sessionsOnDate: [
            makeSession(WEEK_DATES[1], { endedAt: `${WEEK_DATES[1]}T11:05:00`, durationSeconds: 3900 }),
          ],
        },
        {
          date: WEEK_DATES[2],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '轻训恢复', mainFocus: '手臂核心', estimatedDuration: 40 },
          plannedWorkingSets: 8,
          cyclePhase: 'accumulation',
          sessionsOnDate: [
            makeSession(WEEK_DATES[2], { endedAt: `${WEEK_DATES[2]}T10:40:00`, durationSeconds: 2400 }),
          ],
        },
        {
          date: WEEK_DATES[3],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '硬拉后链', mainFocus: '硬拉', estimatedDuration: 90 },
          plannedWorkingSets: 18,
          cyclePhase: 'accumulation',
          sessionsOnDate: [
            makeSession(WEEK_DATES[3], { endedAt: `${WEEK_DATES[3]}T11:30:00`, durationSeconds: 5400 }),
          ],
        },
        {
          date: WEEK_DATES[4],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '上肢拉', mainFocus: '划船', estimatedDuration: 65 },
          plannedWorkingSets: 14,
          cyclePhase: 'accumulation',
        },
        {
          date: WEEK_DATES[5],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '上肢推2', mainFocus: '推举', estimatedDuration: 65 },
          plannedWorkingSets: 14,
          cyclePhase: 'accumulation',
        },
        {
          date: WEEK_DATES[6],
          hasExplicitRestDay: false,
          scheduledProgramDay: { title: '轻训技术', mainFocus: '肩袖核心', estimatedDuration: 35 },
          plannedWorkingSets: 8,
          cyclePhase: 'accumulation',
        },
      ],
      7,
    );

    const auto7Profile = createProfile({
      nutritionGoal: 'maintain',
      calorieTarget: 2500,
      proteinTargetGrams: 180,
      nutritionCyclingMode: 'intensity_tiered',
      nutritionRolloverMode: 'off',
      trainingDayCalorieBoostPct: 0,
      preferredTrainingDaysPerWeek: 7,
    });

    const plans7 = WEEK_DATES.map((date) =>
      resolveDynamicNutritionPlan({
        date,
        profile: auto7Profile,
        latestBodyweightKg: 85,
        weeklyTrainingContext: week7Ctx,
        weekNutritionEntries: [],
      }),
    );

    // Heavy lower day > moderate upper day > short light day
    expect(plans7[0].dayBaselineTargets.calories).toBeGreaterThan(
      plans7[1].dayBaselineTargets.calories,
    );
    expect(plans7[1].dayBaselineTargets.calories).toBeGreaterThan(
      plans7[2].dayBaselineTargets.calories,
    );
    expect(plans7[6].dayBaselineTargets.calories).toBeLessThan(2500);

    // Strict 7-day conservation around 2500 * 7 = 17500 kcal
    const total7 = plans7.reduce((sum, p) => sum + p.dayBaselineTargets.calories, 0);
    expect(Math.abs(total7 - 2500 * 7)).toBeLessThanOrEqual(20);
  });

  it('conserves 7-day weekly calories on unscheduled weeks when fewer workouts are logged than preferredTrainingDaysPerWeek', () => {
    // User prefers 4 days/week, has NO active program schedule, and only logged 1 workout so far
    const unscheduledWeekCtx = buildWeeklyTrainingNutritionContext(
      WEEK_DATES[3],
      [
        {
          date: WEEK_DATES[0],
          hasExplicitRestDay: false,
          sessionsOnDate: [
            makeSession(WEEK_DATES[0], {
              endedAt: `${WEEK_DATES[0]}T11:30:00`,
              durationSeconds: 5400,
              totalVolume: 9500,
            }),
          ],
        },
        ...WEEK_DATES.slice(1).map((date) => ({
          date,
          hasExplicitRestDay: false,
        })),
      ],
      4,
    );

    expect(unscheduledWeekCtx.hasActiveProgramSchedule).toBe(false);

    const baseAvg = 2250;
    const profile = createProfile({
      nutritionGoal: 'maintain',
      calorieTarget: baseAvg,
      proteinTargetGrams: 175,
      nutritionCyclingMode: 'intensity_tiered',
      nutritionRolloverMode: 'off',
      trainingDayCalorieBoostPct: 0, // auto-boost mode
      preferredTrainingDaysPerWeek: 4,
    });

    const dayPlans = WEEK_DATES.map((date) =>
      resolveDynamicNutritionPlan({
        date,
        profile,
        latestBodyweightKg: 82,
        weeklyTrainingContext: unscheduledWeekCtx,
        weekNutritionEntries: [],
      }),
    );

    // Training day (Monday) gets boosted above 2250, while the 6 rest days each stay slightly below 2250
    expect(dayPlans[0].dayBaselineTargets.calories).toBeGreaterThan(baseAvg);
    for (let i = 1; i < 7; i += 1) {
      expect(dayPlans[i].dayBaselineTargets.calories).toBeLessThan(baseAvg);
    }

    // Total 7-day baseline calories must conserve 2250 * 7 = 15750 kcal within roundTo10 (<= 5 kcal * 6 rest days) + 4/4/9 macro closure (<= 2 kcal/day)
    const totalPlannedKcal = dayPlans.reduce(
      (sum, plan) => sum + plan.dayBaselineTargets.calories,
      0,
    );
    expect(Math.abs(totalPlannedKcal - baseAvg * 7)).toBeLessThanOrEqual(45);
  });

  it('triggers carb_floor_protected only when fat is compressed or carbs land at >= carbFloor, never when carbs fall below carbFloor', () => {
    const trainingWeekCtx = buildContextFromKinds([
      'training',
      'rest',
      'training',
      'rest',
      'training',
      'training',
      'rest',
    ]);

    // 90kg lifter in flat mode (rest macro ratios):
    // protein = 189g (756 kcal), fatFloor = 63g (567 kcal), recommendedFat = 90g (810 kcal), carbFloor = 135g (540 kcal).
    // 1) Moderate tightness (2000 kcal): unconstrained fat (90g) would drop carbs to ~109g < 135g,
    //    so buildMacroDayPlan squeezes fat down (~78g >= 63g) to protect carbs at >= 135g.
    const protectedPlan = resolveDynamicNutritionPlan({
      date: WEEK_DATES[0],
      profile: createProfile({
        nutritionGoal: 'cut',
        calorieTarget: 2000,
        proteinTargetGrams: 189,
        nutritionCyclingMode: 'flat',
        nutritionRolloverMode: 'off',
      }),
      latestBodyweightKg: 90,
      weeklyTrainingContext: trainingWeekCtx,
      weekNutritionEntries: [],
    });

    expect(protectedPlan.effectiveTargets.carbs).toBeGreaterThanOrEqual(
      protectedPlan.effectiveTargets.carbFloor,
    );
    expect(protectedPlan.effectiveTargets.fat).toBeLessThan(90);
    expect(protectedPlan.breakdown.guardrailsTriggered).toContain('carb_floor_protected');

    // 2) Abundant calories (2700 kcal): unconstrained fat (90g) leaves plenty of carbs (> 135g) -> NOT triggered
    const abundantPlan = resolveDynamicNutritionPlan({
      date: WEEK_DATES[0],
      profile: createProfile({
        nutritionGoal: 'maintain',
        calorieTarget: 2700,
        proteinTargetGrams: 189,
        nutritionCyclingMode: 'flat',
        nutritionRolloverMode: 'off',
      }),
      latestBodyweightKg: 90,
      weeklyTrainingContext: trainingWeekCtx,
      weekNutritionEntries: [],
    });
    expect(abundantPlan.effectiveTargets.carbs).toBeGreaterThan(
      abundantPlan.effectiveTargets.carbFloor + 50,
    );
    expect(abundantPlan.breakdown.guardrailsTriggered).not.toContain('carb_floor_protected');

    // 3) Extreme deficit (1700 kcal): even with fat at fatFloor (63g), carbs fall below carbFloor (~94g < 135g).
    //    Fat floor won priority; carb floor could NOT be held at >= carbFloor, so carb_floor_protected must NOT fire!
    const extremeDeficitPlan = resolveDynamicNutritionPlan({
      date: WEEK_DATES[0],
      profile: createProfile({
        nutritionGoal: 'cut',
        calorieTarget: 1700,
        proteinTargetGrams: 189,
        nutritionCyclingMode: 'flat',
        nutritionRolloverMode: 'off',
      }),
      latestBodyweightKg: 90,
      weeklyTrainingContext: trainingWeekCtx,
      weekNutritionEntries: [],
    });
    expect(extremeDeficitPlan.effectiveTargets.carbs).toBeLessThan(
      extremeDeficitPlan.effectiveTargets.carbFloor,
    );
    expect(extremeDeficitPlan.breakdown.guardrailsTriggered).toContain('fat_floor_protected');
    expect(extremeDeficitPlan.breakdown.guardrailsTriggered).not.toContain('carb_floor_protected');
  });
});
