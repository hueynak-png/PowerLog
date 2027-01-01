import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import { roundToPlateIncrement, STANDARD_BARBELL_INCREMENT } from '@/src/lib/e1rm';
import generateId from '@/src/lib/uuid';
import { deleteMax } from '@/src/repositories/maxRepository';
import {
  addPlanAdjustmentHistory,
  getPlanAdjustmentHistoryById,
  markPlanAdjustmentRolledBack,
} from '@/src/repositories/planAdjustmentRepository';
import {
  createPlannedExercise,
  createPlannedSets,
  createProgramDay,
  createProgramWeek,
  deletePlannedSet,
  getPlannedExercises,
  getPlannedSets,
  getProgramDays,
  getProgramWeek,
  restorePlannedSet,
  restorePlannedSetFields,
  syncPlannedExerciseSummaryFromSets,
  updatePlannedSetBaseAndTargetLoad,
  updatePlannedSetLoad,
  updatePlannedSetRpe,
} from '@/src/repositories/programRepository';
import { flushAutoSync } from '@/src/services/autoSyncService';

import { buildInterventionBaselineMetrics } from './interventionLedger';
import { addDaysLocal } from './signalCollector';
import type {
  ApplyPlanAdjustmentResult,
  InsertDeloadWeekOperation,
  PlanAdjustmentOperation,
  PlanAdjustmentProposal,
  RollbackPlanAdjustmentResult,
} from './types';

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const roundHalf = (value: number): number => Math.round(value * 2) / 2;

const cloneOperation = (op: PlanAdjustmentOperation): PlanAdjustmentOperation => {
  switch (op.kind) {
    case 'update_set':
      return { ...op, before: { ...op.before }, after: { ...op.after } };
    case 'remove_set':
      return { ...op, before: { ...op.before } };
    case 'update_week_phase':
      return { ...op };
    case 'update_max':
      return { ...op };
    case 'insert_deload_week':
      return {
        ...op,
        shiftedWeeks: op.shiftedWeeks.map((w) => ({ ...w })),
        shiftedDays: op.shiftedDays.map((d) => ({ ...d })),
        insertedDayIds: op.insertedDayIds ? [...op.insertedDayIds] : undefined,
        insertedExerciseIds: op.insertedExerciseIds ? [...op.insertedExerciseIds] : undefined,
        insertedSetIds: op.insertedSetIds ? [...op.insertedSetIds] : undefined,
      };
  }
};

const runAtomic = async <T>(db: SQLiteDatabase, fn: () => Promise<T>): Promise<T> => {
  if (db.withBatchAsync) {
    return db.withBatchAsync(fn);
  }
  return fn();
};

