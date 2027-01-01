import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

jest.mock('@/src/lib/uuid', () => {
  let counter = 0;
  return {
    __esModule: true,
    default: () => `test-id-${++counter}`,
  };
});

import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';

import { CURRENT_SCHEMA_VERSION, runMigrations } from '@/src/db/migrations';
import { createTables } from '@/src/db/schema';
import type { PowerLogDatabase } from '@/src/db/types';
import type {
  FormAiFeedback,
  FormLiftFamily,
  SetFormAnalysisRecord,
} from '@/src/domain/types';
import {
  aggregateFormTrends,
  aggregateFormTrendsByDateRange,
  deleteFormAnalysis,
  getFormAnalysesByDateRange,
  getFormAnalysesBySession,
  getFormAnalysesForSession,
  getFormAnalysisBySetId,
  getMatchedFormAnalysesForAnalytics,
  saveSetFormAnalysis,
  updateSetFormAnalysisAiFeedback,
} from '@/src/repositories/formAnalysisRepository';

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

async function createFreshDatabase(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const db = createSqlJsAdapter(rawDb);

  await createTables(db);

  return db;
}

async function createV18Database(): Promise<PowerLogDatabase> {
  const SQL = await initSqlJs();
  const rawDb = new SQL.Database();
  const db = createSqlJsAdapter(rawDb);

  await db.execAsync(`
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);
`);

  await db.runAsync('INSERT INTO schema_version (version) VALUES (?)', [18]);

  return db;
}

const SQUAT = 'squat' as unknown as FormLiftFamily;
const DEADLIFT = 'deadlift' as unknown as FormLiftFamily;
const DEFAULT_SOURCE = 'live' as unknown as SetFormAnalysisRecord['source'];

type SaveFormAnalysisInput = Parameters<typeof saveSetFormAnalysis>[1];

const makeRecord = (
  overrides: Partial<SetFormAnalysisRecord> = {},
): SetFormAnalysisRecord => ({
  id: 'analysis-default',
  workoutSetId: 'set-default',
  workoutSessionId: 'session-default',
  exerciseId: 'exercise-default',
  exerciseNameEn: 'Back Squat',
  exerciseNameZh: '深蹲',
  liftFamily: SQUAT,
  analyzedAt: '2026-06-01T08:00:00.000Z',
  analyzedDate: '2026-06-01',
  source: DEFAULT_SOURCE,
  weightKg: 100,
  repCount: 5,
  velocityLossPct: 10,
  calibrated: true,
  firstRepMcvMs: 0.5,
  lastRepMcvMs: 0.45,
  suggestedRpe: 7.5,
  actualRpeAtSave: 8,
  depthPassRate: 1,
  avgTorsoLeanDeg: 5,
  maxBarDriftNorm: 0.1,
  flagSummary: {},
  reps: [],
  aiFeedback: null,
  ...overrides,
});

const toSaveInput = (record: SetFormAnalysisRecord): SaveFormAnalysisInput => ({
  workoutSetId: record.workoutSetId,
  workoutSessionId: record.workoutSessionId,
  exerciseId: record.exerciseId,
  exerciseNameEn: record.exerciseNameEn,
  exerciseNameZh: record.exerciseNameZh,
  liftFamily: record.liftFamily,
  analyzedAt: record.analyzedAt,
  analyzedDate: record.analyzedDate,
  source: record.source,
  weightKg: record.weightKg,
  repCount: record.repCount,
  velocityLossPct: record.velocityLossPct,
  calibrated: record.calibrated,
  firstRepMcvMs: record.firstRepMcvMs,
  lastRepMcvMs: record.lastRepMcvMs,
  suggestedRpe: record.suggestedRpe,
  actualRpeAtSave: record.actualRpeAtSave,
  depthPassRate: record.depthPassRate,
  avgTorsoLeanDeg: record.avgTorsoLeanDeg,
  maxBarDriftNorm: record.maxBarDriftNorm,
  flagSummary: record.flagSummary,
  reps: record.reps,
  aiFeedback: record.aiFeedback,
  trackingMode: record.trackingMode,
  avgConfidence: record.avgConfidence,
  warnings: record.warnings,
});

