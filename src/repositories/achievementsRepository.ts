import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import { subscribeToDatabasePersisted } from '@/src/db/persistenceEvents';
import { formatLocalDate, getWeekStart, parseLocalDate } from '@/src/lib/date';
import {
  calculateE1rmBrzycki,
  calculateE1rmRpe,
  isReliableE1rmSet,
} from '@/src/lib/e1rm';
import { getAthleteSex, type AthleteSex } from '@/src/lib/strengthScore';
import {
  diffNewlyUnlockedAchievements,
  evaluateAchievements,
  type AchievementEvaluationResult,
  type AchievementFacts,
  type AchievementLiftKey,
  type EvaluatedAchievement,
  type WeeklySessionBucket,
} from '@/src/lib/achievements';

interface Big3SetRow {
  date: string;
  lift_family: string;
  actual_weight: number;
  actual_reps: number;
  actual_rpe: number | null;
}

interface CompletedSessionRow {
  id: string;
  date: string;
  working_tonnage: number;
}

interface BodyweightRow {
  date: string;
  bodyweight: number;
}

interface RestDayRow {
  date: string;
}

type DatedMetricEventList = AchievementFacts['liftActualWeights'][AchievementLiftKey];
type BodyweightHistory = AchievementFacts['bodyweightHistory'];

/**
 * Estimates a reliable estimated-one-rep-max from a set's actual performance.
 * Returns `null` when the set does not meet the reliability criteria.
 */
function estimateReliableE1rm(
  weight: number,
  reps: number,
  rpe: number | null,
): number | null {
  if (!isReliableE1rmSet(reps, rpe)) {
    return null;
  }

  if (reps === 1) {
    return Math.round(weight * 10) / 10;
  }

  if (rpe !== null && Number.isFinite(rpe)) {
    return calculateE1rmRpe(weight, reps, rpe);
  }

  return calculateE1rmBrzycki(weight, Math.min(reps, 15));
}

/**
 * Normalises a persisted local date (YYYY-MM-DD) to the ISO date of its
 * Monday-based week start. Returns `null` for unparsable dates.
 */
function toWeekStartKey(dateStr: string): string | null {
  try {
    const parsed = parseLocalDate(dateStr);
    return formatLocalDate(getWeekStart(parsed));
  } catch {
    return null;
  }
}

function isAchievementLiftKey(value: string): value is AchievementLiftKey {
  return value === 'squat' || value === 'bench' || value === 'deadlift';
}

function buildWeeklyBuckets(
  completedSessions: CompletedSessionRow[],
  restDayRows: RestDayRow[],
): WeeklySessionBucket[] {
  const bucketsByWeek = new Map<string, WeeklySessionBucket>();

  const ensureBucket = (weekStart: string): WeeklySessionBucket => {
    const existing = bucketsByWeek.get(weekStart);
    if (existing) {
      return existing;
    }

    const created: WeeklySessionBucket = {
      weekStart,
      completedSessions: 0,
      restDays: 0,
    };
    bucketsByWeek.set(weekStart, created);
    return created;
  };

  for (const session of completedSessions) {
    const weekStart = toWeekStartKey(session.date);
    if (!weekStart) {
      continue;
    }

    const bucket = ensureBucket(weekStart);
    bucket.completedSessions += 1;

    if (!bucket.lastSessionDate || session.date > bucket.lastSessionDate) {
      bucket.lastSessionDate = session.date;
    }
  }

  const seenRestDates = new Set<string>();
  for (const restDay of restDayRows) {
    if (!restDay.date || seenRestDates.has(restDay.date)) {
      continue;
    }
    seenRestDates.add(restDay.date);

    const weekStart = toWeekStartKey(restDay.date);
    if (!weekStart) {
      continue;
    }

    const bucket = ensureBucket(weekStart);
    bucket.restDays += 1;
  }

  return Array.from(bucketsByWeek.values()).sort((a, b) =>
    a.weekStart.localeCompare(b.weekStart),
  );
}

/**
 * Reads the consolidated SQLite facts required by the achievement evaluator.
 * Uses four batched queries (no N+1) and is safe to call repeatedly.
 */
