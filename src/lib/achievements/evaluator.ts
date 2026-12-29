import { calculateDots } from '@/src/lib/strengthScore';
import { formatLocalDate, getWeekStart, parseLocalDate } from '@/src/lib/date';
import { ACHIEVEMENT_CATALOG } from './catalog';
import type {
  AchievementDefinition,
  AchievementEvaluationResult,
  AchievementFacts,
  AchievementLiftKey,
  BodyweightSnapshot,
  DatedMetricEvent,
  EvaluatedAchievement,
  WeeklySessionBucket,
} from './types';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

export const MIN_SESSIONS_PER_QUALIFYING_WEEK = 2;

const LIFT_KEYS: readonly AchievementLiftKey[] = ['squat', 'bench', 'deadlift'];

/** Hard stop so a corrupt timestamp can never spin the weekly walk forever. */
const MAX_WEEK_ITERATIONS = 1040; // ~20 years of weeks

const MS_PER_DAY = 86_400_000;

/* ------------------------------------------------------------------ */
/* Small numeric / date helpers                                        */
/* ------------------------------------------------------------------ */

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

const clamp01 = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
};

const finiteOrZero = (value: number): number => (Number.isFinite(value) ? value : 0);

const toNonNegativeNumber = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return value;
};

const isValidLocalDate = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  try {
    parseLocalDate(value);
    return true;
  } catch {
    return false;
  }
};

const compareDates = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const addDaysLocal = (date: Date, days: number): Date => {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  next.setHours(0, 0, 0, 0);
  return next;
};

const resolveReferenceDate = (referenceDate?: string): Date => {
  if (isValidLocalDate(referenceDate)) return parseLocalDate(referenceDate);
  return new Date();
};

/* ------------------------------------------------------------------ */
/* Event normalization                                                 */
/* ------------------------------------------------------------------ */

/** Copy + validate + sort ascending by date. Never mutates the input. */
const normalizeDatedEvents = (
  events?: readonly DatedMetricEvent[] | null,
): DatedMetricEvent[] => {
  if (!events || !Array.isArray(events)) return [];

  const normalized: DatedMetricEvent[] = [];
  for (const event of events) {
    if (!event) continue;
    if (!isValidLocalDate(event.date)) continue;
    if (typeof event.value !== 'number' || !Number.isFinite(event.value) || event.value <= 0) continue;
    normalized.push({ date: event.date, value: event.value });
  }

  normalized.sort((a, b) => compareDates(a.date, b.date));
  return normalized;
};

/** Max value recorded per calendar date. */
const toDateMaxMap = (events: DatedMetricEvent[]): Map<string, number> => {
  const map = new Map<string, number>();
  for (const event of events) {
    const existing = map.get(event.date);
    if (existing === undefined || event.value > existing) {
      map.set(event.date, event.value);
    }
  }
  return map;
};

/* ------------------------------------------------------------------ */
/* Weekly rhythm                                                       */
/* ------------------------------------------------------------------ */

interface MergedWeeklyBucket {
  weekStart: string;
  completedSessions: number;
  restDays: number;
  lastSessionDate: string | null;
}

