import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type { Program } from '@/src/domain/types';
import { formatLocalDate } from '@/src/lib/date';
import {
  createProgram,
  createProgramWeek,
  createProgramDay,
  createPlannedExercise,
  createPlannedSets,
  setCurrentCycle,
  getProgram,
  getProgramWeeks,
  getPlannedSetsWithContextForProgram,
  deletePlannedSet,
  updatePlannedSetLoad,
  updatePlannedSetRpe,
} from '@/src/repositories/programRepository';
import type { InstantiationOptions, UserState } from './types';
import { resolveStrategy, registerStrategy } from './registry';
import { preserveStructureRecalculateLoads } from './strategies/preserveStructureRecalculateLoads';
import { sanitizeAndApplyAdjustments, buildAdjustmentSummary } from './fatigueAdjustment';
import type { SetAdjustmentContext } from './fatigueAdjustment';
import { requestFatigueAdjustment } from '@/src/services/aiService';

registerStrategy(preserveStructureRecalculateLoads);

export { registerStrategy, resolveStrategy } from './registry';
export type { InstantiationOptions, InstantiationResult, UserMaxes, UserState } from './types';

type FatigueSignals = NonNullable<UserState['fatigueSignals']>;

/** Round to the nearest 0.5 step and clamp into the [5, 10] RPE range. */
const clampRpe = (value: number): number => {
  const stepped = Math.round(value * 2) / 2;
  return Math.max(5, Math.min(10, stepped));
};

interface FatigueSessionRow {
  completion_rate: number | null;
}

interface FatigueSetStatsRow {
  avg_rpe: number | null;
  rpe_deviation: number | null;
}

interface FatigueNoteRow {
  note: string | null;
}

/**
 * Collect recent (last 14 days) fatigue signals from completion history.
 * Any failure silently returns undefined so instantiation is never blocked.
 */
const collectRecentFatigueSignals = async (
  db: SQLiteDatabase,
): Promise<FatigueSignals | undefined> => {
  try {
    const cutoff = formatLocalDate(new Date(Date.now() - 14 * 86400_000));

    const sessionRows = await db.getAllAsync<FatigueSessionRow>(
      `SELECT completion_rate
       FROM workout_sessions
       WHERE ended_at IS NOT NULL
         AND duration_seconds > 0
         AND date >= ?`,
      [cutoff],
    );

    let completionSum = 0;
    let completionCount = 0;
    for (const row of sessionRows) {
      const raw = row.completion_rate;
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      const normalized = raw > 1 ? raw / 100 : raw;
      completionSum += normalized;
      completionCount += 1;
    }

    const recentCompletionRate =
      completionCount > 0 ? Number((completionSum / completionCount).toFixed(4)) : undefined;

    const setStats = await db.getFirstAsync<FatigueSetStatsRow>(
      `SELECT
         AVG(ws.actual_rpe) AS avg_rpe,
         AVG(CASE WHEN ws.planned_rpe IS NOT NULL THEN ws.actual_rpe - ws.planned_rpe END) AS rpe_deviation
       FROM workout_sets ws
       INNER JOIN workout_exercises we ON we.id = ws.workout_exercise_id
       INNER JOIN workout_sessions s ON s.id = we.workout_session_id
       WHERE s.ended_at IS NOT NULL
         AND s.duration_seconds > 0
         AND s.date >= ?
         AND ws.completed = 1
         AND ws.is_warmup = 0
         AND ws.actual_rpe IS NOT NULL`,
      [cutoff],
    );

    const avgRpe =
      setStats !== null &&
      typeof setStats.avg_rpe === 'number' &&
      Number.isFinite(setStats.avg_rpe)
        ? setStats.avg_rpe
        : undefined;

    const recentRpeDeviation =
      setStats !== null &&
      typeof setStats.rpe_deviation === 'number' &&
      Number.isFinite(setStats.rpe_deviation)
        ? Number(setStats.rpe_deviation.toFixed(2))
        : undefined;

    const painRows = await db.getAllAsync<FatigueNoteRow>(
      `SELECT we.notes AS note
       FROM workout_exercises we
       INNER JOIN workout_sessions s ON s.id = we.workout_session_id
       WHERE s.ended_at IS NOT NULL
         AND s.duration_seconds > 0
         AND s.date >= ?
         AND we.notes LIKE '%[PAIN]%'
       UNION ALL
       SELECT s.notes AS note
       FROM workout_sessions s
       WHERE s.ended_at IS NOT NULL
         AND s.duration_seconds > 0
         AND s.date >= ?
         AND s.notes LIKE '%[PAIN]%'`,
      [cutoff, cutoff],
    );

    const painNotes = painRows
      .map((row) => (row.note ?? '').trim())
      .filter((note) => note.length > 0 && note.includes('[PAIN]'))
      .join(' | ')
      .slice(0, 200);

    const signals: FatigueSignals = {};
    if (recentCompletionRate !== undefined) signals.recentCompletionRate = recentCompletionRate;
    if (avgRpe !== undefined) signals.avgRpe = avgRpe;
    if (recentRpeDeviation !== undefined) signals.recentRpeDeviation = recentRpeDeviation;
    if (painNotes.length > 0) signals.painNotes = painNotes;

    if (
      signals.recentCompletionRate === undefined &&
      signals.avgRpe === undefined &&
      signals.recentRpeDeviation === undefined &&
      signals.painNotes === undefined
    ) {
      return undefined;
    }

    return signals;
  } catch {
    return undefined;
  }
};

