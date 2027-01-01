import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type {
  PlanAdjustmentMode,
  PlanAdjustmentScope,
  PlanAdjustmentTriggerSource,
} from '@/src/domain/types';
import calculateE1rm, { calculateE1rmRpe } from '@/src/lib/e1rm';
import {
  getPlanAdjustmentHistoryForProgram,
  updatePlanAdjustmentOutcome,
  type PlanAdjustmentHistoryRecord,
} from '@/src/repositories/planAdjustmentRepository';

import type {
  AdjustmentLiftFamily,
  BigThreeLift,
  CompletedSessionSetInput,
  PlanAdjustmentOperation,
  PlanAdjustmentProposal,
  ReadinessLevel,
} from './types';

export type InterventionVerdict = 'improved' | 'unchanged' | 'worsened' | 'pending';

export interface InterventionBaselineMetrics {
  capturedAt: string;
  referenceDate: string;
  scope: PlanAdjustmentScope;
  mode: PlanAdjustmentMode;
  triggerType: PlanAdjustmentTriggerSource;
  readinessLevel: ReadinessLevel;
  overallAvgRpeDeviation: number | null;
  rpeDeviationByLift: Partial<Record<AdjustmentLiftFamily, number | null>>;
  missedRepsCount: number;
  e1rmByLift: Partial<Record<BigThreeLift, number | null>>;
  affectedLifts: AdjustmentLiftFamily[];
  appliedDeltaSummary: string;
  appliedLoadFactorAvg: number | null;
  setsUpdatedCount: number;
  setsRemovedCount: number;
}

export interface InterventionOutcomeMetrics {
  evaluatedAt: string;
  followUpSessionCount: number;
  followUpDateRange: { from: string; to: string } | null;
  primaryLift: AdjustmentLiftFamily | null;
  rpeDeviationBefore: number | null;
  rpeDeviationAfter: number | null;
  missedRepsBefore: number;
  missedRepsAfter: number;
  e1rmBefore: number | null;
  e1rmAfter: number | null;
  verdict: InterventionVerdict;
  attributionZh: string;
  attributionEn: string;
}

export interface RecentInterventionOutcomeSummary {
  historyId: string;
  appliedAt: string;
  triggerType: string;
  summary: string;
  rpeDeviationBefore: number | null;
  rpeDeviationAfter: number | null;
  verdict: InterventionVerdict;
  attributionZh?: string;
  attributionEn?: string;
}

const PAIN_RE = /\[PAIN\]/i;

const LIFT_LABEL_ZH: Record<AdjustmentLiftFamily, string> = {
  squat: '深蹲',
  bench: '卧推',
  deadlift: '硬拉',
  accessory: '辅助项',
};

const LIFT_LABEL_EN: Record<AdjustmentLiftFamily, string> = {
  squat: 'Squat',
  bench: 'Bench',
  deadlift: 'Deadlift',
  accessory: 'Accessory',
};

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;
const round3 = (value: number): number => Math.round(value * 1000) / 1000;

const normalizeLift = (raw?: string | null): AdjustmentLiftFamily => {
  const key = (raw ?? '').trim().toLowerCase();
  if (key === 'squat') return 'squat';
  if (key === 'bench') return 'bench';
  if (key === 'deadlift') return 'deadlift';
  return 'accessory';
};

const formatSignedNumber = (value: number, decimals = 1): string =>
  `${value > 0 ? '+' : ''}${value.toFixed(decimals)}`;

const computeSetE1rm = (
  weight?: number | null,
  reps?: number | null,
  rpe?: number | null,
): number | null => {
  if (
    typeof weight !== 'number' ||
    !Number.isFinite(weight) ||
    weight <= 0 ||
    typeof reps !== 'number' ||
    !Number.isFinite(reps) ||
    reps <= 0
  ) {
    return null;
  }
  const raw =
    typeof rpe === 'number' && Number.isFinite(rpe) && rpe >= 6 && rpe <= 10
      ? calculateE1rmRpe(weight, reps, rpe)
      : calculateE1rm(weight, reps);
  return Number.isFinite(raw) && raw > 0 ? round1(raw) : null;
};

/**
 * Captures baseline performance metrics and applied deltas when a plan calibration commits.
 */
