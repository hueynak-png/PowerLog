import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';

import { CURRENT_SCHEMA_VERSION, runMigrations } from '@/src/db/migrations';
import { createTables } from '@/src/db/schema';
import { seedExercises } from '@/src/db/seedExercises';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  buildAthleteCoachContextPrompt,
  DEFAULT_ATHLETE_COACH_PROFILE,
  OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
  parseBlacklistArray,
} from './athleteCoachContextService';
import {
  buildV2CyclePlanData,
  V2_CYCLE_PROGRAM_NAME,
} from './personalMigrationService';

const OLD_V2_PULLUP_NOTE =
  '系统负重约 100–102.5kg（体重 90kg + 外挂 10–12.5kg）×5–6×2';
const MIGRATED_V2_PULLUP_NOTE = '外挂 +10–12.5kg ×5–6×2（减载）';
const OLD_W19_PULLUP_SET_NOTE = '系统 110kg（体重 90kg + 外挂 20kg）';
const MIGRATED_W19_PULLUP_SET_NOTE = '外挂 +20kg';

function createSqlJsAdapter(rawDb: SqlJsDatabase): PowerLogDatabase {
  const adapter = {
    execAsync: async (sql: string): Promise<void> => {
      rawDb.exec(sql);
    },
    runAsync: async (sql: string, params: unknown[] = []) => {
      if (params.length > 0) {
        rawDb.run(sql, params as never);
      } else {
        rawDb.run(sql);
      }

      const result = rawDb.exec(
        'SELECT last_insert_rowid() AS lastInsertRowId, changes() AS changes',
      );
      const values = result[0]?.values[0] ?? [0, 0];

      return {
        lastInsertRowId: Number(values[0] ?? 0),
        changes: Number(values[1] ?? 0),
      };
    },
    getFirstAsync: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T | null> => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params as never);
        }
        if (!stmt.step()) {
          return null;
        }
        return stmt.getAsObject() as unknown as T;
      } finally {
        stmt.free();
      }
    },
    getAllAsync: async <T>(
      sql: string,
      params: unknown[] = [],
    ): Promise<T[]> => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params as never);
        }

        const rows: T[] = [];
        while (stmt.step()) {
          rows.push(stmt.getAsObject() as unknown as T);
        }
        return rows;
      } finally {
        stmt.free();
      }
    },
    closeAsync: async (): Promise<void> => {
      rawDb.close();
    },
  };

  return adapter as unknown as PowerLogDatabase;
}

async function insertRow(
  db: PowerLogDatabase,
  table: string,
  values: Record<string, string | number | null>,
): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>(
    `PRAGMA table_info(${table})`,
  );
  const availableColumns = new Set(columns.map((column) => column.name));
  const keys = Object.keys(values).filter((key) => availableColumns.has(key));
  const placeholders = keys.map(() => '?').join(', ');

  await db.runAsync(
    `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${placeholders})`,
    keys.map((key) => values[key]),
  );
}

async function ensureExercise(
  db: PowerLogDatabase,
  exercise: { id: string; nameEn: string; nameZh: string },
): Promise<string> {
  const existing = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM exercises WHERE LOWER(name_en) = LOWER(?) LIMIT 1',
    [exercise.nameEn],
  );

  if (existing) {
    return existing.id;
  }

  await insertRow(db, 'exercises', {
    id: exercise.id,
    name_en: exercise.nameEn,
    name_zh: exercise.nameZh,
    category: 'bodyweight',
    lift_family: 'upper',
    role: 'variation',
    muscle_groups: JSON.stringify(['lats', 'biceps', 'upper_back']),
    equipment: 'bodyweight',
    is_custom: 0,
  });

  return exercise.id;
}

async function createV14Database(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const db = createSqlJsAdapter(rawDb);

  await db.execAsync(`
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);
`);
  await createTables(db);
  await seedExercises(db);

  await db.runAsync('DELETE FROM schema_version');
  await db.runAsync('INSERT INTO schema_version (version) VALUES (?)', [14]);

  return db;
}

