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
import { formatLocalDate, getWeekStart, parseLocalDate } from '@/src/lib/date';
import {
  getAllRestDayDates,
  getCurrentCycle,
  getPlannedExercises,
  getProgramDaysByScheduledDateRange,
  getProgramDaysForWeek,
  getProgramWeeks,
} from '@/src/repositories/programRepository';
import { getWorkoutsByDateRange } from '@/src/repositories/workoutRepository';

const DEFAULT_TRAINING_DAYS_PER_WEEK = 4;

const HEAVY_LOWER_OR_COMPOUND_PATTERN =
  /squat|deadlift|leg|lower|hinge|posterior|full\s*body|深蹲|硬拉|下肢|腿|臀腿|全身/i;

const HEAVY_PLANNED_WORKING_SETS_THRESHOLD = 18;
const HEAVY_COMPLETED_VOLUME_THRESHOLD = 12000;

const clamp = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
};

export type TrainingDayClassificationReason =
  | 'manual_override'
  | 'explicit_rest_day'
  | 'completed_heavy_workout'
  | 'completed_workout'
  | 'active_workout'
  | 'scheduled_heavy_day'
  | 'scheduled_training_day'
  | 'deload_phase'
  | 'missed_scheduled_workout'
  | 'no_training_scheduled';

export interface DailyTrainingNutritionContext {
  date: string;
  autoDayType: NutritionDayType;
  effectiveDayType: NutritionDayType;
  hasExplicitRestDay: boolean;
  hasScheduledProgramDay: boolean;
  hasCompletedWorkout: boolean;
  hasActiveWorkout: boolean;
  isDeloadPhase: boolean;
  programDayTitle?: string;
  plannedWorkingSets?: number;
  completedVolume?: number;
  completedDurationSeconds?: number;
  isLowerOrHeavyCompoundDay: boolean;
  reasonCode: TrainingDayClassificationReason;
  estimatedDurationMinutes?: number;
  avgPlannedRpe?: number;
  avgTargetPercent?: number;
  cyclePhase?: CyclePhase;
}

export interface WeeklyTrainingNutritionContext {
  weekStartDate: string;
  weekEndDate: string;
  days: Record<string, DailyTrainingNutritionContext>;
  plannedTrainingDaysCount: number;
  plannedRestDaysCount: number;
  isDeloadWeek: boolean;
  cyclePhase?: CyclePhase;
  hasActiveProgramSchedule?: boolean;
}

export interface ClassifyTrainingDayInput {
  date: string;
  hasExplicitRestDay: boolean;
  scheduledProgramDay?: Pick<ProgramDay, 'title' | 'mainFocus' | 'estimatedDuration'> | null;
  plannedWorkingSets?: number;
  sessionsOnDate?: WorkoutSession[];
  isDeloadPhase?: boolean;
  manualOverride?: NutritionDayType;
  avgPlannedRpe?: number;
  avgTargetPercent?: number;
  cyclePhase?: CyclePhase;
  referenceDate?: string;
}

export interface ScheduledProgramDayMatch {
  day: ProgramDay;
  weekNumber: number;
  weekPhase?: CyclePhase;
}

interface PlannedExerciseMetrics {
  totalSets: number;
  avgPlannedRpe?: number;
  avgTargetPercent?: number;
}

/**
 * Detects whether a label/description points at a heavy lower body or
 * big-compound session (squat / deadlift / leg day / full body, etc.).
 */
export const isHeavyLowerOrCompoundLabel = (
  title?: string | null,
  mainFocus?: string | null,
): boolean => {
  const labels = [title, mainFocus];

  for (const label of labels) {
    if (typeof label === 'string' && label.trim().length > 0 && HEAVY_LOWER_OR_COMPOUND_PATTERN.test(label)) {
      return true;
    }
  }

  return false;
};

