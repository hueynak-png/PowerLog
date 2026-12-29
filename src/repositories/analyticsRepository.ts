import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import { formatLocalDate } from '@/src/lib/date';
import { calculateE1rmBrzycki, calculateE1rmRpe, isReliableE1rmSet } from '@/src/lib/e1rm';
import {
  computeMuscleRecovery,
  normalizeMajorMuscleGroup,
  type MuscleRecoveryEntry,
  type MuscleSetLogEntry,
} from '@/src/lib/muscleRecovery';

export { normalizeMajorMuscleGroup };
export type { MuscleRecoveryEntry };

const getLocalDateCutoff = (daysBack: number): string => {
  const d = new Date();
  d.setDate(d.getDate() - Math.max(0, Math.floor(daysBack)));
  return formatLocalDate(d);
};

interface WeeklyVolumeRow {
  weekStart: string;
  totalVolume: number;
}

interface E1RMRow {
  date: string;
  actual_weight: number;
  actual_reps: number;
  actual_rpe: number | null;
}

interface RPERow {
  actual_rpe: number;
}

interface MuscleGroupHardSetRow {
  muscle_groups: string;
}

export interface WeeklyMuscleGroupHardSets {
  muscleGroup: string;
  effectiveSets: number;
  directSets: number;
  indirectSets: number;
  status: 'low' | 'optimal' | 'high';
}

interface WeeklyCompletionRow {
  weekStart: string;
  rate: number;
}

interface BodyweightRow {
  date: string;
  bodyweight: number;
}

interface MuscleGroupVolumeRow {
  muscle_groups: string;
  actual_weight: number;
  actual_reps: number;
}

export const getWeeklyVolume = async (
  db: SQLiteDatabase,
  weeks: number,
): Promise<{ weekStart: string; totalVolume: number }[]> => {
  const rows = await db.getAllAsync<WeeklyVolumeRow>(
    `SELECT
      date(ws.date, 'weekday 0', '-6 days') AS weekStart,
      COALESCE(SUM(ws.total_volume), 0) AS totalVolume
    FROM workout_sessions ws
    WHERE ws.date >= ?
    GROUP BY weekStart
    ORDER BY weekStart ASC`,
    [getLocalDateCutoff(weeks * 7)],
  );

  return rows;
};

