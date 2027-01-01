import type { PowerLogDatabase } from '@/src/db/types';
import type {
  CurrentCycle,
  CyclePhase,
  NutritionDayType,
  NutritionEntry,
  Profile,
  ProgramDay,
  ProgramWeek,
  WorkoutSession,
} from '@/src/domain/types';
import {
  buildWeeklyTrainingNutritionContext,
  DEFAULT_TRAINING_DAYS_PER_WEEK,
  getNutritionWeekDateRange,
  type ClassifyTrainingDayInput,
  type ScheduledProgramDayMatch,
  type WeeklyTrainingNutritionContext,
} from '@/src/lib/nutritionContext';
import {
  getAllRestDayDates,
  getCurrentCycle,
  getPlannedExercises,
  getProgramDaysByScheduledDateRange,
  getProgramDaysForWeek,
  getProgramWeeks,
} from '@/src/repositories/programRepository';
import { getWorkoutsByDateRange } from '@/src/repositories/workoutRepository';

export {
  buildWeeklyTrainingNutritionContext,
  classifyTrainingDay,
  DEFAULT_TRAINING_DAYS_PER_WEEK,
  getNutritionWeekDateRange,
  isHeavyLowerOrCompoundLabel,
  type ClassifyTrainingDayInput,
  type DailyTrainingNutritionContext,
  type ScheduledProgramDayMatch,
  type TrainingDayClassificationReason,
  type WeeklyTrainingNutritionContext,
} from '@/src/lib/nutritionContext';

interface PlannedExerciseMetrics {
  totalSets: number;
  avgPlannedRpe?: number;
  avgTargetPercent?: number;
}

const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const safeGetCurrentCycle = async (db: PowerLogDatabase): Promise<CurrentCycle | null> => {
  try {
    return await getCurrentCycle(db);
  } catch {
    return null;
  }
};

const safeGetWorkoutsByDateRange = async (
  db: PowerLogDatabase,
  startDate: string,
  endDate: string,
): Promise<WorkoutSession[]> => {
  try {
    return await getWorkoutsByDateRange(db, startDate, endDate);
  } catch {
    return [];
  }
};

const safeGetAllRestDayDates = async (db: PowerLogDatabase): Promise<Set<string>> => {
  try {
    return await getAllRestDayDates(db);
  } catch {
    return new Set<string>();
  }
};

const safeGetProgramWeeks = async (db: PowerLogDatabase, programId: string): Promise<ProgramWeek[]> => {
  try {
    return await getProgramWeeks(db, programId);
  } catch {
    return [];
  }
};

const loadScheduledProgramDaysForRange = async (
  db: PowerLogDatabase,
  programId: string,
  currentWeek: number,
  weekStartDate: string,
  weekEndDate: string,
): Promise<ScheduledProgramDayMatch[]> => {
  try {
    const scheduledDays = await getProgramDaysByScheduledDateRange(
      db,
      programId,
      weekStartDate,
      weekEndDate,
    );

    if (Array.isArray(scheduledDays) && scheduledDays.length > 0) {
      const directMatches = new Map<string, ScheduledProgramDayMatch>();

      for (const scheduledDay of scheduledDays) {
        if (!scheduledDay || !scheduledDay.id) {
          continue;
        }

        const { weekNumber, weekPhase, ...day } = scheduledDay;
        const scheduledDate = day.scheduledDate;

        if (scheduledDate && (scheduledDate < weekStartDate || scheduledDate > weekEndDate)) {
          continue;
        }

        if (directMatches.has(day.id)) {
          continue;
        }

        const match: ScheduledProgramDayMatch = {
          day,
          weekNumber: Number.isFinite(weekNumber) ? weekNumber : currentWeek,
        };

        if (weekPhase) {
          match.weekPhase = weekPhase;
        }

        directMatches.set(day.id, match);
      }

      if (directMatches.size > 0) {
        return Array.from(directMatches.values());
      }
    }
  } catch {
    // Fall through to the legacy week-by-week fallback below.
  }

  const matches = new Map<string, ScheduledProgramDayMatch>();

  const collectWeek = async (weekNumber: number): Promise<void> => {
    if (!Number.isFinite(weekNumber) || weekNumber < 1) {
      return;
    }

    let weekDays: ProgramDay[] = [];

    try {
      weekDays = await getProgramDaysForWeek(db, programId, weekNumber);
    } catch {
      return;
    }

    for (const day of weekDays) {
      const scheduledDate = day.scheduledDate;
      if (!scheduledDate) {
        continue;
      }
      if (scheduledDate < weekStartDate || scheduledDate > weekEndDate) {
        continue;
      }
      if (!matches.has(day.id)) {
        matches.set(day.id, { day, weekNumber });
      }
    }
  };

  await collectWeek(currentWeek);

  const coveredDates = new Set<string>();
  for (const match of matches.values()) {
    if (match.day.scheduledDate) {
      coveredDates.add(match.day.scheduledDate);
    }
  }

  const startCovered = coveredDates.has(weekStartDate);
  const endCovered = coveredDates.has(weekEndDate);

  if (!startCovered || !endCovered) {
    await Promise.all([
      collectWeek(currentWeek - 1),
      collectWeek(currentWeek + 1),
    ]);
  }

  return Array.from(matches.values());
};

