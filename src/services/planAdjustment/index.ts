import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type {
  CurrentCycle,
  PlanAdjustmentHistoryEntry,
  ProgramDay,
} from '@/src/domain/types';
import { getMaxByLiftType } from '@/src/repositories/maxRepository';
import {
  getLatestAppliedPlanAdjustment,
  getPlanAdjustmentHistoryForProgram,
} from '@/src/repositories/planAdjustmentRepository';
import {
  getCurrentCycle,
  getFuturePlannedSetsWithContext,
  getProgram,
  getProgramWeek,
  getProgramWeeks,
} from '@/src/repositories/programRepository';
import { getCurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';

import {
  applyPlanAdjustmentProposal,
  rollbackPlanAdjustment,
} from './applier';
import {
  buildInterventionBaselineMetrics,
  evaluateInterventionOutcome,
  evaluatePendingInterventions,
  getRecentInterventionOutcomes,
} from './interventionLedger';
import {
  buildInsertDeloadWeekProposal,
  buildIntraWeekProposal,
  buildMacroTmProposal,
  buildNextWeekProposal,
  enhanceProposalWithAi,
} from './rulesEngine';
import {
  addDaysLocal,
  analyzeFatigueSignals,
  collectPlanAdjustmentSignals,
  loadEffectiveBigThreeMaxes,
  normalizeAdjustmentLiftFamily,
} from './signalCollector';
import type {
  BigThreeLift,
  NextWeekCalibrationMode,
  PlanAdjustmentOptions,
  PlanAdjustmentProposal,
  PlanAdjustmentSignals,
} from './types';

const BIG_THREE_LIFTS: readonly BigThreeLift[] = ['squat', 'bench', 'deadlift'];

const resolveCycleForProgram = async (
  db: SQLiteDatabase,
  programId: string,
): Promise<CurrentCycle | null> => {
  const active = await getCurrentCycle(db);
  if (active && active.programId === programId) {
    return active;
  }
  return null;
};

const loadCurrentBigThreeMaxes = async (
  db: SQLiteDatabase,
  programId: string,
  options?: PlanAdjustmentOptions,
): Promise<Partial<Record<BigThreeLift, number>>> =>
  loadEffectiveBigThreeMaxes(db, programId, options?.plateIncrementKg, options?.benchIncrementKg);

interface UncompletedDayRow {
  id: string;
  program_week_id: string;
  day_number: number;
  title: string;
  main_focus: string | null;
  estimated_duration: number | null;
  scheduled_date: string | null;
}

const getUncompletedFutureDaysAfterWeek = async (
  db: SQLiteDatabase,
  programId: string,
  afterWeekNumber: number,
): Promise<ProgramDay[]> => {
  const rows = await db.getAllAsync<UncompletedDayRow>(
    `SELECT pd.id, pd.program_week_id, pd.day_number, pd.title,
            pd.main_focus, pd.estimated_duration, pd.scheduled_date
     FROM program_days pd
     INNER JOIN program_weeks pw ON pw.id = pd.program_week_id
     LEFT JOIN workout_sessions ws ON ws.program_day_id = pd.id
       AND ws.ended_at IS NOT NULL
       AND COALESCE(ws.duration_seconds, 0) > 0
     WHERE pw.program_id = ?
       AND pw.week_number > ?
       AND ws.id IS NULL
     ORDER BY pw.week_number ASC, pd.day_number ASC`,
    [programId, afterWeekNumber],
  );

  return rows.map((row) => ({
    id: row.id,
    programWeekId: row.program_week_id,
    dayNumber: row.day_number,
    title: row.title,
    mainFocus: row.main_focus ?? undefined,
    estimatedDuration: row.estimated_duration ?? undefined,
    scheduledDate: row.scheduled_date ?? undefined,
  }));
};

export const evaluateIntraWeekAdjustment = async (
  db: SQLiteDatabase,
  programId: string,
  options?: PlanAdjustmentOptions,
): Promise<PlanAdjustmentProposal> => {
  const cycle = await resolveCycleForProgram(db, programId);
  const signals =
    options?.signals ??
    (await collectPlanAdjustmentSignals(db, programId, cycle, options));

  const futureSets = await getFuturePlannedSetsWithContext(db, programId, {
    onlyWeekNumber: signals.currentWeek,
    excludeCompletedDays: true,
  });

  const proposal = buildIntraWeekProposal(signals, futureSets, options);
  if (options?.useAi) {
    return enhanceProposalWithAi(db, proposal, futureSets);
  }
  return proposal;
};

export const evaluateNextWeekAdjustment = async (
  db: SQLiteDatabase,
  programId: string,
  mode?: NextWeekCalibrationMode,
  options?: PlanAdjustmentOptions,
): Promise<PlanAdjustmentProposal> => {
  const cycle = await resolveCycleForProgram(db, programId);
  const signals =
    options?.signals ??
    (await collectPlanAdjustmentSignals(db, programId, cycle, options));

  const resolvedMode: NextWeekCalibrationMode = mode ?? signals.recommendedNextWeekMode;
  const nextWeekNumber = signals.currentWeek + 1;

  const [nextWeekMeta, nextWeekSets] = await Promise.all([
    getProgramWeek(db, programId, nextWeekNumber),
    getFuturePlannedSetsWithContext(db, programId, {
      onlyWeekNumber: nextWeekNumber,
      excludeCompletedDays: true,
    }),
  ]);

  const proposal = buildNextWeekProposal(
    signals,
    nextWeekSets,
    nextWeekMeta,
    resolvedMode,
    options,
  );
  if (options?.useAi) {
    return enhanceProposalWithAi(db, proposal, nextWeekSets);
  }
  return proposal;
};

export const evaluateMacroTmAdjustment = async (
  db: SQLiteDatabase,
  programId: string,
  overrides?: Partial<Record<BigThreeLift, number>>,
  options?: PlanAdjustmentOptions,
): Promise<PlanAdjustmentProposal> => {
  const cycle = await resolveCycleForProgram(db, programId);
  const [signals, currentMaxes] = await Promise.all([
    options?.signals
      ? Promise.resolve(options.signals)
      : collectPlanAdjustmentSignals(db, programId, cycle, options),
    loadCurrentBigThreeMaxes(db, programId, options),
  ]);

  const allFutureSets = await getFuturePlannedSetsWithContext(db, programId, {
    minWeekNumber: signals.currentWeek,
    excludeCompletedDays: true,
  });

  return buildMacroTmProposal(signals, allFutureSets, currentMaxes, overrides, options);
};

export const evaluateInsertDeloadWeek = async (
  db: SQLiteDatabase,
  programId: string,
  options?: PlanAdjustmentOptions,
): Promise<PlanAdjustmentProposal> => {
  const program = await getProgram(db, programId);
  if (!program) {
    throw new Error(`Program not found: ${programId}`);
  }

  const cycle = await resolveCycleForProgram(db, programId);
  const [signals, allWeeks] = await Promise.all([
    options?.signals
      ? Promise.resolve(options.signals)
      : collectPlanAdjustmentSignals(db, programId, cycle, options),
    getProgramWeeks(db, programId),
  ]);

  const futureDays = await getUncompletedFutureDaysAfterWeek(
    db,
    programId,
    signals.currentWeek,
  );

  return buildInsertDeloadWeekProposal(
    program,
    allWeeks,
    signals.currentWeek,
    futureDays,
    { ...options, signals },
  );
};

export interface ProgramAdjustmentOverview {
  signals: PlanAdjustmentSignals;
  intraWeekProposal: PlanAdjustmentProposal;
  nextWeekProposal: PlanAdjustmentProposal;
  macroTmProposal: PlanAdjustmentProposal;
  history: PlanAdjustmentHistoryEntry[];
  latestApplied: PlanAdjustmentHistoryEntry | null;
  canInsertDeloadWeek: boolean;
}

export const getProgramAdjustmentOverview = async (
  db: SQLiteDatabase,
  programId: string,
  options?: PlanAdjustmentOptions,
): Promise<ProgramAdjustmentOverview> => {
  const cycle = await resolveCycleForProgram(db, programId);
  const signals = await collectPlanAdjustmentSignals(db, programId, cycle, options);
  const sharedOptions: PlanAdjustmentOptions = { ...options, signals };

  const [
    intraWeekProposal,
    nextWeekProposal,
    macroTmProposal,
    history,
    latestApplied,
    program,
    weeks,
  ] = await Promise.all([
    evaluateIntraWeekAdjustment(db, programId, sharedOptions),
    evaluateNextWeekAdjustment(db, programId, undefined, sharedOptions),
    evaluateMacroTmAdjustment(db, programId, undefined, sharedOptions),
    getPlanAdjustmentHistoryForProgram(db, programId),
    getLatestAppliedPlanAdjustment(db, programId),
    getProgram(db, programId),
    getProgramWeeks(db, programId),
  ]);

  const canInsertDeloadWeek = Boolean(
    program && weeks.some((w) => w.weekNumber <= signals.currentWeek),
  );

  return {
    signals,
    intraWeekProposal,
    nextWeekProposal,
    macroTmProposal,
    history,
    latestApplied,
    canInsertDeloadWeek,
  };
};

export {
  addDaysLocal,
  analyzeFatigueSignals,
  applyPlanAdjustmentProposal,
  buildInsertDeloadWeekProposal,
  buildInterventionBaselineMetrics,
  buildIntraWeekProposal,
  buildMacroTmProposal,
  buildNextWeekProposal,
  collectPlanAdjustmentSignals,
  enhanceProposalWithAi,
  evaluateInterventionOutcome,
  evaluatePendingInterventions,
  getRecentInterventionOutcomes,
  normalizeAdjustmentLiftFamily,
  rollbackPlanAdjustment,
};

export type {
  InterventionBaselineMetrics,
  InterventionOutcomeMetrics,
  InterventionVerdict,
  RecentInterventionOutcomeSummary,
} from './interventionLedger';
export type * from './types';