export async function getAchievementFacts(
  db: SQLiteDatabase,
  options?: { excludeSessionId?: string; athleteSex?: AthleteSex },
): Promise<AchievementFacts> {
  const athleteSex = options?.athleteSex ?? getAthleteSex();
  const excludeSessionId = options?.excludeSessionId;
  const exclusionParams: string[] =
    typeof excludeSessionId === 'string' && excludeSessionId.length > 0
      ? [excludeSessionId]
      : [];
  const hasExclusion = exclusionParams.length > 0;

  const big3SetsSql = `
    SELECT
      ws.date AS date,
      e.lift_family AS lift_family,
      wset.actual_weight AS actual_weight,
      wset.actual_reps AS actual_reps,
      wset.actual_rpe AS actual_rpe
    FROM workout_sets wset
    INNER JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    INNER JOIN workout_sessions ws ON ws.id = we.workout_session_id
    INNER JOIN exercises e ON e.id = we.exercise_id
    WHERE wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL AND wset.actual_weight > 0
      AND wset.actual_reps IS NOT NULL AND wset.actual_reps > 0
      AND e.role = 'competition'
      AND e.is_custom = 0
      AND e.lift_family IN ('squat', 'bench', 'deadlift')
      ${hasExclusion ? 'AND ws.id != ?' : ''}
    ORDER BY ws.date ASC
  `;

  const completedSessionsSql = `
    SELECT
      ws.id AS id,
      ws.date AS date,
      COALESCE(
        SUM(
          CASE
            WHEN wset.completed = 1
              AND wset.is_warmup = 0
              AND wset.actual_weight IS NOT NULL AND wset.actual_weight > 0
              AND wset.actual_reps IS NOT NULL AND wset.actual_reps > 0
            THEN wset.actual_weight * wset.actual_reps
            ELSE 0
          END
        ),
        0
      ) AS working_tonnage
    FROM workout_sessions ws
    LEFT JOIN workout_exercises we ON we.workout_session_id = ws.id
    LEFT JOIN workout_sets wset ON wset.workout_exercise_id = we.id
    WHERE ws.ended_at IS NOT NULL
      AND ws.duration_seconds IS NOT NULL
      AND ws.duration_seconds > 0
      ${hasExclusion ? 'AND ws.id != ?' : ''}
    GROUP BY ws.id, ws.date
    ORDER BY ws.date ASC, ws.started_at ASC
  `;

  const bodyweightSql = `
    SELECT
      date AS date,
      bodyweight AS bodyweight
    FROM bodyweight_entries
    WHERE bodyweight IS NOT NULL AND bodyweight > 0
    ORDER BY date ASC
  `;

  const restDaysSql = `
    SELECT date AS date FROM rest_days ORDER BY date ASC
  `;

  const big3SetsPromise = db.getAllAsync<Big3SetRow>(big3SetsSql, exclusionParams);
  const completedSessionsPromise = db.getAllAsync<CompletedSessionRow>(
    completedSessionsSql,
    exclusionParams,
  );
  const bodyweightPromise = db.getAllAsync<BodyweightRow>(bodyweightSql);
  const restDaysPromise = db
    .getAllAsync<RestDayRow>(restDaysSql)
    .catch((): RestDayRow[] => []);

  const [big3SetRows, completedSessionRows, bodyweightRows, restDayRows] =
    await Promise.all([
      big3SetsPromise,
      completedSessionsPromise,
      bodyweightPromise,
      restDaysPromise,
    ]);

  const liftActualWeights: Record<AchievementLiftKey, DatedMetricEventList> = {
    squat: [],
    bench: [],
    deadlift: [],
  };
  const liftReliableE1rms: Record<AchievementLiftKey, DatedMetricEventList> = {
    squat: [],
    bench: [],
    deadlift: [],
  };

  for (const row of big3SetRows) {
    if (!isAchievementLiftKey(row.lift_family)) {
      continue;
    }

    const liftKey = row.lift_family;
    const weight = row.actual_weight;
    const reps = row.actual_reps;
    const rpe = row.actual_rpe;

    liftActualWeights[liftKey].push({ date: row.date, value: weight });

    const e1rm = estimateReliableE1rm(weight, reps, rpe);
    if (e1rm !== null) {
      liftReliableE1rms[liftKey].push({ date: row.date, value: e1rm });
    }
  }

  const completedSessionDates: string[] = [];
  const sessionTonnageEvents: DatedMetricEventList = [];

  for (const row of completedSessionRows) {
    completedSessionDates.push(row.date);

    const tonnage = row.working_tonnage;
    if (Number.isFinite(tonnage) && tonnage > 0) {
      sessionTonnageEvents.push({ date: row.date, value: tonnage });
    }
  }

  const bodyweightHistory: BodyweightHistory = bodyweightRows.map((row) => ({
    date: row.date,
    bodyweight: row.bodyweight,
  }));

  const weeklyBuckets = buildWeeklyBuckets(completedSessionRows, restDayRows);

  return {
    athleteSex,
    liftActualWeights,
    liftReliableE1rms,
    bodyweightHistory,
    completedSessionDates,
    sessionTonnageEvents,
    weeklyBuckets,
  };
}