export const loadWeeklyTrainingNutritionContext = async (
  db: PowerLogDatabase,
  referenceDate: string,
  profile: Profile | null,
  nutritionEntries?: NutritionEntry[],
): Promise<WeeklyTrainingNutritionContext> => {
  const { weekStartDate, weekEndDate, weekDates } = getNutritionWeekDateRange(referenceDate);

  const [cycle, workouts, restDayDates] = await Promise.all([
    safeGetCurrentCycle(db),
    safeGetWorkoutsByDateRange(db, weekStartDate, weekEndDate),
    safeGetAllRestDayDates(db),
  ]);

  const sessionsByDate = new Map<string, WorkoutSession[]>();
  for (const session of workouts) {
    const bucket = sessionsByDate.get(session.date);
    if (bucket) {
      bucket.push(session);
    } else {
      sessionsByDate.set(session.date, [session]);
    }
  }

  const programDayByDate = new Map<string, ScheduledProgramDayMatch>();
  const phaseByWeekNumber = new Map<number, CyclePhase>();

  if (cycle) {
    const [matches, programWeeks] = await Promise.all([
      loadScheduledProgramDaysForRange(db, cycle.programId, cycle.currentWeek, weekStartDate, weekEndDate),
      safeGetProgramWeeks(db, cycle.programId),
    ]);

    for (const match of matches) {
      const scheduledDate = match.day.scheduledDate;
      if (scheduledDate && !programDayByDate.has(scheduledDate)) {
        programDayByDate.set(scheduledDate, match);
      }
    }

    for (const week of programWeeks) {
      phaseByWeekNumber.set(week.weekNumber, week.phase);
    }
  }

  const plannedMetricsByProgramDayId = new Map<string, PlannedExerciseMetrics>();

  await Promise.all(
    Array.from(programDayByDate.values()).map(async (match) => {
      try {
        const plannedExercises = await getPlannedExercises(db, match.day.id);
        const totalSets = plannedExercises.reduce(
          (sum, exercise) => sum + (exercise.targetSets ?? 0),
          0,
        );

        let rpeSum = 0;
        let rpeCount = 0;
        let percentSum = 0;
        let percentCount = 0;

        for (const exercise of plannedExercises) {
          const targetRpe = exercise.targetRpe;
          if (isPositiveFiniteNumber(targetRpe)) {
            rpeSum += targetRpe;
            rpeCount += 1;
          }

          const targetPercent = exercise.targetPercent;
          if (isPositiveFiniteNumber(targetPercent)) {
            percentSum += targetPercent <= 1 ? targetPercent * 100 : targetPercent;
            percentCount += 1;
          }
        }

        const metrics: PlannedExerciseMetrics = { totalSets };

        if (rpeCount > 0) {
          metrics.avgPlannedRpe = Math.round((rpeSum / rpeCount) * 10) / 10;
        }

        if (percentCount > 0) {
          metrics.avgTargetPercent = Math.round(percentSum / percentCount);
        }

        plannedMetricsByProgramDayId.set(match.day.id, metrics);
      } catch {
        // Optional sub-query failure: degrade gracefully.
      }
    }),
  );

  const overrideByDate = new Map<string, NutritionDayType>();
  if (nutritionEntries) {
    for (const entry of nutritionEntries) {
      if (entry.date && entry.dayTypeOverride) {
        overrideByDate.set(entry.date, entry.dayTypeOverride);
      }
    }
  }

  const cyclePhase = cycle?.currentPhase;

  const dayInputs: ClassifyTrainingDayInput[] = weekDates.map((date) => {
    const match = programDayByDate.get(date);
    const weekPhase = match
      ? match.weekPhase ?? phaseByWeekNumber.get(match.weekNumber)
      : undefined;
    const isDeloadPhase =
      weekPhase === 'deload' ||
      (cycle != null && cycle.currentPhase === 'deload' && match?.weekNumber === cycle.currentWeek);
    const metrics = match ? plannedMetricsByProgramDayId.get(match.day.id) : undefined;

    return {
      date,
      hasExplicitRestDay: restDayDates.has(date),
      scheduledProgramDay: match?.day ?? null,
      plannedWorkingSets: metrics?.totalSets,
      sessionsOnDate: sessionsByDate.get(date) ?? [],
      isDeloadPhase,
      manualOverride: overrideByDate.get(date),
      avgPlannedRpe: metrics?.avgPlannedRpe,
      avgTargetPercent: metrics?.avgTargetPercent,
      cyclePhase: weekPhase ?? cyclePhase,
      referenceDate,
    };
  });

  return buildWeeklyTrainingNutritionContext(
    referenceDate,
    dayInputs,
    profile?.preferredTrainingDaysPerWeek ?? DEFAULT_TRAINING_DAYS_PER_WEEK,
  );
};