export const instantiateAndActivate = async (
  db: SQLiteDatabase,
  options: InstantiationOptions,
): Promise<Program & { adjustmentSummary?: string }> => {
  const template = await getProgram(db, options.templateProgramId);
  if (!template) throw new Error(`Template not found: ${options.templateProgramId}`);

  // Verify template has weeks before proceeding
  const templateWeeks = await getProgramWeeks(db, options.templateProgramId);
  if (templateWeeks.length === 0) {
    throw new Error(
      `Template "${template.name}" has no training weeks.\n` +
      `The seed data may not have been properly initialized.\n` +
      `Try clearing the database (localStorage.clear()) and reloading.`
    );
  }
  console.log(`[instantiate] Template has ${templateWeeks.length} weeks`);

  const strategy =
    (template.templateKey ? resolveStrategy(template.templateKey) : null) ??
    resolveStrategy(template.id);

  if (!strategy) {
    throw new Error(
      `No instantiation strategy for template "${template.name}". ` +
      `Expected ID "${template.id}" to resolve to a registered strategy.`,
    );
  }

  const result = await strategy.instantiate(db, options);

  // --- Stage 1: persist the plan skeleton (program → weeks → days → planned exercises → planned sets) ---
  let program: Program | undefined;

  const persistInstantiatedProgram = async (): Promise<void> => {
    const created = await createProgram(db, {
      ...result.program,
      source: result.program.source as Program['source'],
    });
    program = created;
    console.log(`[instantiate] New program ID: ${created.id}`);

    let dayCount = 0;
    for (const instWeek of result.weeks) {
      const week = await createProgramWeek(db, {
        programId: created.id,
        weekNumber: instWeek.week.weekNumber,
        phase: instWeek.week.phase,
        focus: instWeek.week.focus,
        notes: instWeek.week.notes,
      });

      for (const instDay of instWeek.days) {
        const day = await createProgramDay(db, {
          programWeekId: week.id,
          dayNumber: instDay.day.dayNumber,
          title: instDay.day.title,
          mainFocus: instDay.day.mainFocus,
          estimatedDuration: instDay.day.estimatedDuration,
          scheduledDate: instDay.day.scheduledDate,
        });
        dayCount++;

        for (const instEx of instDay.exercises) {
          const plannedEx = await createPlannedExercise(db, {
            programDayId: day.id,
            exerciseId: instEx.exercise.exerciseId,
            orderIndex: instEx.exercise.orderIndex,
            targetSets: instEx.exercise.targetSets,
            targetReps: instEx.exercise.targetReps,
            targetRepRange: instEx.exercise.targetRepRange,
            targetLoad: instEx.exercise.targetLoad,
            targetRpe: instEx.exercise.targetRpe,
            targetPercent: instEx.exercise.targetPercent,
            accessoryCategory: instEx.exercise.accessoryCategory,
            notes: instEx.exercise.notes,
          });

          if (instEx.sets.length > 0) {
            await createPlannedSets(
              db,
              plannedEx.id,
              instEx.sets.map((s) => ({
                setNumber: s.setNumber,
                setLabel: s.setLabel,
                targetReps: s.targetReps,
                targetRepRange: s.targetRepRange,
                targetLoad: s.targetLoad,
                targetRpe: s.targetRpe,
                targetPercent: s.targetPercent,
                baseTargetLoad: s.baseTargetLoad,
                adjustmentFactor: s.adjustmentFactor,
                adjustmentReason: s.adjustmentReason,
                adjustmentSource: s.adjustmentSource,
                notes: s.notes,
              })),
            );
          }
        }
      }
    }

    console.log(`[instantiate] Created ${dayCount} program days for program ${created.id}`);
  };

  if (db.withBatchAsync) {
    await db.withBatchAsync(persistInstantiatedProgram);
  } else {
    await persistInstantiatedProgram();
  }

  if (!program) {
    throw new Error(`Failed to persist instantiated program for template "${template.name}".`);
  }
  const createdProgram: Program = program;

  const startWeek = options.startWeek ?? 1;
  const startDay = options.startDay ?? 1;
  const firstWeek = result.weeks[0];
  const cycleStart = {
    programId: createdProgram.id,
    goal: createdProgram.goal,
    currentWeek: startWeek,
    currentDay: startDay,
    currentPhase: firstWeek?.week.phase ?? 'entry',
    trainingDaysPerWeek: options.trainingDaysPerWeek ?? (firstWeek?.days.length || 4),
    startedAt: new Date().toISOString(),
    isActive: true,
  };

  let adjustmentSummary = '';
  let cycleActivated = false;
  const enableAdjustment = options.enableAiFatigueAdjustment ?? false;
  const adjustWeeks = options.adjustmentWeeks ?? 2;

  if (enableAdjustment) {
    try {
      const fatigueSignals =
        options.userState?.fatigueSignals ?? (await collectRecentFatigueSignals(db));

      const setsWithContext = await getPlannedSetsWithContextForProgram(
        db,
        createdProgram.id,
        adjustWeeks * 4 * 10,
      );
      const sets = setsWithContext.map((item) => item.set);
      const contextBySetId = new Map<string, SetAdjustmentContext>();

      const previewSets = setsWithContext.map((item) => {
        contextBySetId.set(item.set.id, {
          weekPhase: item.weekPhase,
          exerciseRole: item.role,
          liftFamily: item.liftFamily,
        });
        return {
          plannedSetId: item.set.id,
          weekNumber: item.weekNumber,
          weekPhase: item.weekPhase,
          dayNumber: item.dayNumber,
          scheduledDate: item.scheduledDate,
          exerciseName: item.exerciseName,
          liftFamily: item.liftFamily,
          role: item.role,
          setLabel: item.set.setLabel ?? 'Set',
          targetReps: item.set.targetReps,
          targetRepRange: item.set.targetRepRange,
          targetLoad: item.set.targetLoad,
          targetRpe: item.set.targetRpe,
          targetPercent: item.set.targetPercent,
        };
      });

      const aiResponse = await requestFatigueAdjustment({
        programId: createdProgram.id,
        templateKey: template.templateKey,
        strategy: strategy.key,
        adjustmentWindow: {
          startDate: options.startDate,
          endDate: '',
          startWeek: options.startWeek ?? 1,
          weeksToAdjust: adjustWeeks,
        },
        userMaxes: options.userMaxes ?? {},
        fatigueSignals,
        plannedSetsPreview: previewSets,
      });

      const sanitized = sanitizeAndApplyAdjustments(
        sets,
        aiResponse.adjustments,
        undefined,
        undefined,
        undefined,
        {
          contextBySetId,
          overallReadiness: aiResponse.summary?.overallReadiness,
          plateIncrementKg: options.plateIncrementKg,
          benchIncrementKg: options.benchIncrementKg,
        },
      );

      // --- Stage 2: apply AI adjustments and activate the cycle in a single transaction ---
      const applyAdjustmentsAndActivate = async (): Promise<void> => {
        for (const adj of sanitized) {
          if (adj.removeSet === true) {
            await deletePlannedSet(db, adj.set.id);
          } else if (adj.newTargetLoad != null && adj.newTargetLoad > 0) {
            if (adj.rpeDelta !== 0 && adj.set.targetRpe != null) {
              const nextRpe = clampRpe(adj.set.targetRpe + adj.rpeDelta);
              await updatePlannedSetLoad(
                db,
                adj.set.id,
                adj.newTargetLoad,
                adj.loadMultiplier,
                adj.reason,
                'ai_fatigue',
                nextRpe,
              );
            } else {
              await updatePlannedSetLoad(
                db,
                adj.set.id,
                adj.newTargetLoad,
                adj.loadMultiplier,
                adj.reason,
                'ai_fatigue',
              );
            }
          } else if (adj.rpeDelta !== 0 && adj.set.targetRpe != null) {
            const nextRpe = clampRpe(adj.set.targetRpe + adj.rpeDelta);
            await updatePlannedSetRpe(db, adj.set.id, nextRpe, adj.reason, 'ai_fatigue');
          }
        }

        await setCurrentCycle(db, cycleStart);
      };

      if (db.withBatchAsync) {
        await db.withBatchAsync(applyAdjustmentsAndActivate);
      } else {
        await applyAdjustmentsAndActivate();
      }
      cycleActivated = true;

      adjustmentSummary = buildAdjustmentSummary(sanitized);
    } catch {
      adjustmentSummary = '';
    }
  }

  if (!cycleActivated) {
    await setCurrentCycle(db, cycleStart);
  }

  return {
    ...createdProgram,
    ...(adjustmentSummary ? { adjustmentSummary } : {}),
  };
};
