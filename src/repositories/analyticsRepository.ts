import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import { calculateE1rmRpe } from '@/src/lib/e1rm';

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

export const normalizeMajorMuscleGroup = (raw: string): string | null => {
  const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
  switch (key) {
    case 'chest':
      return 'Chest';
    case 'back':
    case 'lats':
    case 'upper_back':
    case 'lower_back':
    case 'traps':
      return 'Back';
    case 'shoulders':
    case 'front_delt':
    case 'side_delt':
    case 'rear_delt':
    case 'delts':
      return 'Shoulders';
    case 'biceps':
    case 'forearms':
      return 'Biceps';
    case 'triceps':
      return 'Triceps';
    case 'quads':
      return 'Quads';
    case 'hamstrings':
      return 'Hamstrings';
    case 'glutes':
      return 'Glutes';
    case 'calves':
      return 'Calves';
    case 'abs':
    case 'core':
      return 'Abs';
    default:
      return null;
  }
};

export const getWeeklyVolume = async (
  db: SQLiteDatabase,
  weeks: number,
): Promise<{ weekStart: string; totalVolume: number }[]> => {
  const rows = await db.getAllAsync<WeeklyVolumeRow>(
    `SELECT
      date(ws.date, 'weekday 0', '-6 days') AS weekStart,
      COALESCE(SUM(ws.total_volume), 0) AS totalVolume
    FROM workout_sessions ws
    WHERE ws.date >= date('now', ? || ' days')
    GROUP BY weekStart
    ORDER BY weekStart ASC`,
    [String(-weeks * 7)],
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
  const rows = await db.getAllAsync<{ actual_weight: number; actual_reps: number; actual_rpe: number | null }>(
    `SELECT wset.actual_weight, wset.actual_reps, wset.actual_rpe
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN exercises e ON e.id = we.exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE e.lift_family = ?
      AND e.role = 'competition'
      AND ws.date >= date('now', ? || ' days')
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL
      AND wset.actual_reps IS NOT NULL
    ORDER BY wset.actual_weight DESC`,
    [liftFamily, String(-daysBack)],
  );

  let bestE1rm = 0;
  for (const row of rows) {
    const e1rm = calculateE1rmRpe(row.actual_weight, row.actual_reps, row.actual_rpe);
    if (e1rm > bestE1rm) {
      bestE1rm = e1rm;
    }
  }

  return bestE1rm > 0 ? Math.round(bestE1rm * 10) / 10 : null;
};

export const getRPEDistribution = async (
  db: SQLiteDatabase,
  days: number,
): Promise<{ low: number; medium: number; high: number }> => {
  const rows = await db.getAllAsync<RPERow>(
    `SELECT wset.actual_rpe
    FROM workout_sets wset
    JOIN workout_exercises we ON we.id = wset.workout_exercise_id
    JOIN workout_sessions ws ON ws.id = we.workout_session_id
    WHERE ws.date >= date('now', ? || ' days')
      AND wset.actual_rpe IS NOT NULL
      AND wset.completed = 1
      AND wset.is_warmup = 0`,
    [String(-days)],
  );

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
    }
  }

  return { low, medium, high };
};

export const getWeeklyCompletionRate = async (
  db: SQLiteDatabase,
  weeks: number,
): Promise<{ weekStart: string; rate: number }[]> => {
  const rows = await db.getAllAsync<WeeklyCompletionRow>(
    `SELECT
      date(ws.date, 'weekday 0', '-6 days') AS weekStart,
      AVG(CASE WHEN ws.completion_rate > 1 THEN ws.completion_rate / 100.0 ELSE ws.completion_rate END) AS rate
    FROM workout_sessions ws
    WHERE ws.date >= date('now', ? || ' days')
      AND ws.completion_rate IS NOT NULL
    GROUP BY weekStart
    ORDER BY weekStart ASC`,
    [String(-weeks * 7)],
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
    WHERE date >= date('now', ? || ' days')
    ORDER BY date ASC`,
    [String(-days)],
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
    WHERE ws.date >= date('now', ? || ' days')
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL
      AND wset.actual_reps IS NOT NULL`,
    [String(-days)],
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
    WHERE ws.date >= date('now', ? || ' days')
      AND wset.completed = 1
      AND wset.is_warmup = 0
      AND wset.actual_weight IS NOT NULL
      AND wset.actual_reps IS NOT NULL`,
    [String(-days)],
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
