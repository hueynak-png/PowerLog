import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs from 'sql.js';

import { notifyDatabasePersisted } from '@/src/db/persistenceEvents';
import { createTables } from '@/src/db/schema';
import { seedExercises } from '@/src/db/seedExercises';
import type { PowerLogDatabase } from '@/src/db/types';
import type { EvaluatedAchievement } from '@/src/lib/achievements';
import {
  getAchievementFacts,
  getEvaluatedAchievements,
  getNewlyUnlockedAchievementsForSession,
  invalidateAchievementsCache,
} from '@/src/repositories/achievementsRepository';
import {
  addWorkoutExercise,
  addWorkoutSet,
  createWorkoutSession,
} from '@/src/repositories/workoutRepository';

async function createMemoryDb(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const normalizeParams = (params: unknown[] = []) =>
    params.map((p) => (p === undefined ? null : p)) as never;

  const db: PowerLogDatabase = {
    execAsync: async (sql) => {
      rawDb.exec(sql);
    },
    runAsync: async (sql, params = []) => {
      rawDb.run(sql, normalizeParams(params));
      const res = rawDb.exec('SELECT last_insert_rowid() AS id, changes() AS ch');
      const row = res[0]?.values[0] ?? [0, 0];
      return { lastInsertRowId: Number(row[0]), changes: Number(row[1]) };
    },
    getFirstAsync: async <T,>(sql: string, params: unknown[] = []) => {
      const stmt = rawDb.prepare(sql);
      stmt.bind(normalizeParams(params));
      const hasRow = stmt.step();
      const row = hasRow ? (stmt.getAsObject() as T) : null;
      stmt.free();
      return row;
    },
    getAllAsync: async <T,>(sql: string, params: unknown[] = []) => {
      const stmt = rawDb.prepare(sql);
      stmt.bind(normalizeParams(params));
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      stmt.free();
      return rows;
    },
    withBatchAsync: async <T,>(fn: () => Promise<T>) => fn(),
  };

  await createTables(db);
  await seedExercises(db);
  return db;
}

async function getCompetitionExerciseId(
  db: PowerLogDatabase,
  lift: 'squat' | 'bench' | 'deadlift',
): Promise<string> {
  const row = await db.getFirstAsync<{ id: string }>(
    "SELECT id FROM exercises WHERE lift_family = ? AND role = 'competition' AND is_custom = 0 ORDER BY name_en LIMIT 1",
    [lift],
  );
  if (!row) {
    throw new Error(`No competition exercise found for ${lift}`);
  }
  return row.id;
}

async function getAccessoryExerciseId(db: PowerLogDatabase): Promise<string> {
  const row = await db.getFirstAsync<{ id: string }>(
    "SELECT id FROM exercises WHERE role != 'competition' AND is_custom = 0 ORDER BY name_en LIMIT 1",
  );
  if (!row) {
    throw new Error('No accessory exercise found');
  }
  return row.id;
}

async function createCompletedWorkoutSession(
  db: PowerLogDatabase,
  date: string,
  durationSeconds = 3600,
): Promise<{ id: string }> {
  const session = await createWorkoutSession(db, {
    date,
    startedAt: `${date}T08:00:00Z`,
    aiSummaryStatus: 'not_requested',
  });

  await db.runAsync(
    'UPDATE workout_sessions SET ended_at = ?, duration_seconds = ? WHERE id = ?',
    [`${date}T09:00:00Z`, durationSeconds, session.id],
  );

  return session;
}

interface SetSpec {
  weight: number;
  reps: number;
  rpe: number;
  completed?: boolean;
  isWarmup?: boolean;
}

async function addExerciseSets(
  db: PowerLogDatabase,
  sessionId: string,
  exerciseId: string,
  orderIndex: number,
  sets: SetSpec[],
): Promise<void> {
  const workoutExercise = await addWorkoutExercise(db, {
    workoutSessionId: sessionId,
    exerciseId,
    orderIndex,
  });

  for (let index = 0; index < sets.length; index += 1) {
    const spec = sets[index];
    await addWorkoutSet(db, {
      workoutExerciseId: workoutExercise.id,
      setNumber: index + 1,
      actualWeight: spec.weight,
      actualReps: spec.reps,
      actualRpe: spec.rpe,
      completed: spec.completed ?? true,
      isWarmup: spec.isWarmup ?? false,
    });
  }
}

function findBench100(
  achievements: EvaluatedAchievement[],
): EvaluatedAchievement | undefined {
  return achievements.find(
    (achievement) =>
      achievement.definition.group === 'plate_club' &&
      achievement.definition.liftKey === 'bench' &&
      achievement.definition.target === 100 &&
      achievement.definition.unit === 'kg',
  );
}