export const buildInterventionBaselineMetrics = (
  proposal: PlanAdjustmentProposal,
  appliedOps: PlanAdjustmentOperation[],
  capturedAt = new Date().toISOString(),
): InterventionBaselineMetrics => {
  const { signals } = proposal;
  const affectedSet = new Set<AdjustmentLiftFamily>();
  const factors: number[] = [];
  let setsUpdatedCount = 0;
  let setsRemovedCount = 0;

  for (const op of appliedOps) {
    if (op.kind === 'update_set') {
      setsUpdatedCount += 1;
      affectedSet.add(op.liftFamily);
      if (typeof op.factor === 'number' && Number.isFinite(op.factor) && op.factor > 0) {
        factors.push(op.factor);
      }
    } else if (op.kind === 'remove_set') {
      setsRemovedCount += 1;
      affectedSet.add(op.liftFamily);
    } else if (op.kind === 'update_max') {
      affectedSet.add(op.liftType);
    } else if (op.kind === 'insert_deload_week') {
      factors.push(op.loadMultiplier);
      affectedSet.add('squat');
      affectedSet.add('bench');
      affectedSet.add('deadlift');
    }
  }

  const affectedLifts = Array.from(affectedSet);
  const appliedLoadFactorAvg =
    factors.length > 0
      ? round3(factors.reduce((sum, v) => sum + v, 0) / factors.length)
      : null;

  const pctStr =
    appliedLoadFactorAvg !== null && Math.abs(appliedLoadFactorAvg - 1) >= 0.002
      ? `${appliedLoadFactorAvg > 1 ? '+' : ''}${round1((appliedLoadFactorAvg - 1) * 100)}%`
      : null;

  const liftLabels =
    affectedLifts.length > 0
      ? affectedLifts.map((l) => LIFT_LABEL_EN[l]).join('/')
      : proposal.scope;
  const parts: string[] = [liftLabels];
  if (pctStr) parts.push(pctStr);
  if (setsUpdatedCount > 0) parts.push(`${setsUpdatedCount} set(s) updated`);
  if (setsRemovedCount > 0) parts.push(`${setsRemovedCount} set(s) trimmed`);

  const missedRepsCount = (['squat', 'bench', 'deadlift', 'accessory'] as const).reduce(
    (sum, fam) => sum + (signals.byLiftFamily[fam]?.missedRepSetCount ?? 0),
    0,
  );

  return {
    capturedAt,
    referenceDate: signals.referenceDate,
    scope: proposal.scope,
    mode: proposal.mode,
    triggerType: proposal.triggerSource,
    readinessLevel: signals.readinessLevel,
    overallAvgRpeDeviation: signals.overallAvgRpeDeviation,
    rpeDeviationByLift: {
      squat: signals.byLiftFamily.squat?.avgRpeDeviation ?? null,
      bench: signals.byLiftFamily.bench?.avgRpeDeviation ?? null,
      deadlift: signals.byLiftFamily.deadlift?.avgRpeDeviation ?? null,
      accessory: signals.byLiftFamily.accessory?.avgRpeDeviation ?? null,
    },
    missedRepsCount,
    e1rmByLift: {
      squat: signals.byLiftFamily.squat?.latestTopE1rm ?? null,
      bench: signals.byLiftFamily.bench?.latestTopE1rm ?? null,
      deadlift: signals.byLiftFamily.deadlift?.latestTopE1rm ?? null,
    },
    affectedLifts,
    appliedDeltaSummary: parts.join(' · '),
    appliedLoadFactorAvg,
    setsUpdatedCount,
    setsRemovedCount,
  };
};

/**
 * Compares captured intervention baseline against subsequent comparable exposures
 * to attribute whether the calibration improved, held, or worsened readiness.
 */