export const getE1RMHistory = async (
  db: SQLiteDatabase,
  liftFamily: string,
  limit: number,
): Promise<{ date: string; e1rm: number }[]> => {
  const rows = await db.getAllAsync<E1RMRow>(
    `SELECT ws.date, wset.actual_weight, wset.actual_reps, wset.actual_rpe
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN exercises e ON e.id = we.exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE e.lift_family = ?
      AND e.role = 'competition'
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL
      AND wset.actual_reps IS NOT NULL
    ORDER BY ws.date DESC
    LIMIT ?`,
    [liftFamily, limit * 50],
  );

  const sessionMap = new Map<string, number>();
  for (const row of rows) {
    const e1rm = calculateE1rmRpe(row.actual_weight, row.actual_reps, row.actual_rpe);
    const current = sessionMap.get(row.date) ?? 0;
    if (e1rm > current) {
      sessionMap.set(row.date, e1rm);
    }
  }

  return Array.from(sessionMap.entries())
    .map(([date, e1rm]) => ({ date, e1rm: Math.round(e1rm * 10) / 10 }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-limit);
};

export const getCurrentE1rmForLift = async (
  db: SQLiteDatabase,
  liftFamily: string,
  daysBack: number = 90,
): Promise<number | null> => {
  const rows = await db.getAllAsync<E1RMRow>(
    `SELECT ws.date, wset.actual_weight, wset.actual_reps, wset.actual_rpe
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN exercises e ON e.id = we.exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE e.lift_family = ?
      AND e.role = 'competition'
      AND ws.date >= ?
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL
      AND wset.actual_reps IS NOT NULL
    ORDER BY wset.actual_weight DESC`,
    [liftFamily, getLocalDateCutoff(daysBack)],
  );

  if (rows.length === 0) {
    return null;
  }

  const recentCutoff = getLocalDateCutoff(35);
  const reliableRows = rows.filter((row) => isReliableE1rmSet(row.actual_reps, row.actual_rpe));
  const recentReliableRows = reliableRows.filter(
    (row) => typeof row.date === 'string' && row.date.slice(0, 10) >= recentCutoff,
  );

  const candidates =
    recentReliableRows.length > 0
      ? recentReliableRows
      : reliableRows.length > 0
        ? reliableRows
        : rows;

  let bestE1rm = 0;
  for (const row of candidates) {
    const e1rm = calculateE1rmRpe(row.actual_weight, row.actual_reps, row.actual_rpe);
    if (e1rm > bestE1rm) {
      bestE1rm = e1rm;
    }
  }

  return bestE1rm > 0 ? Math.round(bestE1rm * 10) / 10 : null;
};

export const getRpeDistribution = async (
  db: SQLiteDatabase,
  days: number = 30,
): Promise<{ recovery: number; low: number; medium: number; high: number }> => {
  const rows = await db.getAllAsync<RPERow>(
    `SELECT wset.actual_rpe
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE ws.date >= ?
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_rpe IS NOT NULL`,
    [getLocalDateCutoff(days)],
  );

  let recovery = 0;
  let low = 0;
  let medium = 0;
  let high = 0;

  for (const row of rows) {
    if (row.actual_rpe >= 9) {
      high++;
    } else if (row.actual_rpe >= 7.5) {
      medium++;
    } else if (row.actual_rpe >= 6) {
      low++;
    } else {
      recovery++;
    }
  }

  return { recovery, low, medium, high };
};

export const getRPEDistribution = getRpeDistribution;

export const getWeeklyCompletionRate = async (
  db: SQLiteDatabase,
  weeks: number,
): Promise<{ weekStart: string; rate: number }[]> => {
  const rows = await db.getAllAsync<WeeklyCompletionRow>(
    `SELECT
      date(ws.date, 'weekday 0', '-6 days') AS weekStart,
      AVG(CASE WHEN ws.completion_rate > 1 THEN ws.completion_rate / 100.0 ELSE ws.completion_rate END) AS rate
    FROM workout_sessions ws
    WHERE ws.date >= ?
      AND ws.completion_rate IS NOT NULL
    GROUP BY weekStart
    ORDER BY weekStart ASC`,
    [getLocalDateCutoff(weeks * 7)],
  );

  return rows.map((r) => ({ weekStart: r.weekStart, rate: Math.round(r.rate * 100) / 100 }));
};

export const getBodyweightTrend = async (
  db: SQLiteDatabase,
  days: number,
): Promise<{ date: string; bodyweight: number }[]> => {
  const rows = await db.getAllAsync<BodyweightRow>(
    `SELECT date, bodyweight
    FROM bodyweight_entries
    WHERE date >= ?
    ORDER BY date ASC`,
    [getLocalDateCutoff(days)],
  );

  return rows;
};

export const getBodyweightByDateRange = async (
  db: SQLiteDatabase,
  startDate: string,
  endDate: string,
): Promise<{ date: string; bodyweight: number }[]> => {
  const rows = await db.getAllAsync<BodyweightRow>(
    `SELECT date, bodyweight
    FROM bodyweight_entries
    WHERE date >= ? AND date <= ?
    ORDER BY date ASC`,
    [startDate, endDate],
  );
  return rows;
};

export const getMuscleGroupVolume = async (
  db: SQLiteDatabase,
  days: number,
): Promise<{ muscleGroup: string; volume: number }[]> => {
  const rows = await db.getAllAsync<MuscleGroupVolumeRow>(
    `SELECT e.muscle_groups, wset.actual_weight, wset.actual_reps
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN exercises e ON e.id = we.exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE ws.date >= ?
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL
      AND wset.actual_reps IS NOT NULL`,
    [getLocalDateCutoff(days)],
  );

  const volumeMap = new Map<string, number>();

  for (const row of rows) {
    const volume = row.actual_weight * row.actual_reps;
    if (!row.muscle_groups) {
      continue;
    }
    let muscleGroups: string[];
    try {
      muscleGroups = JSON.parse(row.muscle_groups);
    } catch {
      continue;
    }
    if (!Array.isArray(muscleGroups)) {
      continue;
    }
    for (const mg of muscleGroups) {
      const key = String(mg).trim().toLowerCase().replace(/\s+/g, '_');
      if (!key) {
        continue;
      }
      volumeMap.set(key, (volumeMap.get(key) ?? 0) + volume);
    }
  }

  return Array.from(volumeMap.entries())
    .map(([muscleGroup, volume]) => ({ muscleGroup, volume }))
    .sort((a, b) => b.volume - a.volume);
};

export const getWeeklyMuscleHeatmap = async (
  db: SQLiteDatabase,
  days: number = 7,
): Promise<{ muscleGroup: string; volume: number }[]> => {
  const rows = await db.getAllAsync<MuscleGroupVolumeRow>(
    `SELECT e.muscle_groups, wset.actual_weight, wset.actual_reps
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN exercises e ON e.id = we.exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE ws.date >= ?
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL
      AND wset.actual_reps IS NOT NULL`,
    [getLocalDateCutoff(days)],
  );

  const volumeMap = new Map<string, number>();

  const majorGroups = ['Chest', 'Back', 'Shoulders', 'Biceps', 'Triceps', 'Quads', 'Hamstrings', 'Glutes', 'Calves', 'Abs'];
  for (const mg of majorGroups) {
    volumeMap.set(mg, 0);
  }

  for (const row of rows) {
    const volume = row.actual_weight * row.actual_reps;
    if (!row.muscle_groups) {
      continue;
    }
    let muscleGroups: string[];
    try {
      muscleGroups = JSON.parse(row.muscle_groups);
    } catch {
      continue;
    }
    if (!Array.isArray(muscleGroups)) {
      continue;
    }
    const seen = new Set<string>();
    for (const mg of muscleGroups) {
      const normalized = normalizeMajorMuscleGroup(String(mg));
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      volumeMap.set(normalized, (volumeMap.get(normalized) ?? 0) + volume);
    }
  }

  return Array.from(volumeMap.entries())
    .filter(([mg]) => majorGroups.includes(mg))
    .map(([muscleGroup, volume]) => ({ muscleGroup, volume }))
    .sort((a, b) => b.volume - a.volume);
};

export const getWeeklyMuscleGroupHardSets = async (
  db: SQLiteDatabase,
  weeks: number = 1,
  bounds?: { min: number; max: number },
): Promise<WeeklyMuscleGroupHardSets[]> => {
  const effectiveWeeks = Math.max(1, weeks);
  const rows = await db.getAllAsync<MuscleGroupHardSetRow>(
    `SELECT e.muscle_groups
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN exercises e ON e.id = we.exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE ws.date >= ?
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND (wset.actual_rpe IS NULL OR wset.actual_rpe >= 6)`,
    [getLocalDateCutoff(effectiveWeeks * 7)],
  );

  const totals = new Map<string, { effective: number; direct: number; indirect: number }>();

  for (const row of rows) {
    if (!row.muscle_groups) {
      continue;
    }

    let muscleGroups: unknown;
    try {
      muscleGroups = JSON.parse(row.muscle_groups);
    } catch {
      continue;
    }
    if (!Array.isArray(muscleGroups)) {
      continue;
    }

    const setCredits = new Map<string, number>();
    for (let i = 0; i < muscleGroups.length; i++) {
      const normalized = normalizeMajorMuscleGroup(String(muscleGroups[i]));
      if (!normalized) {
        continue;
      }
      const credit = i === 0 ? 1.0 : 0.5;
      const existing = setCredits.get(normalized) ?? 0;
      if (credit > existing) {
        setCredits.set(normalized, credit);
      }
    }

    for (const [muscleGroup, credit] of setCredits.entries()) {
      const entry = totals.get(muscleGroup) ?? { effective: 0, direct: 0, indirect: 0 };
      entry.effective += credit;
      if (credit >= 1.0) {
        entry.direct += 1;
      } else {
        entry.indirect += 1;
      }
      totals.set(muscleGroup, entry);
    }
  }

  const minBound = bounds?.min ?? 8;
  const maxBound = bounds?.max ?? 16;
  const round1 = (value: number) => Math.round((value / effectiveWeeks) * 10) / 10;

  return Array.from(totals.entries())
    .map(([muscleGroup, counts]) => {
      const effectiveSets = round1(counts.effective);
      const directSets = round1(counts.direct);
      const indirectSets = round1(counts.indirect);
      const status: WeeklyMuscleGroupHardSets['status'] =
        effectiveSets < minBound ? 'low' : effectiveSets > maxBound ? 'high' : 'optimal';
      return {
        muscleGroup,
        effectiveSets,
        directSets,
        indirectSets,
        status,
      };
    })
    .sort((a, b) => b.effectiveSets - a.effectiveSets);
};

export interface ExercisePersonalRecord {
  exerciseId: string;
  nameEn: string;
  nameZh: string;
  liftFamily: string;
  role: string;
  bestWeight: number;
  bestWeightReps: number;
  bestWeightDate: string;
  bestE1rm: number;
  bestE1rmWeight: number;
  bestE1rmReps: number;
  bestE1rmDate: string;
}

export interface ExerciseBestStats {
  bestWeight: number;
  bestE1rm: number;
}

const BIG3_ORDER: Record<string, number> = {
  squat: 0,
  bench: 1,
  deadlift: 2,
};

const estimateSetE1rm = (weight: number, reps: number, rpe: number | null): number => {
  if (!Number.isFinite(weight) || !Number.isFinite(reps) || weight <= 0 || reps <= 0) {
    return 0;
  }
  if (isReliableE1rmSet(reps, rpe)) {
    return Math.round(calculateE1rmRpe(weight, reps, rpe) * 10) / 10;
  }
  return Math.round(calculateE1rmBrzycki(weight, Math.min(reps, 15)) * 10) / 10;
};

/**
 * Returns all-time personal records per exercise across completed non-warmup sets.
 * Big-3 competition lifts appear first, followed by highest e1RM / most recent.
 */
export const getPersonalRecords = async (
  db: SQLiteDatabase,
  limit = 12,
): Promise<ExercisePersonalRecord[]> => {
  const rows = await db.getAllAsync<{
    exercise_id: string;
    name_en: string;
    name_zh: string;
    lift_family: string;
    role: string;
    actual_weight: number;
    actual_reps: number;
    actual_rpe: number | null;
    date: string;
  }>(
    `SELECT e.id AS exercise_id,
            e.name_en,
            e.name_zh,
            e.lift_family,
            e.role,
            wset.actual_weight,
            wset.actual_reps,
            wset.actual_rpe,
            ws.date
     FROM workout_sets wset
     JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     JOIN exercises e ON e.id = we.exercise_id
     JOIN workout_sessions ws ON ws.id = we.workout_session_id
     WHERE wset.completed = 1
       AND wset.is_warmup = 0
       AND wset.actual_weight IS NOT NULL
       AND wset.actual_weight > 0
       AND wset.actual_reps IS NOT NULL
       AND wset.actual_reps > 0
     ORDER BY ws.date ASC`,
  );

  const byExercise = new Map<string, ExercisePersonalRecord>();

  for (const row of rows) {
    const e1rm = estimateSetE1rm(row.actual_weight, row.actual_reps, row.actual_rpe);
    const existing = byExercise.get(row.exercise_id);

    if (!existing) {
      byExercise.set(row.exercise_id, {
        exerciseId: row.exercise_id,
        nameEn: row.name_en,
        nameZh: row.name_zh,
        liftFamily: row.lift_family,
        role: row.role,
        bestWeight: row.actual_weight,
        bestWeightReps: row.actual_reps,
        bestWeightDate: row.date,
        bestE1rm: e1rm,
        bestE1rmWeight: row.actual_weight,
        bestE1rmReps: row.actual_reps,
        bestE1rmDate: row.date,
      });
      continue;
    }

    if (
      row.actual_weight > existing.bestWeight ||
      (row.actual_weight === existing.bestWeight && row.actual_reps > existing.bestWeightReps)
    ) {
      existing.bestWeight = row.actual_weight;
      existing.bestWeightReps = row.actual_reps;
      existing.bestWeightDate = row.date;
    }

    if (e1rm > existing.bestE1rm) {
      existing.bestE1rm = e1rm;
      existing.bestE1rmWeight = row.actual_weight;
      existing.bestE1rmReps = row.actual_reps;
      existing.bestE1rmDate = row.date;
    }
  }

  return Array.from(byExercise.values())
    .sort((a, b) => {
      const aBig3 = a.role === 'competition' && a.liftFamily in BIG3_ORDER ? BIG3_ORDER[a.liftFamily] : 99;
      const bBig3 = b.role === 'competition' && b.liftFamily in BIG3_ORDER ? BIG3_ORDER[b.liftFamily] : 99;
      if (aBig3 !== bBig3) return aBig3 - bBig3;
      if (b.bestE1rm !== a.bestE1rm) return b.bestE1rm - a.bestE1rm;
      return b.bestE1rmDate.localeCompare(a.bestE1rmDate);
    })
    .slice(0, Math.max(1, limit));
};

/**
 * Fetches prior best weight & best e1RM for the given exercises excluding the current workout session,
 * enabling live PR detection when completing working sets.
 */
export const getExerciseBestBeforeSession = async (
  db: SQLiteDatabase,
  exerciseIds: string[],
  excludeSessionId: string,
): Promise<Record<string, ExerciseBestStats>> => {
  const uniqueIds = Array.from(new Set(exerciseIds.filter(Boolean)));
  if (uniqueIds.length === 0) return {};

  const placeholders = uniqueIds.map(() => '?').join(', ');
  const rows = await db.getAllAsync<{
    exercise_id: string;
    actual_weight: number;
    actual_reps: number;
    actual_rpe: number | null;
  }>(
    `SELECT we.exercise_id,
            wset.actual_weight,
            wset.actual_reps,
            wset.actual_rpe
     FROM workout_sets wset
     JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     WHERE we.exercise_id IN (${placeholders})
       AND we.workout_session_id != ?
       AND wset.completed = 1
       AND wset.is_warmup = 0
       AND wset.actual_weight IS NOT NULL
       AND wset.actual_weight > 0
       AND wset.actual_reps IS NOT NULL
       AND wset.actual_reps > 0`,
    [...uniqueIds, excludeSessionId],
  );

  const bestMap: Record<string, ExerciseBestStats> = {};
  for (const row of rows) {
    const e1rm = estimateSetE1rm(row.actual_weight, row.actual_reps, row.actual_rpe);
    const current = bestMap[row.exercise_id];
    if (!current) {
      bestMap[row.exercise_id] = { bestWeight: row.actual_weight, bestE1rm: e1rm };
      continue;
    }
    if (row.actual_weight > current.bestWeight) current.bestWeight = row.actual_weight;
    if (e1rm > current.bestE1rm) current.bestE1rm = e1rm;
  }

  return bestMap;
};

/**
 * Queries completed non-warmup sets in the last `days` days and evaluates
 * the time-decay muscle recovery & fatigue model.
 */
export const getMuscleRecoveryReport = async (
  db: SQLiteDatabase,
  days: number = 7,
): Promise<MuscleRecoveryEntry[]> => {
  const rows = await db.getAllAsync<{
    date: string;
    ended_at: string | null;
    started_at: string | null;
    name_en: string;
    name_zh: string;
    muscle_groups: string | null;
    actual_rpe: number | null;
    actual_reps: number | null;
    actual_weight: number | null;
  }>(
    `SELECT ws.date,
            ws.ended_at,
            ws.started_at,
            e.name_en,
            e.name_zh,
            e.muscle_groups,
            wset.actual_rpe,
            wset.actual_reps,
            wset.actual_weight
     FROM workout_sets wset
     JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     JOIN exercises e ON e.id = we.exercise_id
     JOIN workout_sessions ws ON ws.id = we.workout_session_id
     WHERE ws.date >= ?
       AND wset.completed = 1
       AND wset.is_warmup = 0
     ORDER BY ws.date DESC`,
    [getLocalDateCutoff(days)],
  );

  const entries: MuscleSetLogEntry[] = [];
  for (const row of rows) {
    if (!row.muscle_groups) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.muscle_groups);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      continue;
    }
    entries.push({
      date: row.date,
      completedAtIso: row.ended_at ?? row.started_at ?? null,
      exerciseNameEn: row.name_en,
      exerciseNameZh: row.name_zh,
      muscleGroups: parsed.map((mg) => String(mg)),
      rpe: row.actual_rpe,
      reps: row.actual_reps,
      weight: row.actual_weight,
    });
  }

  return computeMuscleRecovery(entries);
};