interface DbEvaluationCacheEntry {
  generation: number;
  results: Map<string, AchievementEvaluationResult>;
}

const evaluationCache = new WeakMap<object, DbEvaluationCacheEntry>();

let persistenceGeneration = 1;

subscribeToDatabasePersisted(() => {
  persistenceGeneration += 1;
});

/** Manually invalidates the cached achievement evaluation results. */
export function invalidateAchievementsCache(): void {
  persistenceGeneration += 1;
}

function evaluateWithReferenceDate(
  facts: AchievementFacts,
  referenceDate?: string,
): AchievementEvaluationResult {
  if (referenceDate === undefined) {
    return evaluateAchievements(facts);
  }
  return evaluateAchievements(facts, { referenceDate });
}

/**
 * Returns the evaluated achievement state for the database, memoised per
 * database instance, athlete sex, local calendar day and persistence generation.
 */
export async function getEvaluatedAchievements(
  db: SQLiteDatabase,
  options?: { referenceDate?: string; athleteSex?: AthleteSex; skipCache?: boolean },
): Promise<AchievementEvaluationResult> {
  const athleteSex = options?.athleteSex ?? getAthleteSex();
  const referenceDate = options?.referenceDate;
  const skipCache = options?.skipCache ?? false;

  let cacheEntry = evaluationCache.get(db);
  if (!cacheEntry || cacheEntry.generation !== persistenceGeneration) {
    cacheEntry = {
      generation: persistenceGeneration,
      results: new Map<string, AchievementEvaluationResult>(),
    };
    evaluationCache.set(db, cacheEntry);
  }

  const effectiveDayKey = referenceDate ?? formatLocalDate(new Date());
  const cacheKey = `${athleteSex}|${effectiveDayKey}`;

  if (!skipCache) {
    const cached = cacheEntry.results.get(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const facts = await getAchievementFacts(db, { athleteSex });
  const result = evaluateWithReferenceDate(facts, referenceDate);

  cacheEntry.results.set(cacheKey, result);
  return result;
}

/**
 * Computes which achievements were newly unlocked by completing `sessionId`.
 */
export async function getNewlyUnlockedAchievementsForSession(
  db: SQLiteDatabase,
  sessionId: string,
  options?: { referenceDate?: string; athleteSex?: AthleteSex },
): Promise<EvaluatedAchievement[]> {
  const athleteSex = options?.athleteSex ?? getAthleteSex();
  const referenceDate = options?.referenceDate;

  const [factsBefore, factsAfter] = await Promise.all([
    getAchievementFacts(db, { excludeSessionId: sessionId, athleteSex }),
    getAchievementFacts(db, { athleteSex }),
  ]);

  const before = evaluateWithReferenceDate(factsBefore, referenceDate);
  const after = evaluateWithReferenceDate(factsAfter, referenceDate);

  return diffNewlyUnlockedAchievements(before, after);
}