describe('formAnalysisRepository migrations', () => {
  it('creates set_form_analyses and bumps schema_version to CURRENT_SCHEMA_VERSION', async () => {
    const db = await createV18Database();

    await runMigrations(db);

    const versionRow = await db.getFirstAsync<{ version: number }>(
      'SELECT version FROM schema_version ORDER BY version DESC LIMIT 1',
    );
    expect(versionRow?.version).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBe(23);

    const tableRow = await db.getFirstAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'set_form_analyses'",
    );
    expect(tableRow?.name).toBe('set_form_analyses');

    const columns = await db.getAllAsync<{ name: string }>(
      'PRAGMA table_info(set_form_analyses)',
    );
    const columnNames = columns.map((column) => column.name);

    expect(columnNames).toEqual(
      expect.arrayContaining([
        'id',
        'workout_set_id',
        'workout_session_id',
        'exercise_id',
        'exercise_name_en',
        'exercise_name_zh',
        'lift_family',
        'analyzed_at',
        'analyzed_date',
        'source',
        'weight_kg',
        'rep_count',
        'velocity_loss_pct',
        'calibrated',
        'first_rep_mcv_ms',
        'last_rep_mcv_ms',
        'suggested_rpe',
        'actual_rpe_at_save',
        'depth_pass_rate',
        'avg_torso_lean_deg',
        'max_bar_drift_norm',
        'flag_summary_json',
        'reps_json',
        'ai_feedback_json',
        'tracking_mode',
        'avg_confidence',
        'warnings_json',
      ]),
    );
  });
});