const applyInsertDeloadWeek = async (
  db: SQLiteDatabase,
  op: InsertDeloadWeekOperation,
): Promise<void> => {
  // 1. Shift existing weeks > insertAfterWeekNumber in DESC order to avoid collisions
  const weeksDesc = [...op.shiftedWeeks].sort((a, b) => b.fromWeekNumber - a.fromWeekNumber);
  for (const sw of weeksDesc) {
    await db.runAsync('UPDATE program_weeks SET week_number = ? WHERE id = ?', [
      sw.toWeekNumber,
      sw.programWeekId,
    ]);
  }

  // 2. Increment program duration_weeks
  await db.runAsync('UPDATE programs SET duration_weeks = ? WHERE id = ?', [
    op.previousDurationWeeks + 1,
    op.programId,
  ]);

  // 3. Shift uncompleted scheduled dates by +7 days
  for (const sd of op.shiftedDays) {
    if (sd.toDate !== undefined) {
      await db.runAsync('UPDATE program_days SET scheduled_date = ? WHERE id = ?', [
        sd.toDate,
        sd.programDayId,
      ]);
    }
  }

  // 4. Create new deload week cloned from sourceWeekNumber
  const sourceWeek = await getProgramWeek(db, op.programId, op.sourceWeekNumber);
  const insertedWeek = await createProgramWeek(db, {
    programId: op.programId,
    weekNumber: op.newWeekNumber,
    phase: 'deload',
    focus: '主动减载与疲劳清除',
    notes: op.reasonZh,
  });

  op.insertedWeekId = insertedWeek.id;
  op.insertedDayIds = [];
  op.insertedExerciseIds = [];
  op.insertedSetIds = [];

  if (!sourceWeek) {
    return;
  }

  const sourceDays = await getProgramDays(db, sourceWeek.id);
  const now = new Date().toISOString();

  for (const srcDay of sourceDays) {
    const clonedScheduledDate = srcDay.scheduledDate
      ? addDaysLocal(srcDay.scheduledDate, 7)
      : undefined;

    const insertedDay = await createProgramDay(db, {
      programWeekId: insertedWeek.id,
      dayNumber: srcDay.dayNumber,
      title: srcDay.title.includes('Deload') || srcDay.title.includes('减载')
        ? srcDay.title
        : `${srcDay.title} (Deload)`,
      mainFocus: srcDay.mainFocus,
      estimatedDuration: srcDay.estimatedDuration,
      scheduledDate: clonedScheduledDate,
    });
    op.insertedDayIds.push(insertedDay.id);

    const sourceExercises = await getPlannedExercises(db, srcDay.id);
    for (const srcEx of sourceExercises) {
      const sourceSets = await getPlannedSets(db, srcEx.id);
      const sortedSets = [...sourceSets].sort((a, b) => a.setNumber - b.setNumber);

      // Trim up to 50% of back-off sets, NEVER removing set 1 or the last remaining set
      const trimCount = sortedSets.length >= 2 ? Math.floor(sortedSets.length / 2) : 0;
      const keepCount = Math.max(1, sortedSets.length - trimCount);
      const keptSets = sortedSets.slice(0, keepCount);

      const deloadSetsInput = keptSets.map((srcSet, idx) => {
        const base =
          typeof srcSet.baseTargetLoad === 'number' && srcSet.baseTargetLoad > 0
            ? srcSet.baseTargetLoad
            : srcSet.targetLoad;
        const newLoad =
          typeof base === 'number' && Number.isFinite(base) && base > 0
            ? roundToPlateIncrement(base * op.loadMultiplier, STANDARD_BARBELL_INCREMENT)
            : undefined;
        const newRpe =
          typeof srcSet.targetRpe === 'number' && Number.isFinite(srcSet.targetRpe)
            ? clamp(roundHalf(srcSet.targetRpe + op.rpeDelta), 5.0, 8.5)
            : undefined;

        return {
          setNumber: idx + 1,
          setLabel: srcSet.setLabel,
          targetReps: srcSet.targetReps,
          targetRepRange: srcSet.targetRepRange,
          targetLoad: newLoad,
          targetRpe: newRpe,
          targetPercent: srcSet.targetPercent,
          baseTargetLoad: newLoad,
          adjustmentFactor: op.loadMultiplier,
          adjustmentReason: op.reasonZh,
          adjustmentSource: 'plan_adjustment_insert_deload',
          adjustmentCreatedAt: now,
          notes: srcSet.notes,
        };
      });

      const firstSet = deloadSetsInput[0];
      const fallbackLoad =
        typeof srcEx.targetLoad === 'number' && srcEx.targetLoad > 0
          ? roundToPlateIncrement(srcEx.targetLoad * op.loadMultiplier, STANDARD_BARBELL_INCREMENT)
          : undefined;
      const fallbackRpe =
        typeof srcEx.targetRpe === 'number' && Number.isFinite(srcEx.targetRpe)
          ? clamp(roundHalf(srcEx.targetRpe + op.rpeDelta), 5.0, 8.5)
          : undefined;

      const insertedEx = await createPlannedExercise(db, {
        programDayId: insertedDay.id,
        exerciseId: srcEx.exerciseId,
        orderIndex: srcEx.orderIndex,
        targetSets: deloadSetsInput.length > 0 ? deloadSetsInput.length : srcEx.targetSets,
        targetReps: srcEx.targetReps,
        targetRepRange: srcEx.targetRepRange,
        targetLoad: firstSet?.targetLoad ?? fallbackLoad,
        targetRpe: firstSet?.targetRpe ?? fallbackRpe,
        targetPercent: srcEx.targetPercent,
        accessoryCategory: srcEx.accessoryCategory,
        notes: srcEx.notes,
      });
      op.insertedExerciseIds.push(insertedEx.id);

      if (deloadSetsInput.length > 0) {
        const createdSets = await createPlannedSets(db, insertedEx.id, deloadSetsInput);
        for (const created of createdSets) {
          op.insertedSetIds.push(created.id);
        }
      }
    }
  }
};

