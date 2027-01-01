import { describe, expect, it, jest } from '@jest/globals';

jest.mock('sql.js', () => ({
  __esModule: true,
  default: require('sql.js/dist/sql-asm.js'),
}));

import initSqlJs from 'sql.js';

import { runMigrations } from '@/src/db/migrations';
import type { PowerLogDatabase } from '@/src/db/types';
import { addPlanAdjustmentHistory } from '@/src/repositories/planAdjustmentRepository';
import {
  buildInterventionBaselineMetrics,
  evaluateInterventionOutcome,
  evaluatePendingInterventions,
  getRecentInterventionOutcomes,
  type PlanAdjustmentProposal,
} from '@/src/services/planAdjustment';

function createSqlAdapter(rawDb: InstanceType<Awaited<ReturnType<typeof initSqlJs>>['Database']>): PowerLogDatabase {
  return {
    execAsync: async (sql) => { rawDb.exec(sql); },
    runAsync: async (sql, params = []) => {
      if (params.length > 0) rawDb.run(sql, params as never);
      else rawDb.run(sql);
      const res = rawDb.exec('SELECT last_insert_rowid(), changes()');
      const vals = res[0]?.values[0] ?? [0, 0];
      return { lastInsertRowId: Number(vals[0] ?? 0), changes: Number(vals[1] ?? 0) };
    },
    getFirstAsync: async <T>(sql: string, params: unknown[] = []) => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) stmt.bind(params as never);
        return stmt.step() ? (stmt.getAsObject() as unknown as T) : null;
      } finally {
        stmt.free();
      }
    },
    getAllAsync: async <T>(sql: string, params: unknown[] = []) => {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) stmt.bind(params as never);
        const rows: T[] = [];
        while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
        return rows;
      } finally {
        stmt.free();
      }
    },
  };
}