describe('formAnalysisRepository persistence', () => {
  it('inserts and upserts by workoutSetId while creating separate standalone rows', async () => {
    const db = await createFreshDatabase();

    const first = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: 'set-upsert-1',
          workoutSessionId: 'session-upsert-1',
          analyzedAt: '2026-06-01T08:00:00.000Z',
          analyzedDate: '2026-06-01',
          weightKg: 100,
          repCount: 5,
          velocityLossPct: 10,
          depthPassRate: 0.9,
          avgTorsoLeanDeg: 5,
          suggestedRpe: 7,
          actualRpeAtSave: 7.5,
          flagSummary: { depth_shallow: 1 },
        }),
      ),
    );

    expect(first.id).toBeTruthy();
    expect(first.workoutSetId).toBe('set-upsert-1');
    expect(first.weightKg).toBe(100);

    const feedback = {
      overall: 'Solid bar path',
      cues: ['brace', 'drive'],
    } as unknown as FormAiFeedback;

    const second = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: 'set-upsert-1',
          workoutSessionId: 'session-upsert-1',
          analyzedAt: '2026-06-01T09:00:00.000Z',
          analyzedDate: '2026-06-01',
          weightKg: 105,
          repCount: 4,
          velocityLossPct: 15,
          depthPassRate: 1,
          avgTorsoLeanDeg: 4,
          suggestedRpe: 8,
          actualRpeAtSave: 8.5,
          flagSummary: { depth_shallow: 2, butt_wink: 1 },
          aiFeedback: feedback,
        }),
      ),
    );

    expect(second.id).toBe(first.id);

    const upserted = await getFormAnalysisBySetId(db, 'set-upsert-1');
    expect(upserted?.id).toBe(first.id);
    expect(upserted?.weightKg).toBe(105);
    expect(upserted?.repCount).toBe(4);
    expect(upserted?.velocityLossPct).toBe(15);
    expect(upserted?.depthPassRate).toBe(1);
    expect(upserted?.avgTorsoLeanDeg).toBe(4);
    expect(upserted?.flagSummary).toEqual({ depth_shallow: 2, butt_wink: 1 });
    expect(upserted?.aiFeedback).toEqual(feedback);

    const upsertCount = await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM set_form_analyses WHERE workout_set_id = ?',
      ['set-upsert-1'],
    );
    expect(upsertCount?.count).toBe(1);

    const standaloneFirst = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: null,
          workoutSessionId: null,
          analyzedAt: '2026-06-04T08:00:00.000Z',
          analyzedDate: '2026-06-04',
          weightKg: 60,
          repCount: 8,
        }),
      ),
    );

    const standaloneSecond = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: null,
          workoutSessionId: null,
          analyzedAt: '2026-06-04T09:00:00.000Z',
          analyzedDate: '2026-06-04',
          weightKg: 65,
          repCount: 6,
        }),
      ),
    );

    expect(standaloneSecond.id).not.toBe(standaloneFirst.id);

    const standaloneRows = await db.getAllAsync<{
      id: string;
      workout_set_id: string | null;
    }>(
      `SELECT id, workout_set_id FROM set_form_analyses
       WHERE workout_set_id IS NULL
       ORDER BY analyzed_at ASC`,
    );

    expect(standaloneRows).toHaveLength(2);
    expect(standaloneRows.map((row) => row.id)).toEqual([
      standaloneFirst.id,
      standaloneSecond.id,
    ]);
    expect(standaloneRows.every((row) => row.workout_set_id === null)).toBe(true);
  });

  it('updates ai feedback, queries by set/session/date range, and deletes analyses', async () => {
    const db = await createFreshDatabase();

    const recordA = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: 'set-query-a',
          workoutSessionId: 'session-query-1',
          analyzedAt: '2026-06-01T08:00:00.000Z',
          analyzedDate: '2026-06-01',
          weightKg: 100,
          repCount: 5,
        }),
      ),
    );

    const recordB = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: 'set-query-b',
          workoutSessionId: 'session-query-1',
          analyzedAt: '2026-06-01T09:00:00.000Z',
          analyzedDate: '2026-06-01',
          weightKg: 105,
          repCount: 4,
        }),
      ),
    );

    const recordC = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: 'set-query-c',
          workoutSessionId: 'session-query-2',
          analyzedAt: '2026-06-03T08:00:00.000Z',
          analyzedDate: '2026-06-03',
          weightKg: 110,
          repCount: 3,
        }),
      ),
    );

    const recordD = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: 'set-query-d',
          workoutSessionId: 'session-query-3',
          analyzedAt: '2026-06-05T08:00:00.000Z',
          analyzedDate: '2026-06-05',
          weightKg: 115,
          repCount: 2,
        }),
      ),
    );

    const feedback = {
      overall: 'Good control',
      priorityCues: ['keep chest up'],
    } as unknown as FormAiFeedback;

    await updateSetFormAnalysisAiFeedback(db, recordA.id, feedback);

    const fetchedA = await getFormAnalysisBySetId(db, 'set-query-a');
    expect(fetchedA).not.toBeNull();
    expect(fetchedA?.id).toBe(recordA.id);
    expect(fetchedA?.aiFeedback).toEqual(feedback);
    expect(fetchedA?.weightKg).toBe(100);
    expect(fetchedA?.repCount).toBe(5);

    const sessionRecords = await getFormAnalysesBySession(db, 'session-query-1');
    expect(sessionRecords.map((record) => record.workoutSetId)).toEqual([
      'set-query-a',
      'set-query-b',
    ]);
    expect(sessionRecords.map((record) => record.id)).toEqual([
      recordA.id,
      recordB.id,
    ]);

    const rangeRecords = await getFormAnalysesByDateRange(
      db,
      '2026-06-01',
      '2026-06-03',
    );
    expect(rangeRecords.map((record) => record.workoutSetId)).toEqual([
      'set-query-a',
      'set-query-b',
      'set-query-c',
    ]);
    expect(rangeRecords.map((record) => record.id)).toEqual([
      recordA.id,
      recordB.id,
      recordC.id,
    ]);

    await deleteFormAnalysis(db, recordA.id);

    expect(await getFormAnalysisBySetId(db, 'set-query-a')).toBeNull();
    expect(
      (await getFormAnalysesBySession(db, 'session-query-1')).map(
        (record) => record.id,
      ),
    ).toEqual([recordB.id]);

    expect(
      (
        await getFormAnalysesByDateRange(db, '2026-06-01', '2026-06-03')
      ).map((record) => record.workoutSetId),
    ).toEqual(['set-query-b', 'set-query-c']);

    expect(await getFormAnalysisBySetId(db, 'set-query-d')).not.toBeNull();
    expect(recordD.workoutSetId).toBe('set-query-d');
  });
});