const rollbackInsertDeloadWeek = async (
  db: SQLiteDatabase,
  op: InsertDeloadWeekOperation,
): Promise<void> => {
  // 1. Delete inserted sets, exercises, days, and week in child-to-parent order
  if (op.insertedSetIds && op.insertedSetIds.length > 0) {
    for (const setId of op.insertedSetIds) {
      await db.runAsync('DELETE FROM planned_sets WHERE id = ?', [setId]);
    }
  }

  if (op.insertedExerciseIds && op.insertedExerciseIds.length > 0) {
    for (const exId of op.insertedExerciseIds) {
      await db.runAsync('DELETE FROM planned_sets WHERE planned_exercise_id = ?', [exId]);
      await db.runAsync('DELETE FROM planned_exercises WHERE id = ?', [exId]);
    }
  }

  if (op.insertedDayIds && op.insertedDayIds.length > 0) {
    for (const dayId of op.insertedDayIds) {
      await db.runAsync(
        'UPDATE workout_sessions SET program_day_id = NULL WHERE program_day_id = ?',
        [dayId],
      );
      await db.runAsync(
        'DELETE FROM planned_sets WHERE planned_exercise_id IN (SELECT id FROM planned_exercises WHERE program_day_id = ?)',
        [dayId],
      );
      await db.runAsync('DELETE FROM planned_exercises WHERE program_day_id = ?', [dayId]);
      await db.runAsync('DELETE FROM program_days WHERE id = ?', [dayId]);
    }
  }

  if (op.insertedWeekId) {
    await db.runAsync(
      'DELETE FROM program_days WHERE program_week_id = ?',
      [op.insertedWeekId],
    );
    await db.runAsync('DELETE FROM program_weeks WHERE id = ?', [op.insertedWeekId]);
  }

  // 2. Shift subsequent weeks back in ASC order to avoid week_number collisions
  const weeksAsc = [...op.shiftedWeeks].sort((a, b) => a.fromWeekNumber - b.fromWeekNumber);
  for (const sw of weeksAsc) {
    await db.runAsync('UPDATE program_weeks SET week_number = ? WHERE id = ?', [
      sw.fromWeekNumber,
      sw.programWeekId,
    ]);
  }

  // 3. Restore scheduled dates on shifted days
  for (const sd of op.shiftedDays) {
    await db.runAsync('UPDATE program_days SET scheduled_date = ? WHERE id = ?', [
      sd.fromDate ?? null,
      sd.programDayId,
    ]);
  }

  // 4. Restore program duration_weeks
  await db.runAsync('UPDATE programs SET duration_weeks = ? WHERE id = ?', [
    op.previousDurationWeeks,
    op.programId,
  ]);
};