describe('interventionLedger', () => {
  it('captures baseline metrics and evaluates improved / worsened / pending outcomes', () => {
    const mockProposal = {
      scope: 'intra_week',
      mode: 'targeted_load',
      triggerSource: 'post_workout',
      programId: 'prog-1',
      readinessLevel: 'yellow',
      shouldPrompt: true,
      titleZh: 't',
      titleEn: 't',
      summaryZh: 'bench -5%',
      summaryEn: 'bench -5%',
      reasonCodes: ['rpe_overshoot'],
      usedAi: false,
      operations: [
        {
          kind: 'update_set',
          id: 'op-1',
          groupKey: 'g1',
          plannedSetId: 'ps-1',
          plannedExerciseId: 'pe-1',
          programDayId: 'pd-1',
          weekNumber: 1,
          dayNumber: 2,
          dayTitle: 'D2',
          scheduledDate: '2026-05-06',
          exerciseNameZh: '卧推',
          exerciseNameEn: 'Bench Press',
          liftFamily: 'bench',
          setNumber: 1,
          before: {} as never,
          after: {} as never,
          factor: 0.95,
          rpeDelta: -0.5,
          reasonZh: 'r',
          reasonEn: 'r',
        },
      ],
      signals: {
        programId: 'prog-1',
        currentWeek: 1,
        currentDay: 1,
        currentPhase: 'accumulation',
        referenceDate: '2026-05-04',
        analyzedSessionCount: 1,
        recentCompletionRate: 1,
        overallAvgRpe: 9.0,
        overallAvgRpeDeviation: 1.6,
        lastDeloadWeeksAgo: null,
        nutritionDeficitActive: false,
        consecutiveHighFatigueWeeks: 0,
        hasAnyPain: false,
        painNotes: [],
        byLiftFamily: {
          squat: { liftFamily: 'squat', completedSetCount: 0, avgRpe: null, avgRpeDeviation: null, missedRepSetCount: 0, hasPain: false, painNotes: [], sessionCount: 0, latestTopE1rm: null, baselineE1rm: null, e1rmTrendPct: null },
          bench: { liftFamily: 'bench', completedSetCount: 3, avgRpe: 9.1, avgRpeDeviation: 1.6, missedRepSetCount: 1, hasPain: false, painNotes: [], sessionCount: 1, latestTopE1rm: 120, baselineE1rm: null, e1rmTrendPct: null },
          deadlift: { liftFamily: 'deadlift', completedSetCount: 0, avgRpe: null, avgRpeDeviation: null, missedRepSetCount: 0, hasPain: false, painNotes: [], sessionCount: 0, latestTopE1rm: null, baselineE1rm: null, e1rmTrendPct: null },
          accessory: { liftFamily: 'accessory', completedSetCount: 0, avgRpe: null, avgRpeDeviation: null, missedRepSetCount: 0, hasPain: false, painNotes: [], sessionCount: 0, latestTopE1rm: null, baselineE1rm: null, e1rmTrendPct: null },
        },
        macroByLift: {} as never,
        muscleRecoveryByDate: {},
        macroRecommendations: [],
        readinessLevel: 'yellow',
        recommendedNextWeekMode: 'targeted_load',
        reasonCodes: ['rpe_overshoot'],
        headlineZh: 'h',
        headlineEn: 'h',
        reasonsZh: [],
        reasonsEn: [],
      },
    } as unknown as PlanAdjustmentProposal;

    const baseline = buildInterventionBaselineMetrics(
      mockProposal,
      mockProposal.operations,
      '2026-05-04T12:00:00.000Z',
    );
    expect(baseline.rpeDeviationByLift.bench).toBe(1.6);
    expect(baseline.missedRepsCount).toBe(1);
    expect(baseline.appliedLoadFactorAvg).toBe(0.95);
    expect(baseline.affectedLifts).toEqual(['bench']);

    const pending = evaluateInterventionOutcome(baseline, []);
    expect(pending.verdict).toBe('pending');

    const improved = evaluateInterventionOutcome(baseline, [
      {
        sessionId: 'ws-2',
        date: '2026-05-07',
        startedAt: '2026-05-07T10:00:00.000Z',
        liftFamily: 'bench',
        plannedReps: 5,
        actualReps: 5,
        plannedRpe: 7.5,
        actualRpe: 7.8,
        actualWeight: 95,
      },
    ]);
    expect(improved.verdict).toBe('improved');
    expect(improved.rpeDeviationBefore).toBe(1.6);
    expect(improved.rpeDeviationAfter).toBe(0.3);
    expect(improved.attributionZh).toContain('+1.6');
    expect(improved.attributionZh).toContain('+0.3');

    const worsened = evaluateInterventionOutcome(baseline, [
      {
        sessionId: 'ws-3',
        date: '2026-05-07',
        startedAt: '2026-05-07T10:00:00.000Z',
        liftFamily: 'bench',
        plannedReps: 5,
        actualReps: 3,
        plannedRpe: 7.5,
        actualRpe: 9.5,
        actualWeight: 95,
        setNotes: '[PAIN] shoulder tight',
      },
    ]);
    expect(worsened.verdict).toBe('worsened');
  });

  it('persists and evaluates pending interventions in SQLite', async () => {
    const SQL = await initSqlJs();
    const rawDb = new SQL.Database();
    const db = createSqlAdapter(rawDb);
    await runMigrations(db);

    // Ensure v23 ledger columns exist even if Track 4A-1 migration runs independently
    const cols = await db.getAllAsync<{ name: string }>('PRAGMA table_info(plan_adjustment_history)');
    if (!cols.some((c) => c.name === 'baseline_metrics_json')) {
      await db.execAsync(`
        ALTER TABLE plan_adjustment_history ADD COLUMN baseline_metrics_json TEXT;
        ALTER TABLE plan_adjustment_history ADD COLUMN outcome_metrics_json TEXT;
        ALTER TABLE plan_adjustment_history ADD COLUMN outcome_evaluated_at TEXT;
      `);
    }

    await db.runAsync(
      `INSERT INTO programs (id, name, type, goal, source, duration_weeks, includes_deload, created_at)
       VALUES ('prog-1', 'Test', 'strength', 'strength', 'manual', 4, 1, '2026-05-01T00:00:00Z')`,
    );
    await db.runAsync(
      `INSERT INTO exercises (id, name_en, name_zh, category, lift_family, role, muscle_groups, is_custom)
       VALUES ('ex-bench', 'Bench Press', '卧推', 'barbell', 'bench', 'competition', '["Chest","Triceps"]', 0)`,
    );

    await addPlanAdjustmentHistory(db, {
      id: 'hist-1',
      programId: 'prog-1',
      scope: 'intra_week',
      triggerSource: 'post_workout',
      mode: 'targeted_load',
      summaryText: 'Bench -5%',
      reasonCodesJson: '["rpe_overshoot"]',
      operationsJson: '[]',
      createdAt: '2026-05-04T12:00:00.000Z',
      baselineMetricsJson: JSON.stringify({
        capturedAt: '2026-05-04T12:00:00.000Z',
        referenceDate: '2026-05-04',
        scope: 'intra_week',
        mode: 'targeted_load',
        triggerType: 'post_workout',
        readinessLevel: 'yellow',
        overallAvgRpeDeviation: 1.5,
        rpeDeviationByLift: { bench: 1.5 },
        missedRepsCount: 0,
        e1rmByLift: { bench: 120 },
        affectedLifts: ['bench'],
        appliedDeltaSummary: 'Bench · -5%',
        appliedLoadFactorAvg: 0.95,
        setsUpdatedCount: 3,
        setsRemovedCount: 0,
      }),
    });

    await db.runAsync(
      `INSERT INTO workout_sessions (id, date, started_at, ended_at, duration_seconds, total_volume, completion_rate)
       VALUES ('ws-after', '2026-05-07', '2026-05-07T10:00:00Z', '2026-05-07T11:00:00Z', 3600, 3000, 1.0)`,
    );
    await db.runAsync(
      `INSERT INTO workout_exercises (id, workout_session_id, exercise_id, order_index)
       VALUES ('we-after', 'ws-after', 'ex-bench', 0)`,
    );
    await db.runAsync(
      `INSERT INTO workout_sets (id, workout_exercise_id, set_number, planned_reps, actual_reps, planned_rpe, actual_rpe, actual_weight, completed, is_warmup)
       VALUES ('set-after', 'we-after', 1, 5, 5, 8.0, 8.2, 95, 1, 0)`,
    );

    const evaluated = await evaluatePendingInterventions(db, 'prog-1', '2026-05-07T12:00:00Z');
    expect(evaluated).toHaveLength(1);
    expect(evaluated[0].outcome.verdict).toBe('improved');

    const summaries = await getRecentInterventionOutcomes(db, 'prog-1', 5);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].verdict).toBe('improved');
    expect(summaries[0].rpeDeviationBefore).toBe(1.5);
    expect(summaries[0].rpeDeviationAfter).toBe(0.2);

    rawDb.close();
  });
});