export function computeWeeklyRhythmStats(
  buckets: WeeklySessionBucket[],
  referenceDate?: string,
): {
  currentWeeklyStreak: number;
  bestWeeklyStreak: number;
  streakMilestones: Map<number, string>;
} {
  const source = Array.isArray(buckets) ? buckets : [];

  // Sort valid buckets ascending by weekStart and merge duplicate weeks.
  const merged = new Map<string, MergedWeeklyBucket>();

  for (const bucket of source) {
    if (!bucket) continue;
    if (!isValidLocalDate(bucket.weekStart)) continue;

    const completedSessions = toNonNegativeNumber(bucket.completedSessions);
    const restDays = toNonNegativeNumber(bucket.restDays);
    const lastSessionDate = isValidLocalDate(bucket.lastSessionDate) ? bucket.lastSessionDate : null;

    const existing = merged.get(bucket.weekStart);
    if (existing) {
      existing.completedSessions += completedSessions;
      existing.restDays += restDays;
      if (
        lastSessionDate !== null &&
        (existing.lastSessionDate === null || lastSessionDate > existing.lastSessionDate)
      ) {
        existing.lastSessionDate = lastSessionDate;
      }
    } else {
      merged.set(bucket.weekStart, {
        weekStart: bucket.weekStart,
        completedSessions,
        restDays,
        lastSessionDate,
      });
    }
  }

  const mergedWeeks = Array.from(merged.values()).sort((a, b) => compareDates(a.weekStart, b.weekStart));

  if (mergedWeeks.length === 0) {
    return { currentWeeklyStreak: 0, bestWeeklyStreak: 0, streakMilestones: new Map() };
  }

  const reference = resolveReferenceDate(referenceDate);
  const refWeekStart = formatLocalDate(getWeekStart(reference));

  // Ignore future-dated buckets (e.g. pre-planned rest days after refWeekStart)
  // so they can never pollute bestWeeklyStreak or zero out currentWeeklyStreak.
  const pastOrCurrentWeeks = mergedWeeks.filter((bucket) => bucket.weekStart <= refWeekStart);
  if (pastOrCurrentWeeks.length === 0) {
    return { currentWeeklyStreak: 0, bestWeeklyStreak: 0, streakMilestones: new Map() };
  }

  const endWeekStart = refWeekStart;
  const endDate = parseLocalDate(endWeekStart);
  let cursor = parseLocalDate(pastOrCurrentWeeks[0].weekStart);

  // Guard against absurd spans: slide the window forward instead of spinning.
  const spanDays = Math.round((endDate.getTime() - cursor.getTime()) / MS_PER_DAY);
  const spanWeeks = Math.floor(spanDays / 7);
  if (spanWeeks > MAX_WEEK_ITERATIONS - 1) {
    cursor = addDaysLocal(endDate, -7 * (MAX_WEEK_ITERATIONS - 1));
  }

  let runningStreak = 0;
  let bestWeeklyStreak = 0;
  const streakMilestones = new Map<number, string>();

  for (let iteration = 0; iteration < MAX_WEEK_ITERATIONS; iteration += 1) {
    const week = formatLocalDate(cursor);
    if (week > endWeekStart) break;

    const bucket = merged.get(week);
    const sessions = bucket?.completedSessions ?? 0;
    const restDays = bucket?.restDays ?? 0;

    if (sessions >= MIN_SESSIONS_PER_QUALIFYING_WEEK) {
      runningStreak += 1;
      if (runningStreak > bestWeeklyStreak) bestWeeklyStreak = runningStreak;

      if (!streakMilestones.has(runningStreak)) {
        streakMilestones.set(
          runningStreak,
          bucket?.lastSessionDate ?? formatLocalDate(addDaysLocal(cursor, 6)),
        );
      }
    } else if (restDays >= 2 || (sessions === 1 && restDays >= 1)) {
      // Protected recovery week: the streak is preserved (not incremented, not reset).
    } else if (week === refWeekStart) {
      // Current week is still in progress - do not break an active streak yet.
    } else {
      runningStreak = 0;
    }

    cursor = addDaysLocal(cursor, 7);
  }

  return {
    currentWeeklyStreak: runningStreak,
    bestWeeklyStreak,
    streakMilestones,
  };
}

/* ------------------------------------------------------------------ */
/* Evaluation                                                          */
/* ------------------------------------------------------------------ */

interface EvaluatedOutcome {
  unlocked: boolean;
  currentValue: number;
  progress: number;
  achievedDate: string | null;
  missingRequirement?: 'bodyweight';
}

interface SbdTimelinePoint {
  date: string;
  total: number;
  allThree: boolean;
}

interface RatioPoint {
  date: string;
  ratio: number;
}

interface DotsPoint {
  date: string;
  dots: number;
}

interface CumulativeTonnagePoint {
  date: string;
  cumulativeKg: number;
}