async function seedV14V2PullUpData(
  db: PowerLogDatabase,
  pullUpId: string,
  neutralGripPullUpId: string,
): Promise<void> {
  const createdAt = '2026-01-01T00:00:00.000Z';

  await insertRow(db, 'programs', {
    id: 'v2-test-program',
    name: V2_CYCLE_PROGRAM_NAME,
    type: 'strength',
    goal: 'strength',
    duration_weeks: 4,
    description: 'V2 test program',
    created_at: createdAt,
    updated_at: createdAt,
  });

  await insertRow(db, 'program_weeks', {
    id: 'v2-test-week-1',
    program_id: 'v2-test-program',
    week_number: 1,
    phase: 'deload',
    focus: 'W20 test',
    created_at: createdAt,
  });
  await insertRow(db, 'program_weeks', {
    id: 'v2-test-week-2',
    program_id: 'v2-test-program',
    week_number: 2,
    phase: 'accumulation',
    focus: 'W21 test',
    created_at: createdAt,
  });
  await insertRow(db, 'program_weeks', {
    id: 'v2-test-week-4',
    program_id: 'v2-test-program',
    week_number: 4,
    phase: 'peak',
    focus: 'W23 test',
    created_at: createdAt,
  });

  await insertRow(db, 'program_days', {
    id: 'v2-test-week-1-day-2',
    program_week_id: 'v2-test-week-1',
    day_number: 2,
    title: 'W20 Day 2',
    main_focus: 'Pull-Up test day',
    estimated_duration: 55,
    created_at: createdAt,
  });
  await insertRow(db, 'program_days', {
    id: 'v2-test-week-2-day-3',
    program_week_id: 'v2-test-week-2',
    day_number: 3,
    title: 'W21 Day 3',
    main_focus: 'Neutral-Grip Pull-Up test day',
    estimated_duration: 70,
    created_at: createdAt,
  });
  await insertRow(db, 'program_days', {
    id: 'v2-test-week-4-day-2',
    program_week_id: 'v2-test-week-4',
    day_number: 2,
    title: 'W23 Day 2',
    main_focus: 'Pull-Up test day',
    estimated_duration: 75,
    created_at: createdAt,
  });

  const plannedExercises = [
    {
      id: 'pe-w20-d2-pullup',
      dayId: 'v2-test-week-1-day-2',
      exerciseId: pullUpId,
      setCount: 2,
      rpe: 5.5,
    },
    {
      id: 'pe-w21-d3-neutral',
      dayId: 'v2-test-week-2-day-3',
      exerciseId: neutralGripPullUpId,
      setCount: 3,
      rpe: 7.5,
    },
    {
      id: 'pe-w23-d2-pullup',
      dayId: 'v2-test-week-4-day-2',
      exerciseId: pullUpId,
      setCount: 3,
      rpe: 7.5,
    },
  ];

  for (const plannedExercise of plannedExercises) {
    await insertRow(db, 'planned_exercises', {
      id: plannedExercise.id,
      program_day_id: plannedExercise.dayId,
      exercise_id: plannedExercise.exerciseId,
      order_index: 0,
      target_sets: plannedExercise.setCount,
      target_reps: 6,
      target_rpe: plannedExercise.rpe,
      target_load: 100,
      notes: OLD_V2_PULLUP_NOTE,
      created_at: createdAt,
    });

    for (let setNumber = 1; setNumber <= plannedExercise.setCount; setNumber += 1) {
      await insertRow(db, 'planned_sets', {
        id: `${plannedExercise.id}-set-${setNumber}`,
        planned_exercise_id: plannedExercise.id,
        set_number: setNumber,
        set_label: 'Working',
        target_reps: 6,
        target_load: 100,
        target_rpe: plannedExercise.rpe,
        base_target_load: 100,
        created_at: createdAt,
      });
    }
  }
}

async function seedV14W19PullUpSession(
  db: PowerLogDatabase,
  pullUpId: string,
): Promise<void> {
  await insertRow(db, 'workout_sessions', {
    id: 'w19-day-2-session',
    program_day_id: null,
    date: '2026-01-01',
    started_at: '2026-01-01T10:00:00.000Z',
    ended_at: '2026-01-01T11:00:00.000Z',
    duration_seconds: 3600,
    completion_rate: 1.0,
    total_volume: 110 * 6 * 3,
    notes: '[Config W19 Day 2] W19 收官 · 正手引体 +20kg 全程完成',
    ai_summary_status: 'not_requested',
  });

  await insertRow(db, 'workout_exercises', {
    id: 'w19-day-2-we-pullup',
    workout_session_id: 'w19-day-2-session',
    exercise_id: pullUpId,
    order_index: 0,
  });

  for (let setNumber = 1; setNumber <= 3; setNumber += 1) {
    await insertRow(db, 'workout_sets', {
      id: `w19-day-2-set-${setNumber}`,
      workout_exercise_id: 'w19-day-2-we-pullup',
      set_number: setNumber,
      set_label: 'Working',
      planned_weight: 110,
      actual_weight: 110,
      planned_reps: 6,
      actual_reps: 6,
      planned_rpe: 7.5,
      actual_rpe: 7.5,
      completed: 1,
      is_warmup: 0,
      notes: OLD_W19_PULLUP_SET_NOTE,
    });
  }
}