const escapeCsvField = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
};

/**
 * Exports completed non-warmup sets within `days` (or all sets if `days <= 0`)
 * as a UTF-8 BOM RFC-4180 CSV string.
 */
export const exportAnalyticsCsv = async (
  db: SQLiteDatabase,
  days: number = 90,
): Promise<string> => {
  const filterByDate = days > 0;
  const rows = await db.getAllAsync<{
    date: string;
    name_en: string;
    name_zh: string;
    lift_family: string;
    role: string;
    actual_weight: number;
    actual_reps: number;
    actual_rpe: number | null;
  }>(
    `SELECT ws.date,
            e.name_en,
            e.name_zh,
            e.lift_family,
            e.role,
            wset.actual_weight,
            wset.actual_reps,
            wset.actual_rpe
     FROM workout_sets wset
     JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     JOIN exercises e ON e.id = we.exercise_id
     JOIN workout_sessions ws ON ws.id = we.workout_session_id
     WHERE wset.completed = 1
       AND wset.is_warmup = 0
       AND wset.actual_weight IS NOT NULL
       AND wset.actual_reps IS NOT NULL
       ${filterByDate ? 'AND ws.date >= ?' : ''}
     ORDER BY ws.date ASC`,
    filterByDate ? [getLocalDateCutoff(days)] : [],
  );

  const header = [
    'date',
    'exercise_en',
    'exercise_zh',
    'lift_family',
    'role',
    'weight_kg',
    'reps',
    'rpe',
    'e1rm_kg',
    'volume_kg',
  ].join(',');

  const lines: string[] = [header];
  for (const row of rows) {
    const e1rm = estimateSetE1rm(row.actual_weight, row.actual_reps, row.actual_rpe);
    const volume = Math.round(row.actual_weight * row.actual_reps * 10) / 10;
    lines.push(
      [
        escapeCsvField(row.date),
        escapeCsvField(row.name_en),
        escapeCsvField(row.name_zh),
        escapeCsvField(row.lift_family),
        escapeCsvField(row.role),
        escapeCsvField(row.actual_weight),
        escapeCsvField(row.actual_reps),
        escapeCsvField(row.actual_rpe ?? ''),
        escapeCsvField(e1rm > 0 ? e1rm : ''),
        escapeCsvField(volume),
      ].join(','),
    );
  }

  return `\uFEFF${lines.join('\n')}`;
};