function findFirstSession(
  achievements: EvaluatedAchievement[],
): EvaluatedAchievement | undefined {
  return achievements.find(
    (achievement) =>
      achievement.definition.group === 'sessions' &&
      achievement.definition.target === 1 &&
      achievement.definition.unit === 'sessions',
  );
}

function findTenTonneAchievement(
  achievements: EvaluatedAchievement[],
): EvaluatedAchievement | undefined {
  return achievements.find((achievement) => {
    const { definition } = achievement;
    if (definition.group !== 'tonnage') {
      return false;
    }
    if (definition.unit === 'tonnes') {
      return definition.target === 10;
    }
    if (definition.unit === 'kg') {
      return definition.target === 10000;
    }
    return false;
  });
}

describe('achievementsRepository', () => {
  it('returns empty facts and zero unlocked milestones for an empty database', async () => {
    const db = await createMemoryDb();

    const facts = await getAchievementFacts(db, { athleteSex: 'male' });

    expect(facts.athleteSex).toBe('male');
    expect(facts.liftActualWeights).toEqual({
      squat: [],
      bench: [],
      deadlift: [],
    });
    expect(facts.liftReliableE1rms).toEqual({
      squat: [],
      bench: [],
      deadlift: [],
    });
    expect(facts.bodyweightHistory).toEqual([]);
    expect(facts.completedSessionDates).toEqual([]);
    expect(facts.sessionTonnageEvents).toEqual([]);
    expect(facts.weeklyBuckets).toEqual([]);

    const evaluated = await getEvaluatedAchievements(db, {
      referenceDate: '2026-01-31',
      athleteSex: 'male',
    });

    expect(evaluated.summary.unlockedCount).toBe(0);
    expect(evaluated.summary.totalCompletedSessions).toBe(0);
    expect(evaluated.summary.totalTonnageKg).toBe(0);
    expect(evaluated.summary.currentWeeklyStreak).toBe(0);
    expect(evaluated.summary.bestWeeklyStreak).toBe(0);
    expect(evaluated.achievements.every((achievement) => !achievement.unlocked)).toBe(true);
  });

  it('filters warmup, uncompleted, custom, and accessory sets from Big 3 facts while keeping accessory tonnage', async () => {
    const db = await createMemoryDb();
    const squatId = await getCompetitionExerciseId(db, 'squat');
    const benchId = await getCompetitionExerciseId(db, 'bench');
    const deadliftId = await getCompetitionExerciseId(db, 'deadlift');
    const accessoryId = await getAccessoryExerciseId(db);

    // Treat the seeded deadlift competition exercise as a custom exercise.
    // It must be excluded from Big 3 facts even though role = 'competition'.
    await db.runAsync('UPDATE exercises SET is_custom = 1 WHERE id = ?', [deadliftId]);

    const session = await createCompletedWorkoutSession(db, '2026-01-05');

    await addExerciseSets(db, session.id, squatId, 0, [
      { weight: 200, reps: 1, rpe: 8, completed: true, isWarmup: true },
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
      { weight: 150, reps: 1, rpe: 9, completed: false, isWarmup: false },
    ]);
    await addExerciseSets(db, session.id, benchId, 1, [
      { weight: 80, reps: 3, rpe: 8, completed: true, isWarmup: false },
    ]);
    await addExerciseSets(db, session.id, deadliftId, 2, [
      { weight: 250, reps: 1, rpe: 9, completed: true, isWarmup: false },
    ]);
    await addExerciseSets(db, session.id, accessoryId, 3, [
      { weight: 50, reps: 10, rpe: 8, completed: true, isWarmup: false },
    ]);

    const facts = await getAchievementFacts(db, { athleteSex: 'male' });

    expect(facts.liftActualWeights.squat).toEqual([
      { date: '2026-01-05', value: 100 },
    ]);
    expect(facts.liftActualWeights.bench).toEqual([
      { date: '2026-01-05', value: 80 },
    ]);
    expect(facts.liftActualWeights.deadlift).toEqual([]);

    expect(facts.liftReliableE1rms.squat).toHaveLength(1);
    expect(facts.liftReliableE1rms.squat[0]?.value ?? 0).toBeGreaterThan(100);
    expect(facts.liftReliableE1rms.deadlift).toEqual([]);

    expect(facts.completedSessionDates).toEqual(['2026-01-05']);
    expect(facts.sessionTonnageEvents).toEqual([
      { date: '2026-01-05', value: 1490 },
    ]);
    expect(facts.weeklyBuckets).toEqual([
      {
        weekStart: '2026-01-05',
        completedSessions: 1,
        restDays: 0,
        lastSessionDate: '2026-01-05',
      },
    ]);

    const evaluated = await getEvaluatedAchievements(db, {
      referenceDate: '2026-01-10',
      athleteSex: 'male',
    });

    // Squat 100 + Bench 80 are included; custom Deadlift 250 is excluded, so
    // SBD Total is incomplete (peakSbdTotalKg = 0) while partial progress reflects Squat+Bench only.
    expect(evaluated.summary.peakSbdTotalKg).toBe(0);
    const sbd300 = evaluated.achievements.find((item) => item.definition.id === 'sbd_300');
    expect(sbd300?.unlocked).toBe(false);
    expect(sbd300?.currentValue).toBeGreaterThanOrEqual(180);
    expect(sbd300?.currentValue).toBeLessThan(260);
    expect(evaluated.summary.totalTonnageKg).toBe(1490);
  });

  it('excludes draft and zero-duration sessions from completed session counts and weekly buckets', async () => {
    const db = await createMemoryDb();
    const squatId = await getCompetitionExerciseId(db, 'squat');

    const completed = await createCompletedWorkoutSession(db, '2026-01-05');
    await addExerciseSets(db, completed.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const draft = await createWorkoutSession(db, {
      date: '2026-01-06',
      startedAt: '2026-01-06T08:00:00Z',
      aiSummaryStatus: 'not_requested',
    });
    await db.runAsync('UPDATE workout_sessions SET ended_at = NULL WHERE id = ?', [
      draft.id,
    ]);
    await addExerciseSets(db, draft.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const zeroDuration = await createWorkoutSession(db, {
      date: '2026-01-07',
      startedAt: '2026-01-07T08:00:00Z',
      aiSummaryStatus: 'not_requested',
    });
    await db.runAsync(
      'UPDATE workout_sessions SET ended_at = ?, duration_seconds = 0 WHERE id = ?',
      ['2026-01-07T09:00:00Z', zeroDuration.id],
    );
    await addExerciseSets(db, zeroDuration.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const facts = await getAchievementFacts(db, { athleteSex: 'male' });

    expect(facts.completedSessionDates).toEqual(['2026-01-05']);
    expect(facts.sessionTonnageEvents).toEqual([
      { date: '2026-01-05', value: 500 },
    ]);
    expect(facts.weeklyBuckets).toEqual([
      {
        weekStart: '2026-01-05',
        completedSessions: 1,
        restDays: 0,
        lastSessionDate: '2026-01-05',
      },
    ]);

    const evaluated = await getEvaluatedAchievements(db, {
      referenceDate: '2026-01-10',
      athleteSex: 'male',
    });

    expect(evaluated.summary.totalCompletedSessions).toBe(1);
    expect(evaluated.summary.totalTonnageKg).toBe(500);
  });

  it('includes rest_days in weekly buckets so a recovery week preserves the weekly streak', async () => {
    const db = await createMemoryDb();
    const squatId = await getCompetitionExerciseId(db, 'squat');

    const firstSessionA = await createCompletedWorkoutSession(db, '2026-01-05');
    await addExerciseSets(db, firstSessionA.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);
    const firstSessionB = await createCompletedWorkoutSession(db, '2026-01-08');
    await addExerciseSets(db, firstSessionB.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const restDates = [
      '2026-01-12',
      '2026-01-13',
      '2026-01-14',
      '2026-01-15',
      '2026-01-16',
    ];
    for (const date of restDates) {
      await db.runAsync(
        'INSERT OR IGNORE INTO rest_days (date, reason, created_at) VALUES (?, ?, ?)',
        [date, 'recovery', `${date}T00:00:00Z`],
      );
    }

    const secondSessionA = await createCompletedWorkoutSession(db, '2026-01-19');
    await addExerciseSets(db, secondSessionA.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);
    const secondSessionB = await createCompletedWorkoutSession(db, '2026-01-22');
    await addExerciseSets(db, secondSessionB.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const facts = await getAchievementFacts(db, { athleteSex: 'male' });

    expect(facts.weeklyBuckets).toEqual([
      {
        weekStart: '2026-01-05',
        completedSessions: 2,
        restDays: 0,
        lastSessionDate: '2026-01-08',
      },
      {
        weekStart: '2026-01-12',
        completedSessions: 0,
        restDays: 5,
      },
      {
        weekStart: '2026-01-19',
        completedSessions: 2,
        restDays: 0,
        lastSessionDate: '2026-01-22',
      },
    ]);

    const evaluated = await getEvaluatedAchievements(db, {
      referenceDate: '2026-01-25',
      athleteSex: 'male',
    });

    // Protected recovery week preserves the streak without inflating it: 1 + (bridge) + 1 = 2.
    expect(evaluated.summary.currentWeeklyStreak).toBe(2);
    expect(evaluated.summary.bestWeeklyStreak).toBe(2);
  });

  it('detects milestones unlocked by a session (Bench 100kg, 1st session, 10t tonnage)', async () => {
    const db = await createMemoryDb();
    const benchId = await getCompetitionExerciseId(db, 'bench');
    const accessoryId = await getAccessoryExerciseId(db);

    const session = await createCompletedWorkoutSession(db, '2026-01-10');

    await addExerciseSets(db, session.id, benchId, 0, [
      { weight: 100, reps: 1, rpe: 9, completed: true, isWarmup: false },
    ]);

    // 5 x (200kg x 10) = 10,000kg of accessory tonnage, plus 100kg bench.
    await addExerciseSets(db, session.id, accessoryId, 1, [
      { weight: 200, reps: 10, rpe: 8, completed: true, isWarmup: false },
      { weight: 200, reps: 10, rpe: 8, completed: true, isWarmup: false },
      { weight: 200, reps: 10, rpe: 8, completed: true, isWarmup: false },
      { weight: 200, reps: 10, rpe: 8, completed: true, isWarmup: false },
      { weight: 200, reps: 10, rpe: 8, completed: true, isWarmup: false },
    ]);

    const newlyUnlocked = await getNewlyUnlockedAchievementsForSession(
      db,
      session.id,
      {
        referenceDate: '2026-01-20',
        athleteSex: 'male',
      },
    );

    expect(findBench100(newlyUnlocked)).toBeDefined();
    expect(findFirstSession(newlyUnlocked)).toBeDefined();
    expect(findTenTonneAchievement(newlyUnlocked)).toBeDefined();
    expect(newlyUnlocked.every((achievement) => achievement.unlocked)).toBe(true);
  });

  it('does not report milestones already earned in earlier sessions', async () => {
    const db = await createMemoryDb();
    const squatId = await getCompetitionExerciseId(db, 'squat');
    const benchId = await getCompetitionExerciseId(db, 'bench');

    const earlierSession = await createCompletedWorkoutSession(db, '2026-01-05');
    await addExerciseSets(db, earlierSession.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const currentSession = await createCompletedWorkoutSession(db, '2026-01-10');
    await addExerciseSets(db, currentSession.id, benchId, 0, [
      { weight: 100, reps: 1, rpe: 9, completed: true, isWarmup: false },
    ]);

    const newlyUnlocked = await getNewlyUnlockedAchievementsForSession(
      db,
      currentSession.id,
      {
        referenceDate: '2026-01-20',
        athleteSex: 'male',
      },
    );

    expect(findBench100(newlyUnlocked)).toBeDefined();
    expect(findFirstSession(newlyUnlocked)).toBeUndefined();

    const evaluated = await getEvaluatedAchievements(db, {
      referenceDate: '2026-01-20',
      athleteSex: 'male',
    });

    expect(findFirstSession(evaluated.achievements)?.unlocked).toBe(true);
  });

  it('refreshes cached evaluations after explicit invalidation or persistence notification', async () => {
    const db = await createMemoryDb();
    const squatId = await getCompetitionExerciseId(db, 'squat');
    const options = {
      referenceDate: '2026-01-20',
      athleteSex: 'male' as const,
    };

    const initial = await getEvaluatedAchievements(db, options);
    expect(initial.summary.totalCompletedSessions).toBe(0);
    expect(initial.summary.unlockedCount).toBe(0);

    const firstSession = await createCompletedWorkoutSession(db, '2026-01-10');
    await addExerciseSets(db, firstSession.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const stillCached = await getEvaluatedAchievements(db, options);
    expect(stillCached).toBe(initial);
    expect(stillCached.summary.totalCompletedSessions).toBe(0);

    invalidateAchievementsCache();

    const refreshed = await getEvaluatedAchievements(db, options);
    expect(refreshed).not.toBe(initial);
    expect(refreshed.summary.totalCompletedSessions).toBe(1);
    expect(refreshed.summary.totalTonnageKg).toBe(500);
    expect(refreshed.summary.unlockedCount).toBeGreaterThan(0);

    const secondSession = await createCompletedWorkoutSession(db, '2026-01-12');
    await addExerciseSets(db, secondSession.id, squatId, 0, [
      { weight: 100, reps: 5, rpe: 8, completed: true, isWarmup: false },
    ]);

    const beforeNotify = await getEvaluatedAchievements(db, options);
    expect(beforeNotify).toBe(refreshed);
    expect(beforeNotify.summary.totalCompletedSessions).toBe(1);

    await notifyDatabasePersisted();

    const afterNotify = await getEvaluatedAchievements(db, options);
    expect(afterNotify).not.toBe(refreshed);
    expect(afterNotify.summary.totalCompletedSessions).toBe(2);
    expect(afterNotify.summary.totalTonnageKg).toBe(1000);
  });
});