describe('Athlete SSOT & V2 Cycle migration data', () => {
  it('builds a complete 4-week x 3-day V2 cycle starting with W20 deload and excluding blacklisted exercises', () => {
    const plan = buildV2CyclePlanData();
    expect(plan.name).toBe(V2_CYCLE_PROGRAM_NAME);
    expect(plan.weeks).toHaveLength(4);
    expect(plan.weeks[0].phase).toBe('deload');
    expect(plan.weeks[1].phase).toBe('accumulation');
    expect(plan.weeks[2].phase).toBe('intensification');
    expect(plan.weeks[3].phase).toBe('peak');

    const allExercises = plan.weeks.flatMap((w) =>
      w.days.flatMap((d) => d.exercises.map((e) => e.exerciseNameEn.toLowerCase())),
    );
    expect(allExercises).toContain('safety bar squat');
    expect(allExercises).toContain('stiff-leg deadlift');
    expect(allExercises).toContain('bench press');
    expect(allExercises).toContain('neutral-grip pull-up');
    expect(allExercises).toContain('seal row');
    expect(allExercises).not.toContain('conventional deadlift');
    expect(allExercises).not.toContain('barbell row');
    expect(allExercises).not.toContain('hack squat');
    expect(allExercises).not.toContain('leg press');
  });

  it('builds mandatory SSOT safety prompt and parses injury blacklist cleanly', () => {
    const prompt = buildAthleteCoachContextPrompt(OWNER_PERSONAL_ATHLETE_COACH_PROFILE);
    expect(prompt).toBeDefined();
    expect(prompt).toContain('严格禁用黑名单');
    expect(prompt).toContain('RPE ≥ 8.5');
    expect(prompt).toContain('腰带深蹲');

    const blacklist = parseBlacklistArray(
      OWNER_PERSONAL_ATHLETE_COACH_PROFILE.blacklistExercises,
    );
    expect(blacklist.length).toBeGreaterThanOrEqual(6);
    expect(blacklist.some((item) => item.includes('传统大重量硬拉'))).toBe(true);
    expect(
      buildAthleteCoachContextPrompt({
        ...OWNER_PERSONAL_ATHLETE_COACH_PROFILE,
        enabled: false,
      }),
    ).toBeUndefined();
  });

  it('keeps the default athlete coach profile empty and disabled so personal data never leaks to new users', () => {
    expect(DEFAULT_ATHLETE_COACH_PROFILE.enabled).toBe(false);
    expect(DEFAULT_ATHLETE_COACH_PROFILE.phaseAndGoal).toBe('');
    expect(DEFAULT_ATHLETE_COACH_PROFILE.injuryStatus).toBe('');
    expect(DEFAULT_ATHLETE_COACH_PROFILE.blacklistExercises).toBe('');
    expect(DEFAULT_ATHLETE_COACH_PROFILE.whitelistExercises).toBe('');
    expect(DEFAULT_ATHLETE_COACH_PROFILE.rpeDeloadRules).toBe('');
    expect(buildAthleteCoachContextPrompt(DEFAULT_ATHLETE_COACH_PROFILE)).toBeUndefined();
  });

  it('uses external added weights for all V2 Pull-Up and Neutral-Grip Pull-Up planned sets', () => {
    const plan = buildV2CyclePlanData();

    const findExercise = (
      weekNumber: number,
      dayNumber: number,
      exerciseNameEn: string,
    ) => {
      const week = plan.weeks.find((item) => item.weekNumber === weekNumber);
      const day = week?.days.find((item) => item.dayNumber === dayNumber);
      return day?.exercises.find((item) => item.exerciseNameEn === exerciseNameEn);
    };

    const w20PullUp = findExercise(1, 2, 'Pull-Up');
    expect(w20PullUp?.sets.map((set) => set.targetLoad)).toEqual([10, 10]);

    const w21NeutralGripPullUp = findExercise(2, 3, 'Neutral-Grip Pull-Up');
    expect(w21NeutralGripPullUp?.sets.map((set) => set.targetLoad)).toEqual([
      17.5,
      20,
      20,
    ]);

    const w23PullUp = findExercise(4, 2, 'Pull-Up');
    expect(w23PullUp?.sets.map((set) => set.targetLoad)).toEqual([22.5, 22.5, 22.5]);

    const pullUpVariantNames = new Set(['pull-up', 'neutral-grip pull-up']);
    const pullUpTargetLoads = plan.weeks
      .flatMap((week) => week.days.flatMap((day) => day.exercises))
      .filter((exercise) => pullUpVariantNames.has(exercise.exerciseNameEn.toLowerCase()))
      .flatMap((exercise) => exercise.sets.map((set) => set.targetLoad))
      .filter((load): load is number => load != null);

    expect(pullUpTargetLoads.length).toBeGreaterThan(0);
    expect(
      pullUpTargetLoads.every(
        (load) => load === 10 || load === 17.5 || load === 20 || load === 22.5,
      ),
    ).toBe(true);
    expect(pullUpTargetLoads.every((load) => load < 90)).toBe(true);
  });
});