export const applyPlanAdjustmentProposal = async (
  db: SQLiteDatabase,
  proposal: PlanAdjustmentProposal,
  selectedOperationIds?: string[] | ReadonlySet<string>,
): Promise<ApplyPlanAdjustmentResult> => {
  const selectionSet =
    selectedOperationIds == null
      ? null
      : selectedOperationIds instanceof Set
        ? selectedOperationIds
        : new Set(selectedOperationIds);

  const opsToApply = proposal.operations
    .filter((op) => (selectionSet ? selectionSet.has(op.id) : true))
    .map(cloneOperation);

  const affectedExerciseIds = new Set<string>();
  const now = new Date().toISOString();

  const historyEntry = await runAtomic(db, async () => {
    for (const op of opsToApply) {
      switch (op.kind) {
        case 'update_set': {
          const source =
            op.after.adjustmentSource ?? `plan_adjustment_${proposal.scope}`;

          // Ensure base_target_load is populated before microcycle updates
          if (!op.updateBaseLoad) {
            await db.runAsync(
              `UPDATE planned_sets
               SET base_target_load = COALESCE(base_target_load, target_load)
               WHERE id = ?
                 AND base_target_load IS NULL
                 AND target_load IS NOT NULL
                 AND target_load > 0`,
              [op.plannedSetId],
            );
          }

          if (op.updateBaseLoad && typeof op.after.targetLoad === 'number' && op.after.targetLoad > 0) {
            await updatePlannedSetBaseAndTargetLoad(
              db,
              op.plannedSetId,
              op.after.baseTargetLoad ?? op.after.targetLoad,
              op.after.targetLoad,
              op.factor,
              op.reasonZh,
              source,
              op.after.targetRpe,
            );
          } else if (typeof op.after.targetLoad === 'number' && op.after.targetLoad > 0) {
            await updatePlannedSetLoad(
              db,
              op.plannedSetId,
              op.after.targetLoad,
              op.factor,
              op.reasonZh,
              source,
              op.after.targetRpe,
            );
          } else if (typeof op.after.targetRpe === 'number' && Number.isFinite(op.after.targetRpe)) {
            await updatePlannedSetRpe(
              db,
              op.plannedSetId,
              op.after.targetRpe,
              op.reasonZh,
              source,
            );
          }

          affectedExerciseIds.add(op.plannedExerciseId);
          break;
        }

        case 'remove_set': {
          await deletePlannedSet(db, op.plannedSetId);
          affectedExerciseIds.add(op.plannedExerciseId);
          break;
        }

        case 'update_week_phase': {
          await db.runAsync(
            'UPDATE program_weeks SET phase = ?, focus = ? WHERE id = ?',
            [op.afterPhase, op.afterFocus ?? op.beforeFocus ?? null, op.programWeekId],
          );
          break;
        }

        case 'update_max': {
          const createdMaxId = generateId();
          await db.runAsync(
            `INSERT INTO maxes (id, lift_type, one_rm, source, date, notes)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [createdMaxId, op.liftType, op.afterOneRm, 'cycle_calibration', now, op.reasonZh],
          );
          op.createdMaxId = createdMaxId;
          break;
        }

        case 'insert_deload_week': {
          await applyInsertDeloadWeek(db, op);
          break;
        }
      }
    }

    for (const exerciseId of affectedExerciseIds) {
      await syncPlannedExerciseSummaryFromSets(db, exerciseId);
    }

    const baselineMetrics = buildInterventionBaselineMetrics(proposal, opsToApply, now);

    return addPlanAdjustmentHistory(db, {
      programId: proposal.programId,
      cycleId: proposal.cycleId,
      scope: proposal.scope,
      triggerSource: proposal.triggerSource,
      mode: proposal.mode,
      summaryText: proposal.summaryZh || proposal.summaryEn,
      reasonCodesJson: JSON.stringify(proposal.reasonCodes),
      operationsJson: JSON.stringify(opsToApply),
      baselineMetricsJson: JSON.stringify(baselineMetrics),
    });
  });

  try {
    void Promise.resolve(flushAutoSync()).catch(() => undefined);
  } catch {
    // Best-effort sync trigger
  }

  return {
    historyEntry,
    appliedOperationIds: opsToApply.map((op) => op.id),
    appliedCount: opsToApply.length,
    affectedExerciseIds: Array.from(affectedExerciseIds),
  };
};

export const rollbackPlanAdjustment = async (
  db: SQLiteDatabase,
  historyId: string,
): Promise<RollbackPlanAdjustmentResult> => {
  const entry = await getPlanAdjustmentHistoryById(db, historyId);
  if (!entry) {
    throw new Error(`Plan adjustment history entry not found: ${historyId}`);
  }

  if (entry.status === 'rolled_back') {
    return {
      historyId,
      rolledBackCount: 0,
      rolledBackAt: entry.rolledBackAt ?? new Date().toISOString(),
      affectedExerciseIds: [],
    };
  }

  let operations: PlanAdjustmentOperation[] = [];
  try {
    const parsed = JSON.parse(entry.operationsJson);
    if (Array.isArray(parsed)) {
      operations = parsed as PlanAdjustmentOperation[];
    }
  } catch {
    operations = [];
  }

  const affectedExerciseIds = new Set<string>();
  const rolledBackAt = new Date().toISOString();

  await runAtomic(db, async () => {
    for (let i = operations.length - 1; i >= 0; i -= 1) {
      const op = operations[i];
      switch (op.kind) {
        case 'update_set': {
          await restorePlannedSetFields(db, op.before);
          affectedExerciseIds.add(op.plannedExerciseId);
          break;
        }

        case 'remove_set': {
          await restorePlannedSet(db, op.before);
          affectedExerciseIds.add(op.plannedExerciseId);
          break;
        }

        case 'update_week_phase': {
          await db.runAsync(
            'UPDATE program_weeks SET phase = ?, focus = ? WHERE id = ?',
            [op.beforePhase, op.beforeFocus ?? null, op.programWeekId],
          );
          break;
        }

        case 'update_max': {
          if (op.createdMaxId) {
            await deleteMax(db, op.createdMaxId);
          }
          break;
        }

        case 'insert_deload_week': {
          await rollbackInsertDeloadWeek(db, op);
          break;
        }
      }
    }

    for (const exerciseId of affectedExerciseIds) {
      await syncPlannedExerciseSummaryFromSets(db, exerciseId);
    }

    await markPlanAdjustmentRolledBack(db, historyId, rolledBackAt);
  });

  try {
    void Promise.resolve(flushAutoSync()).catch(() => undefined);
  } catch {
    // Best-effort sync trigger
  }

  return {
    historyId,
    rolledBackCount: operations.length,
    rolledBackAt,
    affectedExerciseIds: Array.from(affectedExerciseIds),
  };
};