export const evaluateInterventionOutcome = (
  baseline: InterventionBaselineMetrics,
  followUpSets: CompletedSessionSetInput[],
  evaluatedAt = new Date().toISOString(),
): InterventionOutcomeMetrics => {
  const affectedFilter =
    baseline.affectedLifts.length > 0 ? new Set(baseline.affectedLifts) : null;

  const comparableSets = followUpSets.filter((set) => {
    const isAfterDate =
      set.date > baseline.referenceDate ||
      (set.date === baseline.referenceDate && set.startedAt > baseline.capturedAt);
    if (!isAfterDate) return false;
    if (!affectedFilter) return true;
    return affectedFilter.has(normalizeLift(set.liftFamily));
  });

  const primaryLift: AdjustmentLiftFamily | null =
    baseline.affectedLifts.find((l) => l === 'squat' || l === 'bench' || l === 'deadlift') ??
    baseline.affectedLifts[0] ??
    null;

  const rpeDeviationBefore =
    primaryLift && baseline.rpeDeviationByLift[primaryLift] !== undefined
      ? (baseline.rpeDeviationByLift[primaryLift] ?? baseline.overallAvgRpeDeviation)
      : baseline.overallAvgRpeDeviation;

  const e1rmBefore =
    primaryLift &&
    (primaryLift === 'squat' || primaryLift === 'bench' || primaryLift === 'deadlift')
      ? (baseline.e1rmByLift[primaryLift] ?? null)
      : null;

  if (comparableSets.length === 0) {
    return {
      evaluatedAt,
      followUpSessionCount: 0,
      followUpDateRange: null,
      primaryLift,
      rpeDeviationBefore,
      rpeDeviationAfter: null,
      missedRepsBefore: baseline.missedRepsCount,
      missedRepsAfter: 0,
      e1rmBefore,
      e1rmAfter: null,
      verdict: 'pending',
      attributionZh: '已记录校准基线，等待下一次同类训练反馈以评估效果',
      attributionEn: 'Baseline recorded; awaiting next comparable session for outcome evaluation',
    };
  }

  const sessionIds = new Set<string>();
  const dates: string[] = [];
  let rpeDevSum = 0;
  let rpeDevCount = 0;
  let missedRepsAfter = 0;
  let hasPainAfter = false;
  let e1rmAfter: number | null = null;

  for (const s of comparableSets) {
    sessionIds.add(s.sessionId);
    dates.push(s.date);
    if (
      typeof s.actualRpe === 'number' &&
      Number.isFinite(s.actualRpe) &&
      typeof s.plannedRpe === 'number' &&
      Number.isFinite(s.plannedRpe)
    ) {
      rpeDevSum += s.actualRpe - s.plannedRpe;
      rpeDevCount += 1;
    }
    if (
      typeof s.actualReps === 'number' &&
      Number.isFinite(s.actualReps) &&
      typeof s.plannedReps === 'number' &&
      Number.isFinite(s.plannedReps) &&
      s.actualReps < s.plannedReps
    ) {
      missedRepsAfter += 1;
    }
    if (
      (s.setNotes && PAIN_RE.test(s.setNotes)) ||
      (s.exerciseNotes && PAIN_RE.test(s.exerciseNotes)) ||
      (s.sessionNotes && PAIN_RE.test(s.sessionNotes))
    ) {
      hasPainAfter = true;
    }
    const est = computeSetE1rm(s.actualWeight, s.actualReps, s.actualRpe);
    if (est !== null && (e1rmAfter === null || est > e1rmAfter)) {
      e1rmAfter = est;
    }
  }

  dates.sort();
  const rpeDeviationAfter = rpeDevCount > 0 ? round2(rpeDevSum / rpeDevCount) : null;

  const isLoadIncrease =
    baseline.appliedLoadFactorAvg !== null && baseline.appliedLoadFactorAvg > 1.002;
  const isReduction =
    (baseline.appliedLoadFactorAvg !== null && baseline.appliedLoadFactorAvg < 0.998) ||
    baseline.setsRemovedCount > 0 ||
    baseline.mode === 'early_deload' ||
    baseline.mode === 'insert_deload' ||
    baseline.mode === 'volume_trim';

  let verdict: InterventionVerdict = 'unchanged';

  if (hasPainAfter || missedRepsAfter > baseline.missedRepsCount) {
    verdict = 'worsened';
  } else if (isLoadIncrease) {
    if (
      missedRepsAfter > 0 ||
      (rpeDeviationAfter !== null && rpeDeviationAfter >= 1.2)
    ) {
      verdict = 'worsened';
    } else if (
      missedRepsAfter === 0 &&
      (rpeDeviationAfter === null || rpeDeviationAfter <= 0.6)
    ) {
      verdict = 'improved';
    }
  } else if (isReduction || (rpeDeviationBefore !== null && rpeDeviationBefore >= 0.8)) {
    const rpeConverged =
      rpeDeviationBefore !== null &&
      rpeDeviationAfter !== null &&
      (rpeDeviationBefore - rpeDeviationAfter >= 0.4 ||
        (rpeDeviationBefore >= 0.8 && rpeDeviationAfter <= 0.5));
    const rpeSpiked =
      rpeDeviationBefore !== null &&
      rpeDeviationAfter !== null &&
      rpeDeviationAfter - rpeDeviationBefore >= 0.4;
    const missedResolved = baseline.missedRepsCount > 0 && missedRepsAfter === 0;

    if (rpeSpiked) {
      verdict = 'worsened';
    } else if (rpeConverged || missedResolved) {
      verdict = 'improved';
    }
  } else if (
    rpeDeviationBefore !== null &&
    rpeDeviationAfter !== null &&
    rpeDeviationBefore - rpeDeviationAfter >= 0.4
  ) {
    verdict = 'improved';
  }

  const liftZh = primaryLift ? LIFT_LABEL_ZH[primaryLift] : '训练';
  const liftEn = primaryLift ? LIFT_LABEL_EN[primaryLift] : 'Training';
  const pctZh =
    baseline.appliedLoadFactorAvg !== null &&
    Math.abs(baseline.appliedLoadFactorAvg - 1) >= 0.002
      ? `${formatSignedNumber((baseline.appliedLoadFactorAvg - 1) * 100, 1)}%`
      : '调整';
  const pctEn =
    baseline.appliedLoadFactorAvg !== null &&
    Math.abs(baseline.appliedLoadFactorAvg - 1) >= 0.002
      ? `${formatSignedNumber((baseline.appliedLoadFactorAvg - 1) * 100, 1)}%`
      : 'calibration';

  let attributionZh: string;
  let attributionEn: string;
  if (rpeDeviationBefore !== null && rpeDeviationAfter !== null) {
    const beforeTxt = formatSignedNumber(rpeDeviationBefore, 1);
    const afterTxt = formatSignedNumber(rpeDeviationAfter, 1);
    if (verdict === 'improved') {
      attributionZh = `上次${liftZh} ${pctZh} 后 RPE 偏差由 ${beforeTxt} 收敛至 ${afterTxt} → 建议维持当前负荷`;
      attributionEn = `After last ${liftEn} (${pctEn}), RPE deviation converged from ${beforeTxt} to ${afterTxt} -> maintain current load`;
    } else if (verdict === 'worsened') {
      attributionZh = `上次${liftZh} ${pctZh} 后 RPE 偏差仍升高（${beforeTxt} → ${afterTxt}）或出现掉次 → 建议进一步控量减载`;
      attributionEn = `After last ${liftEn} (${pctEn}), RPE deviation worsened (${beforeTxt} -> ${afterTxt}) or reps dropped -> reduce load/volume further`;
    } else {
      attributionZh = `上次${liftZh} ${pctZh} 后 RPE 偏差维持在 ${afterTxt}（原 ${beforeTxt}）`;
      attributionEn = `After last ${liftEn} (${pctEn}), RPE deviation held at ${afterTxt} (was ${beforeTxt})`;
    }
  } else if (verdict === 'improved') {
    attributionZh = `上次${liftZh} ${pctZh} 后未再掉次，恢复与完成度改善 → 可继续稳步推进`;
    attributionEn = `After last ${liftEn} (${pctEn}), missed reps cleared and completion improved -> stay on plan`;
  } else if (verdict === 'worsened') {
    attributionZh = `上次${liftZh} ${pctZh} 后仍出现掉次或疼痛标记 → 建议保守降载`;
    attributionEn = `After last ${liftEn} (${pctEn}), missed reps or pain persisted -> apply conservative reduction`;
  } else {
    attributionZh = `上次${liftZh} ${pctZh} 后整体表现基本持平`;
    attributionEn = `Performance remained stable following last ${liftEn} (${pctEn})`;
  }

  return {
    evaluatedAt,
    followUpSessionCount: sessionIds.size,
    followUpDateRange: {
      from: dates[0],
      to: dates[dates.length - 1],
    },
    primaryLift,
    rpeDeviationBefore,
    rpeDeviationAfter,
    missedRepsBefore: baseline.missedRepsCount,
    missedRepsAfter,
    e1rmBefore,
    e1rmAfter,
    verdict,
    attributionZh,
    attributionEn,
  };
};