const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const classifyTrainingDay = (input: ClassifyTrainingDayInput): DailyTrainingNutritionContext => {
  const {
    date,
    hasExplicitRestDay,
    scheduledProgramDay = null,
    plannedWorkingSets,
    sessionsOnDate,
    isDeloadPhase = false,
    manualOverride,
    avgPlannedRpe,
    avgTargetPercent,
    cyclePhase,
    referenceDate,
  } = input;

  const sessions = sessionsOnDate ?? [];

  const completedSessions = sessions.filter((session) => {
    if (session.endedAt == null) {
      return false;
    }
    const durationSeconds = session.durationSeconds ?? 0;
    const totalVolume = session.totalVolume ?? 0;
    return durationSeconds > 0 || totalVolume > 0;
  });

  const hasCompletedWorkout = completedSessions.length > 0;
  const hasActiveWorkout = sessions.some((session) => session.endedAt == null);

  const completedVolume = completedSessions.reduce(
    (total, session) => total + (session.totalVolume ?? 0),
    0,
  );

  const completedDurationSeconds = completedSessions.reduce(
    (total, session) => total + (session.durationSeconds ?? 0),
    0,
  );

  const hasScheduledProgramDay = scheduledProgramDay != null;

  const isPastDate =
    typeof referenceDate === 'string' && referenceDate.length > 0 && date < referenceDate;

  const rawEstimatedDuration = scheduledProgramDay?.estimatedDuration;
  const estimatedDurationMinutes = isPositiveFiniteNumber(rawEstimatedDuration)
    ? rawEstimatedDuration
    : undefined;

  const isLowerOrHeavyCompoundDay =
    isHeavyLowerOrCompoundLabel(scheduledProgramDay?.title, scheduledProgramDay?.mainFocus) ||
    (plannedWorkingSets ?? 0) >= HEAVY_PLANNED_WORKING_SETS_THRESHOLD ||
    completedVolume >= HEAVY_COMPLETED_VOLUME_THRESHOLD;

  let autoDayType: NutritionDayType;
  let reasonCode: TrainingDayClassificationReason;

  if (hasCompletedWorkout && isLowerOrHeavyCompoundDay) {
    autoDayType = 'heavy';
    reasonCode = 'completed_heavy_workout';
  } else if (hasCompletedWorkout) {
    autoDayType = 'training';
    reasonCode = 'completed_workout';
  } else if (hasActiveWorkout) {
    autoDayType = isLowerOrHeavyCompoundDay ? 'heavy' : 'training';
    reasonCode = 'active_workout';
  } else if (hasExplicitRestDay) {
    autoDayType = 'rest';
    reasonCode = 'explicit_rest_day';
  } else if (hasScheduledProgramDay && isPastDate) {
    autoDayType = 'rest';
    reasonCode = 'missed_scheduled_workout';
  } else if (hasScheduledProgramDay && isDeloadPhase) {
    autoDayType = 'training';
    reasonCode = 'deload_phase';
  } else if (hasScheduledProgramDay && isLowerOrHeavyCompoundDay) {
    autoDayType = 'heavy';
    reasonCode = 'scheduled_heavy_day';
  } else if (hasScheduledProgramDay) {
    autoDayType = 'training';
    reasonCode = 'scheduled_training_day';
  } else {
    autoDayType = 'rest';
    reasonCode = 'no_training_scheduled';
  }

  const effectiveDayType = manualOverride ?? autoDayType;

  return {
    date,
    autoDayType,
    effectiveDayType,
    hasExplicitRestDay,
    hasScheduledProgramDay,
    hasCompletedWorkout,
    hasActiveWorkout,
    isDeloadPhase,
    programDayTitle: scheduledProgramDay?.title,
    plannedWorkingSets,
    completedVolume: hasCompletedWorkout ? completedVolume : undefined,
    completedDurationSeconds: hasCompletedWorkout ? completedDurationSeconds : undefined,
    isLowerOrHeavyCompoundDay,
    reasonCode: manualOverride ? 'manual_override' : reasonCode,
    ...(estimatedDurationMinutes !== undefined ? { estimatedDurationMinutes } : {}),
    ...(avgPlannedRpe !== undefined ? { avgPlannedRpe } : {}),
    ...(avgTargetPercent !== undefined ? { avgTargetPercent } : {}),
    ...(cyclePhase !== undefined ? { cyclePhase } : {}),
  };
};

const getWeekDateRange = (
  referenceDate: string,
): { weekStartDate: string; weekEndDate: string; weekDates: string[] } => {
  const reference = parseLocalDate(referenceDate);
  const weekStart = getWeekStart(reference);

  const weekDates: string[] = [];

  for (let offset = 0; offset < 7; offset += 1) {
    const day = new Date(weekStart.getTime());
    day.setDate(day.getDate() + offset);
    weekDates.push(formatLocalDate(day));
  }

  return {
    weekStartDate: weekDates[0],
    weekEndDate: weekDates[6],
    weekDates,
  };
};

export const buildWeeklyTrainingNutritionContext = (
  referenceDate: string,
  dayInputs: ClassifyTrainingDayInput[],
  preferredTrainingDaysPerWeek: number = DEFAULT_TRAINING_DAYS_PER_WEEK,
): WeeklyTrainingNutritionContext => {
  const { weekStartDate, weekEndDate, weekDates } = getWeekDateRange(referenceDate);

  const inputByDate = new Map<string, ClassifyTrainingDayInput>();
  for (const dayInput of dayInputs ?? []) {
    if (dayInput?.date) {
      inputByDate.set(dayInput.date, dayInput);
    }
  }

  const days: Record<string, DailyTrainingNutritionContext> = {};
  let hasScheduledProgramDayInWeek = false;
  let isDeloadWeek = false;

  for (const date of weekDates) {
    const dayInput = inputByDate.get(date);
    const context = classifyTrainingDay(
      dayInput
        ? { ...dayInput, referenceDate: dayInput.referenceDate ?? referenceDate }
        : { date, hasExplicitRestDay: false, referenceDate },
    );

    if (context.hasScheduledProgramDay) {
      hasScheduledProgramDayInWeek = true;
    }
    if (context.isDeloadPhase) {
      isDeloadWeek = true;
    }

    days[date] = context;
  }

  let weeklyCyclePhase: CyclePhase | undefined;
  for (const dayInput of dayInputs ?? []) {
    if (weeklyCyclePhase === undefined && dayInput?.cyclePhase) {
      weeklyCyclePhase = dayInput.cyclePhase;
    }
  }

  const trainingDayCount = weekDates.reduce(
    (count, date) => (days[date].effectiveDayType !== 'rest' ? count + 1 : count),
    0,
  );

  const plannedTrainingDaysCount =
    trainingDayCount === 0 && !hasScheduledProgramDayInWeek
      ? clamp(preferredTrainingDaysPerWeek, 0, 7)
      : trainingDayCount;

  const plannedRestDaysCount = 7 - plannedTrainingDaysCount;

  return {
    weekStartDate,
    weekEndDate,
    days,
    plannedTrainingDaysCount,
    plannedRestDaysCount,
    isDeloadWeek,
    hasActiveProgramSchedule: hasScheduledProgramDayInWeek,
    ...(weeklyCyclePhase !== undefined ? { cyclePhase: weeklyCyclePhase } : {}),
  };
};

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
  // Primary path: query all program days whose scheduled_date falls inside the
  // requested week, regardless of how many weeks they have been rolled over.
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
  const { weekStartDate, weekEndDate, weekDates } = getWeekDateRange(referenceDate);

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