describe('v14 -> v15 pull-up system-weight migration', () => {
  it('converts V2 planned sets/notes and W19 session sets/volume to external added weight', async () => {
    const db = await createV14Database();

    const pullUpId = await ensureExercise(db, {
      id: 'test-pull-up',
      nameEn: 'Pull-Up',
      nameZh: '正手负重引体',
    });
    const neutralGripPullUpId = await ensureExercise(db, {
      id: 'test-neutral-grip-pull-up',
      nameEn: 'Neutral-Grip Pull-Up',
      nameZh: '对握负重引体',
    });

    await seedV14V2PullUpData(db, pullUpId, neutralGripPullUpId);
    await seedV14W19PullUpSession(db, pullUpId);

    await runMigrations(db);

    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(CURRENT_SCHEMA_VERSION);

    const migratedPlannedSets = await db.getAllAsync<{
      target_load: number;
      base_target_load: number;
    }>(
      `SELECT ps.target_load, ps.base_target_load
       FROM planned_sets ps
       INNER JOIN planned_exercises pe ON pe.id = ps.planned_exercise_id
       INNER JOIN program_days pd ON pd.id = pe.program_day_id
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       INNER JOIN programs p ON p.id = pw.program_id
       INNER JOIN exercises e ON e.id = pe.exercise_id
       WHERE p.name = ?
         AND LOWER(e.name_en) IN ('pull-up', 'neutral-grip pull-up')`,
      [V2_CYCLE_PROGRAM_NAME],
    );

    expect(migratedPlannedSets).toHaveLength(8);
    expect(migratedPlannedSets.every((set) => set.target_load === 10)).toBe(true);
    expect(migratedPlannedSets.every((set) => set.base_target_load === 10)).toBe(true);

    const migratedPlannedExercise = await db.getFirstAsync<{ notes: string }>(
      `SELECT pe.notes
       FROM planned_exercises pe
       INNER JOIN program_days pd ON pd.id = pe.program_day_id
       INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
       INNER JOIN programs p ON p.id = pw.program_id
       INNER JOIN exercises e ON e.id = pe.exercise_id
       WHERE p.name = ?
         AND pw.week_number = 1
         AND pd.day_number = 2
         AND LOWER(e.name_en) = 'pull-up'
       LIMIT 1`,
      [V2_CYCLE_PROGRAM_NAME],
    );
    expect(migratedPlannedExercise?.notes).toBe(MIGRATED_V2_PULLUP_NOTE);

    const w19WorkoutSets = await db.getAllAsync<{
      planned_weight: number;
      actual_weight: number;
      notes: string;
    }>(
      `SELECT ws.planned_weight, ws.actual_weight, ws.notes
       FROM workout_sets ws
       INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
       INNER JOIN workout_sessions s ON s.id = we.workout_session_id
       INNER JOIN exercises e ON e.id = we.exercise_id
       WHERE s.notes LIKE '[Config W19 Day 2]%'
         AND LOWER(e.name_en) = 'pull-up'
       ORDER BY ws.set_number ASC`,
    );

    expect(w19WorkoutSets).toHaveLength(3);
    for (const workoutSet of w19WorkoutSets) {
      expect(workoutSet.planned_weight).toBe(20);
      expect(workoutSet.actual_weight).toBe(20);
      expect(workoutSet.notes).toBe(MIGRATED_W19_PULLUP_SET_NOTE);
    }

    const w19Session = await db.getFirstAsync<{ total_volume: number }>(
      `SELECT total_volume
       FROM workout_sessions
       WHERE notes LIKE '[Config W19 Day 2]%'
       LIMIT 1`,
    );
    expect(w19Session?.total_volume).toBe(20 * 6 * 3);
  });
});