describe('formAnalysisRepository trend aggregation', () => {
  it('aggregates squat and deadlift trends across a date range', async () => {
    const db = await createFreshDatabase();

    const inRangeRecords: SetFormAnalysisRecord[] = [
      makeRecord({
        id: 'squat-1',
        workoutSetId: 'set-squat-1',
        workoutSessionId: 'session-squat-1',
        exerciseId: 'ex-squat',
        exerciseNameEn: 'Back Squat',
        exerciseNameZh: '深蹲',
        liftFamily: SQUAT,
        analyzedAt: '2026-06-01T08:00:00.000Z',
        analyzedDate: '2026-06-01',
        weightKg: 100,
        repCount: 5,
        velocityLossPct: 8,
        depthPassRate: 1,
        avgTorsoLeanDeg: 4,
        suggestedRpe: 7,
        actualRpeAtSave: 7.5,
        flagSummary: { depth_shallow: 2, butt_wink: 1 },
        lastRepMcvMs: 0.4,
      }),
      makeRecord({
        id: 'squat-2',
        workoutSetId: 'set-squat-2',
        workoutSessionId: 'session-squat-2',
        exerciseId: 'ex-squat',
        exerciseNameEn: 'Back Squat',
        exerciseNameZh: '深蹲',
        liftFamily: SQUAT,
        analyzedAt: '2026-06-03T08:00:00.000Z',
        analyzedDate: '2026-06-03',
        weightKg: 105,
        repCount: 5,
        velocityLossPct: 12,
        depthPassRate: 0.8,
        avgTorsoLeanDeg: 6,
        suggestedRpe: 7.5,
        actualRpeAtSave: 8,
        flagSummary: { depth_shallow: 1, butt_wink: 2 },
        lastRepMcvMs: 0.35,
      }),
      makeRecord({
        id: 'squat-3',
        workoutSetId: 'set-squat-3',
        workoutSessionId: 'session-squat-3',
        exerciseId: 'ex-squat',
        exerciseNameEn: 'Back Squat',
        exerciseNameZh: '深蹲',
        liftFamily: SQUAT,
        analyzedAt: '2026-06-05T08:00:00.000Z',
        analyzedDate: '2026-06-05',
        weightKg: 110,
        repCount: 4,
        velocityLossPct: 16,
        depthPassRate: 0.6,
        avgTorsoLeanDeg: 8,
        suggestedRpe: 8,
        actualRpeAtSave: 8.5,
        flagSummary: { depth_shallow: 3, knee_valgus: 1 },
        lastRepMcvMs: 0.3,
      }),
      makeRecord({
        id: 'deadlift-1',
        workoutSetId: 'set-deadlift-1',
        workoutSessionId: 'session-deadlift-1',
        exerciseId: 'ex-deadlift',
        exerciseNameEn: 'Conventional Deadlift',
        exerciseNameZh: '硬拉',
        liftFamily: DEADLIFT,
        analyzedAt: '2026-06-02T08:00:00.000Z',
        analyzedDate: '2026-06-02',
        weightKg: 140,
        repCount: 3,
        velocityLossPct: 10,
        depthPassRate: null,
        avgTorsoLeanDeg: 10,
        suggestedRpe: 7.5,
        actualRpeAtSave: 8,
        flagSummary: { bar_drift: 4, rounded_back: 2 },
        lastRepMcvMs: 0.25,
      }),
      makeRecord({
        id: 'deadlift-2',
        workoutSetId: 'set-deadlift-2',
        workoutSessionId: 'session-deadlift-2',
        exerciseId: 'ex-deadlift',
        exerciseNameEn: 'Conventional Deadlift',
        exerciseNameZh: '硬拉',
        liftFamily: DEADLIFT,
        analyzedAt: '2026-06-06T08:00:00.000Z',
        analyzedDate: '2026-06-06',
        weightKg: 150,
        repCount: 3,
        velocityLossPct: 14,
        depthPassRate: null,
        avgTorsoLeanDeg: 12,
        suggestedRpe: 8,
        actualRpeAtSave: 8,
        flagSummary: { bar_drift: 2, rounded_back: 1 },
        lastRepMcvMs: 0.22,
      }),
    ];

    const outsideRecord = makeRecord({
      id: 'squat-outside',
      workoutSetId: 'set-squat-outside',
      workoutSessionId: 'session-squat-outside',
      exerciseId: 'ex-squat',
      exerciseNameEn: 'Back Squat',
      exerciseNameZh: '深蹲',
      liftFamily: SQUAT,
      analyzedAt: '2026-06-10T08:00:00.000Z',
      analyzedDate: '2026-06-10',
      weightKg: 200,
      repCount: 10,
      velocityLossPct: 30,
      depthPassRate: 0.2,
      avgTorsoLeanDeg: 20,
      suggestedRpe: 9,
      actualRpeAtSave: 10,
      flagSummary: { depth_shallow: 10 },
    });

    for (const record of [...inRangeRecords, outsideRecord]) {
      await saveSetFormAnalysis(db, toSaveInput(record));
    }

    const trends = aggregateFormTrends(inRangeRecords);
    expect(trends).toHaveLength(2);

    const squatTrend = trends.find((trend) => trend.liftFamily === SQUAT);
    const deadliftTrend = trends.find((trend) => trend.liftFamily === DEADLIFT);

    expect(squatTrend).toBeDefined();
    expect(deadliftTrend).toBeDefined();

    expect(squatTrend!.exerciseNameEn).toBe('Back Squat');
    expect(squatTrend!.exerciseNameZh).toBe('深蹲');
    expect(squatTrend!.analyzedSets).toBe(3);
    expect(squatTrend!.totalReps).toBe(14);
    expect(squatTrend!.avgWeightKg).toBe(105);
    expect(squatTrend!.avgVelocityLossPct).toBe(12);
    expect(squatTrend!.firstHalfAvgVlPct).toBe(8);
    expect(squatTrend!.secondHalfAvgVlPct).toBe(14);
    expect(squatTrend!.depthPassRate).toBe(0.8);
    expect(squatTrend!.avgTorsoLeanDeg).toBe(6);
    expect(squatTrend!.avgRpeDelta).toBe(0.5);
    expect(squatTrend!.avgLastRepMcvMs).toBe(0.35);
    expect(squatTrend!.topFlags).toEqual([
      { flag: 'depth_shallow', count: 6 },
      { flag: 'butt_wink', count: 3 },
      { flag: 'knee_valgus', count: 1 },
    ]);

    expect(deadliftTrend!.exerciseNameEn).toBe('Conventional Deadlift');
    expect(deadliftTrend!.exerciseNameZh).toBe('硬拉');
    expect(deadliftTrend!.analyzedSets).toBe(2);
    expect(deadliftTrend!.totalReps).toBe(6);
    expect(deadliftTrend!.avgWeightKg).toBe(145);
    expect(deadliftTrend!.avgVelocityLossPct).toBe(12);
    expect(deadliftTrend!.firstHalfAvgVlPct).toBe(10);
    expect(deadliftTrend!.secondHalfAvgVlPct).toBe(14);
    expect(deadliftTrend!.depthPassRate).toBeNull();
    expect(deadliftTrend!.avgTorsoLeanDeg).toBe(11);
    expect(deadliftTrend!.avgRpeDelta).toBe(0.3);
    expect(deadliftTrend!.topFlags).toEqual([
      { flag: 'bar_drift', count: 6 },
      { flag: 'rounded_back', count: 3 },
    ]);

    const byRangeTrends = await aggregateFormTrendsByDateRange(
      db,
      '2026-06-01',
      '2026-06-07',
    );

    expect(byRangeTrends).toHaveLength(2);

    const byRangeSquat = byRangeTrends.find(
      (trend) => trend.liftFamily === SQUAT,
    );
    const byRangeDeadlift = byRangeTrends.find(
      (trend) => trend.liftFamily === DEADLIFT,
    );

    expect(byRangeSquat).toBeDefined();
    expect(byRangeDeadlift).toBeDefined();

    expect(byRangeSquat).toEqual(squatTrend);
    expect(byRangeDeadlift).toEqual(deadliftTrend);
    expect(byRangeSquat!.analyzedSets).toBe(3);
    expect(byRangeSquat!.totalReps).toBe(14);
  });
});