const safeParseJson = <T>(raw: string | null | undefined): T | null => {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

interface FollowUpSetRow {
  session_id: string;
  exercise_id: string;
  date: string;
  started_at: string;
  week_number: number | null;
  lift_family: string | null;
  role: string | null;
  planned_reps: number | null;
  actual_reps: number | null;
  planned_rpe: number | null;
  actual_rpe: number | null;
  actual_weight: number | null;
  set_notes: string | null;
  exercise_notes: string | null;
  session_notes: string | null;
}

/**
 * Evaluates pending applied adjustments for `programId` against subsequent completed
 * workout sets and persists resolved outcomes into `plan_adjustment_history`.
 */
export const evaluatePendingInterventions = async (
  db: SQLiteDatabase,
  programId: string,
  nowIso = new Date().toISOString(),
): Promise<Array<{ historyId: string; outcome: InterventionOutcomeMetrics }>> => {
  const history = await getPlanAdjustmentHistoryForProgram(db, programId, 10);
  const pendingEntries = history.filter((entry) => {
    if (entry.status !== 'applied') return false;
    if (!entry.baselineMetricsJson) return false;
    if (!entry.outcomeEvaluatedAt) return true;
    const existing = safeParseJson<InterventionOutcomeMetrics>(entry.outcomeMetricsJson);
    return existing?.verdict === 'pending';
  });

  if (pendingEntries.length === 0) {
    return [];
  }

  const parsedBaselines = pendingEntries
    .map((entry) => ({
      entry,
      baseline: safeParseJson<InterventionBaselineMetrics>(entry.baselineMetricsJson),
    }))
    .filter(
      (item): item is { entry: PlanAdjustmentHistoryRecord; baseline: InterventionBaselineMetrics } =>
        item.baseline !== null,
    );

  if (parsedBaselines.length === 0) {
    return [];
  }

  const earliestDate = parsedBaselines
    .map((item) => item.baseline.referenceDate)
    .sort()[0];

  const rows = await db.getAllAsync<FollowUpSetRow>(
    `SELECT ws.id AS session_id, e.id AS exercise_id, ws.date, ws.started_at, pw.week_number,
            e.lift_family, e.role,
            wset.planned_reps, wset.actual_reps,
            wset.planned_rpe, wset.actual_rpe, wset.actual_weight,
            wset.notes AS set_notes, we.notes AS exercise_notes, ws.notes AS session_notes
     FROM workout_sets wset
     INNER JOIN workout_exercises we ON we.id = wset.workout_exercise_id
     INNER JOIN exercises e ON e.id = we.exercise_id
     INNER JOIN workout_sessions ws ON ws.id = we.workout_session_id
     LEFT JOIN program_days pd ON pd.id = ws.program_day_id
     LEFT JOIN program_weeks pw ON pw.id = pd.program_week_id
     WHERE ws.ended_at IS NOT NULL
       AND COALESCE(ws.duration_seconds, 0) > 0
       AND wset.completed = 1
       AND wset.is_warmup = 0
       AND (pw.program_id = ? OR ws.program_day_id IS NULL)
       AND ws.date >= ?
     ORDER BY ws.date ASC, ws.started_at ASC`,
    [programId, earliestDate],
  );

  const followUpSets: CompletedSessionSetInput[] = rows.map((row) => ({
    sessionId: row.session_id,
    exerciseId: row.exercise_id,
    date: row.date,
    startedAt: row.started_at,
    weekNumber: row.week_number,
    liftFamily: row.lift_family ?? 'accessory',
    role: row.role,
    plannedReps: row.planned_reps,
    actualReps: row.actual_reps,
    plannedRpe: row.planned_rpe,
    actualRpe: row.actual_rpe,
    actualWeight: row.actual_weight,
    setNotes: row.set_notes,
    exerciseNotes: row.exercise_notes,
    sessionNotes: row.session_notes,
  }));

  const resolved: Array<{ historyId: string; outcome: InterventionOutcomeMetrics }> = [];

  for (const { entry, baseline } of parsedBaselines) {
    const outcome = evaluateInterventionOutcome(baseline, followUpSets, nowIso);
    if (outcome.verdict !== 'pending') {
      await updatePlanAdjustmentOutcome(
        db,
        entry.id,
        JSON.stringify(outcome),
        outcome.evaluatedAt,
      );
      resolved.push({ historyId: entry.id, outcome });
    }
  }

  return resolved;
};

/**
 * Returns compact intervention outcome summaries for AI context and Weekly Review.
 */
export const getRecentInterventionOutcomes = async (
  db: SQLiteDatabase,
  programId: string,
  limit = 5,
): Promise<RecentInterventionOutcomeSummary[]> => {
  try {
    await evaluatePendingInterventions(db, programId);
    const history = await getPlanAdjustmentHistoryForProgram(db, programId, Math.max(limit, 5));
    const results: RecentInterventionOutcomeSummary[] = [];

    for (const entry of history) {
      if (entry.status !== 'applied') continue;
      const baseline = safeParseJson<InterventionBaselineMetrics>(entry.baselineMetricsJson);
      const outcome = safeParseJson<InterventionOutcomeMetrics>(entry.outcomeMetricsJson);

      results.push({
        historyId: entry.id,
        appliedAt: entry.createdAt,
        triggerType: entry.triggerSource,
        summary: outcome?.attributionEn || entry.summaryText,
        rpeDeviationBefore: outcome?.rpeDeviationBefore ?? baseline?.overallAvgRpeDeviation ?? null,
        rpeDeviationAfter: outcome?.rpeDeviationAfter ?? null,
        verdict: outcome?.verdict ?? 'pending',
        attributionZh: outcome?.attributionZh,
        attributionEn: outcome?.attributionEn,
      });

      if (results.length >= limit) break;
    }

    return results;
  } catch {
    return [];
  }
};