export function evaluateAchievements(
  facts: AchievementFacts,
  options?: { catalog?: readonly AchievementDefinition[]; referenceDate?: string },
): AchievementEvaluationResult {
  const catalog = options?.catalog ?? ACHIEVEMENT_CATALOG;
  const referenceDate = options?.referenceDate;
  const athleteSex = facts.athleteSex ?? 'male';

  /* ---------------------------------------------------------------- */
  /* a) Plate Club: raw actual weights per lift                        */
  /* ---------------------------------------------------------------- */
  const actualWeightEvents: Record<AchievementLiftKey, DatedMetricEvent[]> = {
    squat: normalizeDatedEvents(facts.liftActualWeights?.squat),
    bench: normalizeDatedEvents(facts.liftActualWeights?.bench),
    deadlift: normalizeDatedEvents(facts.liftActualWeights?.deadlift),
  };

  const maxActualWeight: Record<AchievementLiftKey, number> = { squat: 0, bench: 0, deadlift: 0 };
  for (const lift of LIFT_KEYS) {
    let max = 0;
    for (const event of actualWeightEvents[lift]) {
      if (event.value > max) max = event.value;
    }
    maxActualWeight[lift] = max;
  }

  /* ---------------------------------------------------------------- */
  /* b) SBD total timeline                                             */
  /* ---------------------------------------------------------------- */
  const reliableE1rmEvents: Record<AchievementLiftKey, DatedMetricEvent[]> = {
    squat: normalizeDatedEvents(facts.liftReliableE1rms?.squat),
    bench: normalizeDatedEvents(facts.liftReliableE1rms?.bench),
    deadlift: normalizeDatedEvents(facts.liftReliableE1rms?.deadlift),
  };

  const e1rmMaxByDate: Record<AchievementLiftKey, Map<string, number>> = {
    squat: toDateMaxMap(reliableE1rmEvents.squat),
    bench: toDateMaxMap(reliableE1rmEvents.bench),
    deadlift: toDateMaxMap(reliableE1rmEvents.deadlift),
  };

  const allE1rmDates = Array.from(
    new Set<string>([
      ...e1rmMaxByDate.squat.keys(),
      ...e1rmMaxByDate.bench.keys(),
      ...e1rmMaxByDate.deadlift.keys(),
    ]),
  ).sort(compareDates);

  const runningBest: Record<AchievementLiftKey, number> = { squat: 0, bench: 0, deadlift: 0 };
  const sbdTimeline: SbdTimelinePoint[] = [];
  let peakSbdTotalKg = 0;
  let bestPartialSbdSumKg = 0;

  for (const date of allE1rmDates) {
    for (const lift of LIFT_KEYS) {
      const maxOnDate = e1rmMaxByDate[lift].get(date);
      if (maxOnDate !== undefined && maxOnDate > runningBest[lift]) {
        runningBest[lift] = maxOnDate;
      }
    }

    const allThree = runningBest.squat > 0 && runningBest.bench > 0 && runningBest.deadlift > 0;
    const runningSum = round1(runningBest.squat + runningBest.bench + runningBest.deadlift);

    sbdTimeline.push({ date, total: runningSum, allThree });

    if (allThree && runningSum > peakSbdTotalKg) peakSbdTotalKg = runningSum;
    bestPartialSbdSumKg = runningSum;
  }

  const missingSbdLifts = LIFT_KEYS.filter((lift) => runningBest[lift] <= 0);
  const hasAllThreeLifts = missingSbdLifts.length === 0;

  /* ---------------------------------------------------------------- */
  /* c) Bodyweight lookup                                              */
  /* ---------------------------------------------------------------- */
  const sortedBw: BodyweightSnapshot[] = (Array.isArray(facts.bodyweightHistory)
    ? facts.bodyweightHistory
    : []
  )
    .filter(
      (entry): entry is BodyweightSnapshot =>
        !!entry &&
        isValidLocalDate(entry.date) &&
        typeof entry.bodyweight === 'number' &&
        Number.isFinite(entry.bodyweight) &&
        entry.bodyweight > 0,
    )
    .map((entry) => ({ date: entry.date, bodyweight: entry.bodyweight }))
    .sort((a, b) => compareDates(a.date, b.date));

  const resolveBodyweightForDate = (date: string): number | null => {
    if (sortedBw.length === 0) return null;

    let low = 0;
    let high = sortedBw.length - 1;
    let matchIndex = -1;

    while (low <= high) {
      const mid = (low + high) >> 1;
      if (sortedBw[mid].date <= date) {
        matchIndex = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (matchIndex >= 0) return sortedBw[matchIndex].bodyweight;

    // No entry at or before the date: fall back to the earliest recorded bodyweight.
    return sortedBw[0].bodyweight;
  };

  /* ---------------------------------------------------------------- */
  /* d) Relative strength timeline                                     */
  /* ---------------------------------------------------------------- */
  const buildRatioPoints = (lift: AchievementLiftKey): RatioPoint[] => {
    if (sortedBw.length === 0) return [];

    const liftEvents = reliableE1rmEvents[lift];
    if (liftEvents.length === 0) return [];

    const dates = new Set<string>();
    for (const event of liftEvents) dates.add(event.date);
    for (const entry of sortedBw) dates.add(entry.date);

    const e1rmByDate = e1rmMaxByDate[lift];
    const points: RatioPoint[] = [];
    let runningBestE1rm = 0;

    for (const date of Array.from(dates).sort(compareDates)) {
      const maxOnDate = e1rmByDate.get(date);
      if (maxOnDate !== undefined && maxOnDate > runningBestE1rm) {
        runningBestE1rm = maxOnDate;
      }
      if (runningBestE1rm <= 0) continue;

      const bw = resolveBodyweightForDate(date);
      if (bw === null || bw <= 0) continue;

      points.push({ date, ratio: round2(runningBestE1rm / bw) });
    }

    return points;
  };

  const relativeStrengthPoints: Record<AchievementLiftKey, RatioPoint[]> = {
    squat: buildRatioPoints('squat'),
    bench: buildRatioPoints('bench'),
    deadlift: buildRatioPoints('deadlift'),
  };

  const bestRatioByLift: Record<AchievementLiftKey, number> = { squat: 0, bench: 0, deadlift: 0 };
  for (const lift of LIFT_KEYS) {
    let best = 0;
    for (const point of relativeStrengthPoints[lift]) {
      if (point.ratio > best) best = point.ratio;
    }
    bestRatioByLift[lift] = best;
  }

  /* ---------------------------------------------------------------- */
  /* e) DOTS timeline                                                  */
  /* ---------------------------------------------------------------- */
  const dotsPoints: DotsPoint[] = [];
  let peakDots = 0;

  if (sortedBw.length > 0 && hasAllThreeLifts) {
    const allThreeByDate = new Map<string, number>();
    for (const point of sbdTimeline) {
      if (point.allThree) allThreeByDate.set(point.date, point.total);
    }

    const dates = new Set<string>();
    for (const date of allThreeByDate.keys()) dates.add(date);
    for (const entry of sortedBw) dates.add(entry.date);

    let runningTotal = 0;

    for (const date of Array.from(dates).sort(compareDates)) {
      const totalOnDate = allThreeByDate.get(date);
      if (totalOnDate !== undefined) runningTotal = totalOnDate;
      if (runningTotal <= 0) continue;

      const bw = resolveBodyweightForDate(date);
      if (bw === null || bw <= 0) continue;

      const dots = calculateDots(runningTotal, bw, athleteSex);
      dotsPoints.push({ date, dots });
      if (dots > peakDots) peakDots = dots;
    }
  }

  /* ---------------------------------------------------------------- */
  /* f) Completed sessions                                             */
  /* ---------------------------------------------------------------- */
  const sortedSessionDates = (Array.isArray(facts.completedSessionDates)
    ? facts.completedSessionDates
    : []
  )
    .filter((date) => isValidLocalDate(date))
    .slice()
    .sort(compareDates);

  const totalCompletedSessions = sortedSessionDates.length;

  /* ---------------------------------------------------------------- */
  /* g) Tonnage                                                        */
  /* ---------------------------------------------------------------- */
  const tonnageEvents = normalizeDatedEvents(facts.sessionTonnageEvents);
  const tonnageTimeline: CumulativeTonnagePoint[] = [];
  let cumulativeKg = 0;

  for (const event of tonnageEvents) {
    cumulativeKg += event.value;
    tonnageTimeline.push({ date: event.date, cumulativeKg });
  }

  const totalTonnageKg = Math.round(cumulativeKg);
  const currentTonnageInTonnes = round1(cumulativeKg / 1000);

  /* ---------------------------------------------------------------- */
  /* h) Weekly consistency                                             */
  /* ---------------------------------------------------------------- */
  const weeklyStats = computeWeeklyRhythmStats(
    Array.isArray(facts.weeklyBuckets) ? facts.weeklyBuckets : [],
    referenceDate,
  );

  const resolveStreakAchievedDate = (minStreak: number): string | null => {
    let earliest: string | null = null;
    weeklyStats.streakMilestones.forEach((date, streak) => {
      if (streak >= minStreak && (earliest === null || date < earliest)) {
        earliest = date;
      }
    });
    return earliest;
  };

  /* ---------------------------------------------------------------- */
  /* Per-definition evaluation                                         */
  /* ---------------------------------------------------------------- */

  const buildOutcome = (
    unlocked: boolean,
    currentValue: number,
    progress: number,
    achievedDate: string | null,
    missingRequirement?: 'bodyweight',
  ): EvaluatedOutcome => ({
    unlocked,
    currentValue: finiteOrZero(currentValue),
    progress: unlocked ? 1 : clamp01(progress),
    achievedDate: unlocked ? achievedDate : null,
    missingRequirement: unlocked ? undefined : missingRequirement,
  });

  const computeOutcome = (definition: AchievementDefinition): EvaluatedOutcome => {
    const rawTarget = definition.target;
    const target =
      typeof rawTarget === 'number' && Number.isFinite(rawTarget) && rawTarget > 0 ? rawTarget : 0;

    if (target <= 0) {
      return buildOutcome(false, 0, 0, null);
    }

    switch (definition.group) {
      case 'plate_club': {
        const lift = definition.liftKey;
        if (!lift) return buildOutcome(false, 0, 0, null);

        const events = actualWeightEvents[lift] ?? [];
        const currentValue = maxActualWeight[lift] ?? 0;
        const hit = events.find((event) => event.value >= target);

        if (hit) return buildOutcome(true, currentValue, 1, hit.date);
        return buildOutcome(false, currentValue, currentValue / target, null);
      }

      case 'sbd_total': {
        const hit = sbdTimeline.find((point) => point.allThree && point.total >= target);
        const unlocked = hasAllThreeLifts && hit !== undefined;

        const currentValue = hasAllThreeLifts ? peakSbdTotalKg : bestPartialSbdSumKg;
        const progress = hasAllThreeLifts
          ? peakSbdTotalKg / target
          : Math.min(0.95, bestPartialSbdSumKg / target);

        return buildOutcome(unlocked, currentValue, progress, hit?.date ?? null);
      }

      case 'relative_strength': {
        const lift = definition.liftKey;
        if (!lift) return buildOutcome(false, 0, 0, null);

        if (sortedBw.length === 0) {
          return buildOutcome(false, 0, 0, null, 'bodyweight');
        }

        const points = relativeStrengthPoints[lift];
        if (points.length === 0) {
          return buildOutcome(false, 0, 0, null);
        }

        const bestRatio = bestRatioByLift[lift] ?? 0;
        const hit = points.find((point) => point.ratio >= target);

        if (hit) return buildOutcome(true, bestRatio, 1, hit.date);
        return buildOutcome(false, bestRatio, bestRatio / target, null);
      }

      case 'dots_tier': {
        if (sortedBw.length === 0) {
          return buildOutcome(false, 0, 0, null, 'bodyweight');
        }

        if (dotsPoints.length === 0) {
          return buildOutcome(false, 0, 0, null);
        }

        const hit = dotsPoints.find((point) => point.dots >= target);

        if (hit) return buildOutcome(true, peakDots, 1, hit.date);
        return buildOutcome(false, peakDots, peakDots / target, null);
      }

      case 'sessions': {
        const requiredSessions = Math.max(1, Math.round(target));
        const unlocked = totalCompletedSessions >= requiredSessions;
        const achievedDate = unlocked ? sortedSessionDates[requiredSessions - 1] ?? null : null;

        return buildOutcome(
          unlocked,
          totalCompletedSessions,
          totalCompletedSessions / requiredSessions,
          achievedDate,
        );
      }

      case 'tonnage': {
        const thresholdKg = target * 1000;
        const hit = tonnageTimeline.find((point) => point.cumulativeKg >= thresholdKg);

        if (hit) {
          return buildOutcome(true, currentTonnageInTonnes, 1, hit.date);
        }

        return buildOutcome(
          false,
          currentTonnageInTonnes,
          thresholdKg > 0 ? cumulativeKg / thresholdKg : 0,
          null,
        );
      }

      case 'consistency': {
        const requiredStreak = Math.max(1, Math.round(target));
        const unlocked = weeklyStats.bestWeeklyStreak >= requiredStreak;
        const achievedDate = unlocked ? resolveStreakAchievedDate(requiredStreak) : null;

        return buildOutcome(
          unlocked,
          weeklyStats.bestWeeklyStreak,
          weeklyStats.bestWeeklyStreak / requiredStreak,
          achievedDate,
        );
      }

      default:
        return buildOutcome(false, 0, 0, null);
    }
  };

  const achievements: EvaluatedAchievement[] = Array.from(catalog).map((definition) => {
    const outcome = computeOutcome(definition);
    return {
      definition,
      unlocked: outcome.unlocked,
      currentValue: round2(outcome.currentValue),
      targetValue: definition.target,
      progress: outcome.progress,
      achievedDate: outcome.achievedDate,
      ...(outcome.missingRequirement ? { missingRequirement: outcome.missingRequirement } : {}),
    };
  });

  /* ---------------------------------------------------------------- */
  /* Summary                                                           */
  /* ---------------------------------------------------------------- */
  const totalCount = achievements.length;
  const unlockedAchievements = achievements.filter((item) => item.unlocked);
  const unlockedCount = unlockedAchievements.length;
  const completionRatio = totalCount > 0 ? unlockedCount / totalCount : 0;

  const byCategory = {
    strength: { unlocked: 0, total: 0 },
    discipline: { unlocked: 0, total: 0 },
  };

  for (const item of achievements) {
    const bucket =
      item.definition.category === 'discipline' ? byCategory.discipline : byCategory.strength;
    bucket.total += 1;
    if (item.unlocked) bucket.unlocked += 1;
  }

  // Next milestones: one lowest-tier locked milestone per (group, liftKey) ladder.
  const lockedByLadder = new Map<string, EvaluatedAchievement>();
  for (const item of achievements) {
    if (item.unlocked) continue;

    const ladderKey = `${item.definition.group}::${item.definition.liftKey ?? ''}`;
    const existing = lockedByLadder.get(ladderKey);

    if (
      !existing ||
      item.definition.tier < existing.definition.tier ||
      (item.definition.tier === existing.definition.tier && item.progress > existing.progress)
    ) {
      lockedByLadder.set(ladderKey, item);
    }
  }

  let milestoneCandidates = Array.from(lockedByLadder.values());
  const resolvedCandidates = milestoneCandidates.filter((item) => !item.missingRequirement);
  if (resolvedCandidates.length > 0) milestoneCandidates = resolvedCandidates;

  milestoneCandidates.sort((a, b) => {
    if (b.progress !== a.progress) return b.progress - a.progress;
    if (a.definition.tier !== b.definition.tier) return a.definition.tier - b.definition.tier;
    return a.definition.id < b.definition.id ? -1 : a.definition.id > b.definition.id ? 1 : 0;
  });

  const nextMilestones = milestoneCandidates.slice(0, 3);

  const recentUnlocked = unlockedAchievements.slice().sort((a, b) => {
    if (a.achievedDate !== b.achievedDate) {
      if (!a.achievedDate) return 1;
      if (!b.achievedDate) return -1;
      return a.achievedDate < b.achievedDate ? 1 : -1;
    }
    if (b.definition.tier !== a.definition.tier) return b.definition.tier - a.definition.tier;
    return a.definition.id < b.definition.id ? -1 : a.definition.id > b.definition.id ? 1 : 0;
  });

  return {
    achievements,
    summary: {
      totalCount,
      unlockedCount,
      completionRatio,
      byCategory,
      currentWeeklyStreak: weeklyStats.currentWeeklyStreak,
      bestWeeklyStreak: weeklyStats.bestWeeklyStreak,
      totalTonnageKg,
      totalCompletedSessions,
      peakSbdTotalKg: round1(peakSbdTotalKg),
      peakDots,
      nextMilestones,
      recentUnlocked: recentUnlocked.slice(0, 5),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Diffing                                                             */
/* ------------------------------------------------------------------ */

export function diffNewlyUnlockedAchievements(
  before: AchievementEvaluationResult,
  after: AchievementEvaluationResult,
): EvaluatedAchievement[] {
  const previouslyUnlocked = new Set<string>();

  for (const item of before?.achievements ?? []) {
    if (item?.unlocked) previouslyUnlocked.add(item.definition.id);
  }

  const newlyUnlocked = (after?.achievements ?? []).filter(
    (item) => item?.unlocked === true && !previouslyUnlocked.has(item.definition.id),
  );

  return newlyUnlocked.slice().sort((a, b) => {
    if (a.definition.category !== b.definition.category) {
      return a.definition.category === 'strength' ? -1 : 1;
    }
    if (b.definition.tier !== a.definition.tier) return b.definition.tier - a.definition.tier;
    return a.definition.id < b.definition.id ? -1 : a.definition.id > b.definition.id ? 1 : 0;
  });
}

/* ------------------------------------------------------------------ */
/* Empty facts factory                                                 */
/* ------------------------------------------------------------------ */

export function createEmptyAchievementFacts(
  athleteSex: 'male' | 'female' = 'male',
): AchievementFacts {
  return {
    athleteSex,
    liftActualWeights: { squat: [], bench: [], deadlift: [] },
    liftReliableE1rms: { squat: [], bench: [], deadlift: [] },
    bodyweightHistory: [],
    completedSessionDates: [],
    sessionTonnageEvents: [],
    weeklyBuckets: [],
  };
}