describe('formAnalysisRepository v23 provenance & matched analytics queries', () => {
  it('persists trackingMode, avgConfidence, warnings and exposes getFormAnalysesForSession & getMatchedFormAnalysesForAnalytics', async () => {
    const db = await createFreshDatabase();

    await db.runAsync(
      `INSERT INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, equipment, is_custom)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['ex-sq', 'Back Squat', '深蹲', 'barbell', 'squat', 'competition', '["quads"]', 'barbell', 0],
    );
    await db.runAsync(
      `INSERT INTO workout_sessions (id, date, started_at, ai_summary_status)
       VALUES (?, ?, ?, ?)`,
      ['sess-v23', '2026-06-10', '2026-06-10T09:00:00.000Z', 'not_requested'],
    );
    await db.runAsync(
      `INSERT INTO workout_exercises (id, workout_session_id, exercise_id, order_index)
       VALUES (?, ?, ?, ?)`,
      ['we-v23', 'sess-v23', 'ex-sq', 0],
    );
    await db.runAsync(
      `INSERT INTO workout_sets (id, workout_exercise_id, set_number, actual_weight, actual_reps, actual_rpe, vbt_suggested_rpe, completed, is_warmup)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['set-v23-1', 'we-v23', 1, 140, 5, 7.5, 8.5, 1, 0],
    );

    const saved = await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: 'set-v23-1',
          workoutSessionId: 'sess-v23',
          exerciseId: 'ex-sq',
          suggestedRpe: 8.5,
          actualRpeAtSave: null,
          trackingMode: 'barbell',
          avgConfidence: 0.91,
          warnings: ['slight_occlusion_rep_4'],
        }),
      ),
    );

    expect(saved.trackingMode).toBe('barbell');
    expect(saved.avgConfidence).toBe(0.91);
    expect(saved.warnings).toEqual(['slight_occlusion_rep_4']);

    // Unmatched record (no athlete RPE) should not appear in matched analytics query.
    await saveSetFormAnalysis(
      db,
      toSaveInput(
        makeRecord({
          workoutSetId: null,
          workoutSessionId: 'sess-v23',
          suggestedRpe: 8.0,
          actualRpeAtSave: null,
          trackingMode: 'pose',
          avgConfidence: 0.8,
          warnings: [],
        }),
      ),
    );

    const sessionRecords = await getFormAnalysesForSession(db, 'sess-v23');
    expect(sessionRecords).toHaveLength(2);
    expect(sessionRecords[0]).toMatchObject({
      trackingMode: 'barbell',
      avgConfidence: 0.91,
      warnings: ['slight_occlusion_rep_4'],
    });

    const matched = await getMatchedFormAnalysesForAnalytics(db, 50);
    expect(matched).toHaveLength(1);
    expect(matched[0]).toMatchObject({
      workoutSetId: 'set-v23-1',
      suggestedRpe: 8.5,
      actualRpeAtSave: 7.5, // hydrated from linked workout_sets.actual_rpe
      trackingMode: 'barbell',
      avgConfidence: 0.91,
      warnings: ['slight_occlusion_rep_4'],
    });
  });
});
