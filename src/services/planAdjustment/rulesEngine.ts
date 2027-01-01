import type { PowerLogDatabase as SQLiteDatabase } from '@/src/db/types';
import type {
  CyclePhase,
  PlannedSet,
  Program,
  ProgramDay,
  ProgramWeek,
} from '@/src/domain/types';
import { formatLocalDate } from '@/src/lib/date';
import { roundToPlateIncrement, STANDARD_BARBELL_INCREMENT } from '@/src/lib/e1rm';
import { normalizeMajorMuscleGroup } from '@/src/lib/muscleRecovery';
import type { FuturePlannedSetWithContext } from '@/src/repositories/programRepository';
import type { FatigueAdjustmentRequest } from '@/src/services/aiTypes';
import { isAIConfigured, requestFatigueAdjustment } from '@/src/services/aiService';
import {
  sanitizeAndApplyAdjustments,
  type SetAdjustmentContext,
} from '@/src/services/programInstantiation/fatigueAdjustment';
import { normalizePercent } from '@/src/services/programInstantiation/normalizePercent';
import { getCurrentTrainingMaxes } from '@/src/services/programInstantiation/trainingMaxes';

import { getRecentInterventionOutcomes } from './interventionLedger';
import {
  addDaysLocal,
  analyzeFatigueSignals,
  normalizeAdjustmentLiftFamily,
} from './signalCollector';
import type {
  AdjustmentLiftFamily,
  BigThreeLift,
  InsertDeloadWeekOperation,
  LiftFamilySignal,
  NextWeekCalibrationMode,
  PlanAdjustmentOperation,
  PlanAdjustmentOptions,
  PlanAdjustmentProposal,
  PlanAdjustmentSignals,
  RemoveSetOperation,
  ShiftedDayRecord,
  ShiftedWeekRecord,
  UpdateMaxOperation,
  UpdateSetOperation,
  UpdateWeekPhaseOperation,
} from './types';

const BIG_THREE_LIFTS: readonly BigThreeLift[] = ['squat', 'bench', 'deadlift'];

const LIFT_LABELS_ZH: Record<AdjustmentLiftFamily, string> = {
  squat: '深蹲',
  bench: '卧推',
  deadlift: '硬拉',
  accessory: '辅助项',
};

const LIFT_LABELS_EN: Record<AdjustmentLiftFamily, string> = {
  squat: 'Squat',
  bench: 'Bench',
  deadlift: 'Deadlift',
  accessory: 'Accessory',
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const roundHalf = (value: number): number => Math.round(value * 2) / 2;

const round1 = (value: number): number => Math.round(value * 10) / 10;

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

const isTaperOrDeloadPhase = (phase: CyclePhase): boolean =>
  phase === 'deload' || phase === 'peak' || phase === 'test';

const resolvePlateIncrement = (
  liftFamily: AdjustmentLiftFamily,
  options?: PlanAdjustmentOptions,
): number => {
  if (
    liftFamily === 'bench' &&
    typeof options?.benchIncrementKg === 'number' &&
    Number.isFinite(options.benchIncrementKg) &&
    options.benchIncrementKg > 0
  ) {
    return options.benchIncrementKg;
  }

  if (
    typeof options?.plateIncrementKg === 'number' &&
    Number.isFinite(options.plateIncrementKg) &&
    options.plateIncrementKg > 0
  ) {
    return options.plateIncrementKg;
  }

  return STANDARD_BARBELL_INCREMENT;
};

const getBaseLoad = (set: PlannedSet): number => {
  if (typeof set.baseTargetLoad === 'number' && Number.isFinite(set.baseTargetLoad) && set.baseTargetLoad > 0) {
    return set.baseTargetLoad;
  }
  if (typeof set.targetLoad === 'number' && Number.isFinite(set.targetLoad) && set.targetLoad > 0) {
    return set.targetLoad;
  }
  return 0;
};

const hasNumericLoad = (set: PlannedSet): boolean => getBaseLoad(set) > 0;

const groupSetsByExercise = (
  sets: FuturePlannedSetWithContext[],
): Map<string, FuturePlannedSetWithContext[]> => {
  const map = new Map<string, FuturePlannedSetWithContext[]>();
  for (const item of sets) {
    const key = item.set.plannedExerciseId;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(item);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.set.setNumber - b.set.setNumber);
  }
  return map;
};

const selectSetsToRemove = (
  exerciseSets: FuturePlannedSetWithContext[],
  totalSetsInExercise: number,
  requestedTrimCount: number,
): Set<string> => {
  const removed = new Set<string>();
  if (requestedTrimCount <= 0 || totalSetsInExercise <= 1) {
    return removed;
  }

  const maxRemovable = Math.min(
    Math.floor(totalSetsInExercise / 2),
    Math.max(0, exerciseSets.length - 1),
  );
  const actualCount = Math.min(requestedTrimCount, maxRemovable);
  if (actualCount <= 0) {
    return removed;
  }

  // Always trim from the highest setNumber downward, NEVER removing setNumber === 1
  const candidates = [...exerciseSets]
    .filter((item) => item.set.setNumber > 1)
    .sort((a, b) => b.set.setNumber - a.set.setNumber);

  for (const candidate of candidates) {
    if (removed.size >= actualCount) break;
    // Never remove the last remaining set
    if (exerciseSets.length - removed.size <= 1) break;
    removed.add(candidate.set.id);
  }

  return removed;
};

interface EvaluatedLiftRule {
  factor: number;
  rpeDelta: number;
  trimCount: number;
  reasonCode: string | null;
  reasonZh: string;
  reasonEn: string;
}

const createEmptyAccessorySignal = (): LiftFamilySignal => ({
  liftFamily: 'accessory',
  completedSetCount: 0,
  avgRpe: null,
  avgRpeDeviation: null,
  missedRepSetCount: 0,
  hasPain: false,
  painNotes: [],
  sessionCount: 0,
  latestTopE1rm: null,
  baselineE1rm: null,
  e1rmTrendPct: null,
});

const evaluateMicrocycleRuleForExercise = (
  signals: PlanAdjustmentSignals,
  sampleItem: FuturePlannedSetWithContext,
  totalSetsInExercise: number,
  allowMildNextWeekOvershoot: boolean,
): EvaluatedLiftRule => {
  const liftFamily = normalizeAdjustmentLiftFamily(sampleItem.liftFamily);
  const familySignal =
    liftFamily === 'accessory' &&
    signals.byAccessoryExerciseId &&
    Object.keys(signals.byAccessoryExerciseId).length > 0
      ? (signals.byAccessoryExerciseId[sampleItem.exerciseId] ??
        createEmptyAccessorySignal())
      : signals.byLiftFamily[liftFamily];
  const isTaper = isTaperOrDeloadPhase(sampleItem.weekPhase);

  let factor = 1.0;
  let rpeDelta = 0;
  let trimCount = 0;
  let reasonCode: string | null = null;
  let reasonZh = '';
  let reasonEn = '';

  const hasDirectOvershoot =
    familySignal.avgRpeDeviation !== null && familySignal.avgRpeDeviation >= 1.5;
  const hasMissedAndOvershoot =
    familySignal.missedRepSetCount > 0 &&
    familySignal.avgRpeDeviation !== null &&
    familySignal.avgRpeDeviation >= 1.0;

  if (familySignal.hasPain) {
    if (familySignal.missedRepSetCount > 0) {
      factor = 0.85;
      rpeDelta = -0.5;
      reasonCode = 'pain_with_missed_reps';
      reasonZh = `${LIFT_LABELS_ZH[liftFamily]}存在疼痛标记且伴随掉次，下调 15% 负荷并保护关节`;
      reasonEn = `${LIFT_LABELS_EN[liftFamily]} logged pain with missed reps; reducing load by 15%`;
    } else {
      factor = 0.9;
      rpeDelta = -0.5;
      reasonCode = 'pain_reported';
      reasonZh = `${LIFT_LABELS_ZH[liftFamily]}近期记录到疼痛标记 [PAIN]，下调 10% 负荷`;
      reasonEn = `${LIFT_LABELS_EN[liftFamily]} logged [PAIN] marker; reducing load by 10%`;
    }
    if (totalSetsInExercise >= 3) {
      trimCount = 1;
    }
  } else if (hasMissedAndOvershoot) {
    const severe = (familySignal.avgRpeDeviation ?? 0) >= 2.0;
    factor = severe ? 0.9 : 0.925;
    rpeDelta = -0.5;
    reasonCode = 'missed_reps_rpe_overshoot';
    const pctLabel = severe ? '10%' : '7.5%';
    reasonZh = `${LIFT_LABELS_ZH[liftFamily]}出现掉次且 RPE 超标 (+${familySignal.avgRpeDeviation!.toFixed(1)})，下调 ${pctLabel}`;
    reasonEn = `${LIFT_LABELS_EN[liftFamily]} missed reps with +${familySignal.avgRpeDeviation!.toFixed(1)} RPE overshoot; reducing load by ${pctLabel}`;
    if (totalSetsInExercise >= 4) {
      trimCount = 1;
    }
  } else if (hasDirectOvershoot) {
    factor = 0.95;
    rpeDelta = -0.5;
    reasonCode = 'rpe_overshoot';
    reasonZh = `${LIFT_LABELS_ZH[liftFamily]}近期 RPE 超标 (+${familySignal.avgRpeDeviation!.toFixed(1)})，下调 5%`;
    reasonEn = `${LIFT_LABELS_EN[liftFamily]} RPE overshot by +${familySignal.avgRpeDeviation!.toFixed(1)}; reducing load by 5%`;
  } else if (
    allowMildNextWeekOvershoot &&
    familySignal.avgRpeDeviation !== null &&
    familySignal.avgRpeDeviation >= 1.0
  ) {
    factor = 0.975;
    rpeDelta = -0.5;
    reasonCode = 'rpe_overshoot_mild';
    reasonZh = `${LIFT_LABELS_ZH[liftFamily]}近期 RPE 偏高 (+${familySignal.avgRpeDeviation.toFixed(1)})，下周微调 -2.5%`;
    reasonEn = `${LIFT_LABELS_EN[liftFamily]} RPE ran +${familySignal.avgRpeDeviation.toFixed(1)} high; calibrating next week by -2.5%`;
  } else if (
    (liftFamily === 'squat' || liftFamily === 'deadlift') &&
    familySignal.completedSetCount === 0
  ) {
    // Lower-body cascade (squat <-> deadlift) when target has no direct signal
    const counterpart: BigThreeLift = liftFamily === 'squat' ? 'deadlift' : 'squat';
    const cpSignal = signals.byLiftFamily[counterpart];
    const cpTriggered =
      cpSignal.hasPain ||
      (cpSignal.missedRepSetCount > 0 &&
        cpSignal.avgRpeDeviation !== null &&
        cpSignal.avgRpeDeviation >= 1.0) ||
      (cpSignal.avgRpeDeviation !== null && cpSignal.avgRpeDeviation >= 1.5);
    if (cpTriggered) {
      factor = 0.975;
      rpeDelta = -0.5;
      reasonCode = 'lower_body_cascade';
      reasonZh = `${LIFT_LABELS_ZH[counterpart]}疲劳传导至下肢后链，${LIFT_LABELS_ZH[liftFamily]}保护性下调 2.5%`;
      reasonEn = `${LIFT_LABELS_EN[counterpart]} lower-body fatigue cascade; conservatively trimming ${LIFT_LABELS_EN[liftFamily]} by 2.5%`;
    }
  }

  // Projected muscle recovery < 55% on scheduledDate for primary muscle -> -5%
  const projected = sampleItem.scheduledDate
    ? signals.muscleRecoveryByDate[sampleItem.scheduledDate]
    : undefined;
  const primaryMuscle =
    sampleItem.muscleGroups.length > 0
      ? normalizeMajorMuscleGroup(sampleItem.muscleGroups[0])
      : null;

  const primaryRecoveryPct =
    projected && primaryMuscle ? projected.byMuscle[primaryMuscle] : undefined;

  if (typeof primaryRecoveryPct === 'number' && primaryRecoveryPct < 55) {
    if (factor > 0.95) {
      factor = 0.95;
      rpeDelta = Math.min(rpeDelta, -0.5);
      reasonCode = 'muscle_recovery_low';
      reasonZh = `${sampleItem.scheduledDate} ${primaryMuscle} 预计恢复度仅 ${primaryRecoveryPct}%，下调 5% 负荷`;
      reasonEn = `${primaryMuscle} projected at ${primaryRecoveryPct}% recovery on ${sampleItem.scheduledDate}; reducing load by 5%`;
    }
  }

  // Fresh readiness: avgRpeDeviation <= -1.5, no pain, no missed reps, non-deload/peak/test, not cutting
  const primaryMuscleFatigued =
    typeof primaryRecoveryPct === 'number' && primaryRecoveryPct < 55;
  if (
    factor === 1.0 &&
    !primaryMuscleFatigued &&
    !isTaper &&
    !signals.nutritionDeficitActive &&
    !familySignal.hasPain &&
    familySignal.missedRepSetCount === 0 &&
    familySignal.avgRpeDeviation !== null &&
    familySignal.avgRpeDeviation <= -1.5
  ) {
    factor = 1.025;
    rpeDelta = 0.5;
    reasonCode = 'fresh_readiness';
    reasonZh = `${LIFT_LABELS_ZH[liftFamily]}近期 RPE 低于计划 (${familySignal.avgRpeDeviation.toFixed(1)}) 且恢复充沛，小幅上调 2.5%`;
    reasonEn = `${LIFT_LABELS_EN[liftFamily]} RPE ran below target (${familySignal.avgRpeDeviation.toFixed(1)}) with fresh readiness; bumping load by +2.5%`;
  }

  // Strict clamp [0.85, 1.025], and max 1.0 in deload/peak/test
  const maxFactor = isTaper ? 1.0 : 1.025;
  factor = clamp(factor, 0.85, maxFactor);
  if (isTaper && rpeDelta > 0) {
    rpeDelta = 0;
  }

  return {
    factor,
    rpeDelta,
    trimCount,
    reasonCode,
    reasonZh,
    reasonEn,
  };
};

const makeUpdateSetOp = (
  item: FuturePlannedSetWithContext,
  after: PlannedSet,
  factor: number,
  rpeDelta: number,
  reasonZh: string,
  reasonEn: string,
  idPrefix: string,
  updateBaseLoad = false,
): UpdateSetOperation => ({
  kind: 'update_set',
  id: `${idPrefix}:update_set:${item.set.id}`,
  groupKey: `W${item.weekNumber}D${item.dayNumber}:${item.set.plannedExerciseId}`,
  plannedSetId: item.set.id,
  plannedExerciseId: item.set.plannedExerciseId,
  programDayId: item.programDayId,
  weekNumber: item.weekNumber,
  dayNumber: item.dayNumber,
  dayTitle: item.dayTitle,
  scheduledDate: item.scheduledDate,
  exerciseNameZh: item.exerciseNameZh,
  exerciseNameEn: item.exerciseNameEn,
  liftFamily: normalizeAdjustmentLiftFamily(item.liftFamily),
  setNumber: item.set.setNumber,
  setLabel: item.set.setLabel,
  updateBaseLoad,
  before: { ...item.set },
  after,
  factor,
  rpeDelta,
  reasonZh,
  reasonEn,
});

const makeRemoveSetOp = (
  item: FuturePlannedSetWithContext,
  reasonZh: string,
  reasonEn: string,
  idPrefix: string,
): RemoveSetOperation => ({
  kind: 'remove_set',
  id: `${idPrefix}:remove_set:${item.set.id}`,
  groupKey: `W${item.weekNumber}D${item.dayNumber}:${item.set.plannedExerciseId}`,
  plannedSetId: item.set.id,
  plannedExerciseId: item.set.plannedExerciseId,
  programDayId: item.programDayId,
  weekNumber: item.weekNumber,
  dayNumber: item.dayNumber,
  dayTitle: item.dayTitle,
  scheduledDate: item.scheduledDate,
  exerciseNameZh: item.exerciseNameZh,
  exerciseNameEn: item.exerciseNameEn,
  liftFamily: normalizeAdjustmentLiftFamily(item.liftFamily),
  setNumber: item.set.setNumber,
  setLabel: item.set.setLabel,
  before: { ...item.set },
  reasonZh,
  reasonEn,
});

export const buildIntraWeekProposal = (
  signals: PlanAdjustmentSignals,
  futureSets: FuturePlannedSetWithContext[],
  options?: PlanAdjustmentOptions,
): PlanAdjustmentProposal => {
  const currentWeekSets = futureSets.filter((s) => s.weekNumber === signals.currentWeek);
  const grouped = groupSetsByExercise(currentWeekSets);
  const operations: PlanAdjustmentOperation[] = [];
  const reasonCodes = new Set<string>(signals.reasonCodes);

  for (const exerciseSets of grouped.values()) {
    const sample = exerciseSets[0];
    const totalSetsInExercise = Math.max(sample.totalSetsInExercise, exerciseSets.length);
    const liftFamily = normalizeAdjustmentLiftFamily(sample.liftFamily);
    const rule = evaluateMicrocycleRuleForExercise(signals, sample, totalSetsInExercise, false);

    if (rule.factor === 1.0 && rule.rpeDelta === 0 && rule.trimCount === 0) {
      continue;
    }
    if (rule.reasonCode) {
      reasonCodes.add(rule.reasonCode);
    }

    // Avoid repeatedly trimming another set if this exercise was already adjusted at the same factor
    const alreadyAdjustedAtSameFactor = exerciseSets.every(
      (item) =>
        item.set.adjustmentSource === 'plan_adjustment_intra_week' &&
        typeof item.set.adjustmentFactor === 'number' &&
        Math.abs(item.set.adjustmentFactor - rule.factor) < 0.001,
    );

    const removedIds = alreadyAdjustedAtSameFactor
      ? new Set<string>()
      : selectSetsToRemove(exerciseSets, totalSetsInExercise, rule.trimCount);

    for (const item of exerciseSets) {
      if (removedIds.has(item.set.id)) {
        operations.push(
          makeRemoveSetOp(
            item,
            `${rule.reasonZh}（削减末组退阶容量）`,
            `${rule.reasonEn} (trimming last back-off set)`,
            'intra_week',
          ),
        );
        continue;
      }

      if (hasNumericLoad(item.set)) {
        if (rule.factor === 1.0) continue;
        const baseLoad = getBaseLoad(item.set);
        const increment = resolvePlateIncrement(liftFamily, options);
        const newLoad = roundToPlateIncrement(baseLoad * rule.factor, increment);
        if (!(newLoad > 0)) continue;
        if (item.set.targetLoad === newLoad && item.set.baseTargetLoad === baseLoad) {
          continue;
        }

        const after: PlannedSet = {
          ...item.set,
          baseTargetLoad: baseLoad,
          targetLoad: newLoad,
          adjustmentFactor: round3(rule.factor),
          adjustmentReason: rule.reasonZh,
          adjustmentSource: 'plan_adjustment_intra_week',
        };
        operations.push(
          makeUpdateSetOp(
            item,
            after,
            round3(rule.factor),
            0,
            rule.reasonZh,
            rule.reasonEn,
            'intra_week',
            false,
          ),
        );
      } else if (typeof item.set.targetRpe === 'number' && Number.isFinite(item.set.targetRpe)) {
        if (rule.rpeDelta === 0) continue;
        const clampedDelta = clamp(roundHalf(rule.rpeDelta), -0.5, 0.5);
        const newRpe = clamp(roundHalf(item.set.targetRpe + clampedDelta), 5.5, 9.5);
        const actualDelta = roundHalf(newRpe - item.set.targetRpe);
        if (actualDelta === 0) continue;

        const after: PlannedSet = {
          ...item.set,
          targetRpe: newRpe,
          adjustmentFactor: 1,
          adjustmentReason: rule.reasonZh,
          adjustmentSource: 'plan_adjustment_intra_week',
        };
        operations.push(
          makeUpdateSetOp(
            item,
            after,
            1,
            actualDelta,
            rule.reasonZh,
            rule.reasonEn,
            'intra_week',
            false,
          ),
        );
      }
    }
  }

  const updateCount = operations.filter((op) => op.kind === 'update_set').length;
  const removeCount = operations.filter((op) => op.kind === 'remove_set').length;
  const shouldPrompt =
    operations.length > 0 &&
    signals.readinessLevel !== 'green' &&
    signals.readinessLevel !== 'unknown';

  const summaryZh =
    operations.length === 0
      ? `第 ${signals.currentWeek} 周剩余训练无需调整，按原计划执行即可`
      : `第 ${signals.currentWeek} 周微调：调整 ${updateCount} 组目标负荷/RPE${removeCount > 0 ? `，精简 ${removeCount} 组退阶容量` : ''}`;
  const summaryEn =
    operations.length === 0
      ? `No adjustments needed for remaining Week ${signals.currentWeek} sets`
      : `Week ${signals.currentWeek} calibration: ${updateCount} set(s) updated${removeCount > 0 ? `, ${removeCount} back-off set(s) trimmed` : ''}`;

  return {
    scope: 'intra_week',
    mode: 'targeted_load',
    triggerSource: options?.triggerSource ?? 'post_workout',
    programId: signals.programId,
    cycleId: signals.cycleId,
    readinessLevel: signals.readinessLevel,
    shouldPrompt,
    titleZh: `第 ${signals.currentWeek} 周余下训练动态校准`,
    titleEn: `Week ${signals.currentWeek} Intra-Week Calibration`,
    summaryZh,
    summaryEn,
    reasonCodes: Array.from(reasonCodes),
    signals,
    operations,
    usedAi: false,
  };
};

export const buildNextWeekProposal = (
  signals: PlanAdjustmentSignals,
  nextWeekSets: FuturePlannedSetWithContext[],
  nextWeekMeta: Pick<ProgramWeek, 'id' | 'weekNumber' | 'phase' | 'focus'> | null,
  mode: NextWeekCalibrationMode,
  options?: PlanAdjustmentOptions,
): PlanAdjustmentProposal => {
  const targetWeekNumber = nextWeekMeta?.weekNumber ?? signals.currentWeek + 1;
  const grouped = groupSetsByExercise(nextWeekSets);
  const operations: PlanAdjustmentOperation[] = [];
  const reasonCodes = new Set<string>(signals.reasonCodes);

  if (mode === 'early_deload') {
    reasonCodes.add('early_deload');
    const deloadFactor = 0.875;
    const deloadRpeDelta = -1.0;

    if (nextWeekMeta && nextWeekMeta.phase !== 'deload') {
      const phaseOp: UpdateWeekPhaseOperation = {
        kind: 'update_week_phase',
        id: `next_week:update_week_phase:${nextWeekMeta.id}`,
        groupKey: `W${targetWeekNumber}:phase`,
        programWeekId: nextWeekMeta.id,
        weekNumber: targetWeekNumber,
        beforePhase: nextWeekMeta.phase,
        afterPhase: 'deload',
        beforeFocus: nextWeekMeta.focus,
        afterFocus: '主动减载与疲劳清除',
        reasonZh: `将第 ${targetWeekNumber} 周调整为减载周（Deload），统一降载降量以清除累积疲劳`,
        reasonEn: `Convert Week ${targetWeekNumber} to a Deload week to dissipate accumulated fatigue`,
      };
      operations.push(phaseOp);
    }

    for (const exerciseSets of grouped.values()) {
      const sample = exerciseSets[0];
      const totalSetsInExercise = Math.max(sample.totalSetsInExercise, exerciseSets.length);
      const liftFamily = normalizeAdjustmentLiftFamily(sample.liftFamily);
      const trimCount = totalSetsInExercise >= 2 ? Math.floor(totalSetsInExercise / 2) : 0;
      const removedIds = selectSetsToRemove(exerciseSets, totalSetsInExercise, trimCount);

      for (const item of exerciseSets) {
        if (removedIds.has(item.set.id)) {
          operations.push(
            makeRemoveSetOp(
              item,
              `第 ${targetWeekNumber} 周减载：精简退阶组以降低总容量`,
              `Week ${targetWeekNumber} early deload: trimming back-off volume`,
              'next_week_deload',
            ),
          );
          continue;
        }

        const hasLoad = hasNumericLoad(item.set);
        const baseLoad = getBaseLoad(item.set);
        const increment = resolvePlateIncrement(liftFamily, options);
        const newLoad = hasLoad
          ? roundToPlateIncrement(baseLoad * deloadFactor, increment)
          : item.set.targetLoad;

        const hasRpe =
          typeof item.set.targetRpe === 'number' && Number.isFinite(item.set.targetRpe);
        const newRpe = hasRpe
          ? clamp(roundHalf(item.set.targetRpe! + deloadRpeDelta), 5.0, 8.5)
          : item.set.targetRpe;
        const actualRpeDelta =
          hasRpe && newRpe != null ? roundHalf(newRpe - item.set.targetRpe!) : 0;

        if (
          newLoad === item.set.targetLoad &&
          newRpe === item.set.targetRpe &&
          (!hasLoad || item.set.baseTargetLoad === baseLoad)
        ) {
          continue;
        }

        const after: PlannedSet = {
          ...item.set,
          baseTargetLoad: hasLoad ? baseLoad : item.set.baseTargetLoad,
          targetLoad: hasLoad && newLoad && newLoad > 0 ? newLoad : item.set.targetLoad,
          targetRpe: newRpe,
          adjustmentFactor: hasLoad ? deloadFactor : 1,
          adjustmentReason: `第 ${targetWeekNumber} 周提前减载：87.5% 负荷与 RPE -1.0`,
          adjustmentSource: 'plan_adjustment_next_week_deload',
        };

        operations.push(
          makeUpdateSetOp(
            item,
            after,
            hasLoad ? deloadFactor : 1,
            actualRpeDelta,
            `第 ${targetWeekNumber} 周提前减载：按基准重量 87.5% 执行并降低目标 RPE`,
            `Week ${targetWeekNumber} early deload: 87.5% of base load and RPE -1.0`,
            'next_week_deload',
            false,
          ),
        );
      }
    }
  } else if (mode === 'volume_trim') {
    reasonCodes.add('volume_trim');
    for (const exerciseSets of grouped.values()) {
      const sample = exerciseSets[0];
      const totalSetsInExercise = Math.max(sample.totalSetsInExercise, exerciseSets.length);
      if (totalSetsInExercise < 3) continue;

      const maxRemovable = Math.floor(totalSetsInExercise / 2);
      const trimCount =
        signals.readinessLevel === 'red'
          ? maxRemovable
          : Math.min(maxRemovable, Math.max(1, Math.floor((totalSetsInExercise - 1) / 2)));

      const removedIds = selectSetsToRemove(exerciseSets, totalSetsInExercise, trimCount);
      for (const item of exerciseSets) {
        if (!removedIds.has(item.set.id)) continue;
        operations.push(
          makeRemoveSetOp(
            item,
            `第 ${targetWeekNumber} 周控量保强度：保留顶组负荷，精简退阶组`,
            `Week ${targetWeekNumber} volume trim: preserving top-set load while trimming back-off volume`,
            'next_week_trim',
          ),
        );
      }
    }
  } else {
    // targeted_load
    for (const exerciseSets of grouped.values()) {
      const sample = exerciseSets[0];
      const totalSetsInExercise = Math.max(sample.totalSetsInExercise, exerciseSets.length);
      const liftFamily = normalizeAdjustmentLiftFamily(sample.liftFamily);
      const rule = evaluateMicrocycleRuleForExercise(signals, sample, totalSetsInExercise, true);

      if (rule.factor === 1.0 && rule.rpeDelta === 0) {
        continue;
      }
      if (rule.reasonCode) {
        reasonCodes.add(rule.reasonCode);
      }

      for (const item of exerciseSets) {
        if (hasNumericLoad(item.set)) {
          if (rule.factor === 1.0) continue;
          const baseLoad = getBaseLoad(item.set);
          const increment = resolvePlateIncrement(liftFamily, options);
          const newLoad = roundToPlateIncrement(baseLoad * rule.factor, increment);
          if (!(newLoad > 0)) continue;
          if (item.set.targetLoad === newLoad && item.set.baseTargetLoad === baseLoad) {
            continue;
          }

          const after: PlannedSet = {
            ...item.set,
            baseTargetLoad: baseLoad,
            targetLoad: newLoad,
            adjustmentFactor: round3(rule.factor),
            adjustmentReason: rule.reasonZh,
            adjustmentSource: 'plan_adjustment_next_week',
          };
          operations.push(
            makeUpdateSetOp(
              item,
              after,
              round3(rule.factor),
              0,
              rule.reasonZh,
              rule.reasonEn,
              'next_week_load',
              false,
            ),
          );
        } else if (typeof item.set.targetRpe === 'number' && Number.isFinite(item.set.targetRpe)) {
          if (rule.rpeDelta === 0) continue;
          const clampedDelta = clamp(roundHalf(rule.rpeDelta), -0.5, 0.5);
          const newRpe = clamp(roundHalf(item.set.targetRpe + clampedDelta), 5.5, 9.5);
          const actualDelta = roundHalf(newRpe - item.set.targetRpe);
          if (actualDelta === 0) continue;

          const after: PlannedSet = {
            ...item.set,
            targetRpe: newRpe,
            adjustmentFactor: 1,
            adjustmentReason: rule.reasonZh,
            adjustmentSource: 'plan_adjustment_next_week',
          };
          operations.push(
            makeUpdateSetOp(
              item,
              after,
              1,
              actualDelta,
              rule.reasonZh,
              rule.reasonEn,
              'next_week_load',
              false,
            ),
          );
        }
      }
    }
  }

  const updateCount = operations.filter((op) => op.kind === 'update_set').length;
  const removeCount = operations.filter((op) => op.kind === 'remove_set').length;
  const shouldPrompt =
    operations.length > 0 &&
    signals.readinessLevel !== 'green' &&
    signals.readinessLevel !== 'unknown';

  const modeTitleZh: Record<NextWeekCalibrationMode, string> = {
    targeted_load: `第 ${targetWeekNumber} 周定向负荷校准`,
    volume_trim: `第 ${targetWeekNumber} 周控量保强度`,
    early_deload: `第 ${targetWeekNumber} 周提前主动减载`,
  };
  const modeTitleEn: Record<NextWeekCalibrationMode, string> = {
    targeted_load: `Week ${targetWeekNumber} Targeted Load Calibration`,
    volume_trim: `Week ${targetWeekNumber} Volume Trim`,
    early_deload: `Week ${targetWeekNumber} Early Deload`,
  };

  const summaryZh =
    operations.length === 0
      ? `第 ${targetWeekNumber} 周暂无需要调整的训练组`
      : mode === 'early_deload'
        ? `将第 ${targetWeekNumber} 周转为减载周：调整 ${updateCount} 组负荷/RPE，精简 ${removeCount} 组退阶容量`
        : mode === 'volume_trim'
          ? `第 ${targetWeekNumber} 周保留顶组负荷，精简 ${removeCount} 组退阶容量`
          : `第 ${targetWeekNumber} 周定向校准 ${updateCount} 组目标负荷/RPE`;

  const summaryEn =
    operations.length === 0
      ? `No changes required for Week ${targetWeekNumber}`
      : mode === 'early_deload'
        ? `Convert Week ${targetWeekNumber} to Deload: ${updateCount} set(s) lowered, ${removeCount} back-off set(s) trimmed`
        : mode === 'volume_trim'
          ? `Week ${targetWeekNumber} volume trim: top-set loads kept, ${removeCount} back-off set(s) removed`
          : `Week ${targetWeekNumber} targeted calibration: ${updateCount} set(s) updated`;

  return {
    scope: 'next_week',
    mode,
    triggerSource: options?.triggerSource ?? 'weekly_review',
    programId: signals.programId,
    cycleId: signals.cycleId,
    readinessLevel: signals.readinessLevel,
    shouldPrompt,
    titleZh: modeTitleZh[mode],
    titleEn: modeTitleEn[mode],
    summaryZh,
    summaryEn,
    reasonCodes: Array.from(reasonCodes),
    signals,
    operations,
    usedAi: false,
  };
};

export const buildMacroTmProposal = (
  signals: PlanAdjustmentSignals,
  allFutureSets: FuturePlannedSetWithContext[],
  currentMaxes: Partial<Record<BigThreeLift, number>>,
  overrides?: Partial<Record<BigThreeLift, number>>,
  options?: PlanAdjustmentOptions,
): PlanAdjustmentProposal => {
  const operations: PlanAdjustmentOperation[] = [];
  const reasonCodes = new Set<string>();
  const changedLifts: Array<{
    liftType: BigThreeLift;
    beforeOneRm: number;
    afterOneRm: number;
    reasonZh: string;
    reasonEn: string;
  }> = [];

  for (const liftType of BIG_THREE_LIFTS) {
    const rec = signals.macroRecommendations.find((r) => r.liftType === liftType);
    const increment = resolvePlateIncrement(liftType, options);

    const rawBefore = currentMaxes[liftType] ?? rec?.currentTm ?? 0;
    const beforeOneRm =
      typeof rawBefore === 'number' && Number.isFinite(rawBefore) && rawBefore > 0
        ? round1(rawBefore)
        : 0;

    let afterOneRm = 0;
    let reasonZh = '';
    let reasonEn = '';

    const overrideVal = overrides?.[liftType];
    if (typeof overrideVal === 'number' && Number.isFinite(overrideVal) && overrideVal > 0) {
      afterOneRm = roundToPlateIncrement(overrideVal, increment);
      const delta = round1(afterOneRm - beforeOneRm);
      reasonZh = `手动重算 ${LIFT_LABELS_ZH[liftType]} TM：${beforeOneRm}kg → ${afterOneRm}kg（${delta >= 0 ? '+' : ''}${delta}kg）`;
      reasonEn = `Manual ${LIFT_LABELS_EN[liftType]} TM recalibration: ${beforeOneRm}kg → ${afterOneRm}kg (${delta >= 0 ? '+' : ''}${delta}kg)`;
      reasonCodes.add(`macro_tm_override_${liftType}`);
    } else if (rec && rec.shouldAdjust && rec.recommendedTm > 0) {
      afterOneRm = rec.recommendedTm;
      reasonZh = rec.reasonZh;
      reasonEn = rec.reasonEn;
      reasonCodes.add(`macro_tm_drift_${liftType}`);
    } else {
      continue;
    }

    if (!(afterOneRm > 0) || Math.abs(afterOneRm - beforeOneRm) < 0.05) {
      continue;
    }

    const deltaKg = round1(afterOneRm - beforeOneRm);
    const deltaPct = beforeOneRm > 0 ? round1((deltaKg / beforeOneRm) * 100) : 0;

    const maxOp: UpdateMaxOperation = {
      kind: 'update_max',
      id: `macro_tm:update_max:${liftType}`,
      groupKey: `macro_tm:${liftType}`,
      liftType,
      beforeOneRm,
      afterOneRm,
      deltaKg,
      deltaPct,
      reasonZh,
      reasonEn,
    };
    operations.push(maxOp);
    changedLifts.push({ liftType, beforeOneRm, afterOneRm, reasonZh, reasonEn });
  }

  // Recompute all future uncompleted sets for changed lift families
  for (const change of changedLifts) {
    const increment = resolvePlateIncrement(change.liftType, options);
    const matchingSets = allFutureSets.filter(
      (item) => normalizeAdjustmentLiftFamily(item.liftFamily) === change.liftType,
    );

    for (const item of matchingSets) {
      const baseLoad = getBaseLoad(item.set);
      const pctNorm = normalizePercent(item.set.targetPercent);
      let rawNewBaseLoad: number | null = null;

      if (!pctNorm.skipped && pctNorm.ratio != null) {
        rawNewBaseLoad = change.afterOneRm * pctNorm.ratio;
      } else if (change.beforeOneRm > 0 && baseLoad > 0) {
        rawNewBaseLoad = baseLoad * (change.afterOneRm / change.beforeOneRm);
      }

      if (rawNewBaseLoad === null || !Number.isFinite(rawNewBaseLoad) || rawNewBaseLoad <= 0) {
        continue;
      }

      const newBaseLoad = roundToPlateIncrement(rawNewBaseLoad, increment);
      if (!(newBaseLoad > 0)) continue;

      // Preserve any active deload / fatigue adjustment factor on this set so macro TM
      // recalibration updates baseTargetLoad without wiping out active protective modifiers.
      let activeFactor = 1;
      if (
        typeof item.set.adjustmentFactor === 'number' &&
        Number.isFinite(item.set.adjustmentFactor) &&
        item.set.adjustmentFactor > 0 &&
        Math.abs(item.set.adjustmentFactor - 1) > 0.001 &&
        item.set.adjustmentSource !== 'plan_adjustment_macro_tm'
      ) {
        activeFactor = item.set.adjustmentFactor;
      } else if (
        baseLoad > 0 &&
        typeof item.set.targetLoad === 'number' &&
        Number.isFinite(item.set.targetLoad) &&
        item.set.targetLoad > 0 &&
        Math.abs(item.set.targetLoad - baseLoad) > 0.05
      ) {
        activeFactor = round3(item.set.targetLoad / baseLoad);
      }

      const preservedFactor = round3(activeFactor);
      const newTargetLoad =
        Math.abs(preservedFactor - 1) > 0.001
          ? roundToPlateIncrement(newBaseLoad * preservedFactor, increment)
          : newBaseLoad;
      if (!(newTargetLoad > 0)) continue;

      if (
        item.set.targetLoad === newTargetLoad &&
        item.set.baseTargetLoad === newBaseLoad &&
        (item.set.adjustmentFactor ?? 1) === preservedFactor
      ) {
        continue;
      }

      const after: PlannedSet = {
        ...item.set,
        baseTargetLoad: newBaseLoad,
        targetLoad: newTargetLoad,
        adjustmentFactor: preservedFactor,
        adjustmentReason: change.reasonZh,
        adjustmentSource: 'plan_adjustment_macro_tm',
      };

      operations.push(
        makeUpdateSetOp(
          item,
          after,
          preservedFactor,
          0,
          change.reasonZh,
          change.reasonEn,
          'macro_tm',
          true,
        ),
      );
    }
  }

  const maxCount = operations.filter((op) => op.kind === 'update_max').length;
  const setCount = operations.filter((op) => op.kind === 'update_set').length;

  const summaryZh =
    operations.length === 0
      ? '三大项 TM 与未来周期负荷均在合理区间，暂无需重算'
      : `重算 ${maxCount} 项训练最大值（TM），并同步更新后续 ${setCount} 组计划基准重量`;
  const summaryEn =
    operations.length === 0
      ? 'Big-3 Training Maxes are well-calibrated; no macro recalibration needed'
      : `Recalibrating ${maxCount} Training Max(es) and updating ${setCount} future planned set(s)`;

  return {
    scope: 'macro_tm',
    mode: 'macro_tm',
    triggerSource: options?.triggerSource ?? 'manual_program',
    programId: signals.programId,
    cycleId: signals.cycleId,
    readinessLevel: signals.readinessLevel,
    shouldPrompt: operations.length > 0,
    titleZh: '大周期三大项 TM 重算与负荷重映射',
    titleEn: 'Macro Training Max Recalibration',
    summaryZh,
    summaryEn,
    reasonCodes: Array.from(reasonCodes),
    signals,
    operations,
    usedAi: false,
  };
};

const createFallbackSignals = (
  programId: string,
  currentWeekNumber: number,
  currentPhase: CyclePhase,
  referenceDate: string,
): PlanAdjustmentSignals =>
  analyzeFatigueSignals({
    programId,
    currentWeek: currentWeekNumber,
    currentDay: 1,
    currentPhase,
    referenceDate,
    recentSessions: [],
    recentSets: [],
    macroSets: [],
    muscleEntries7d: [],
    upcomingScheduledDates: [],
    programWeeks: [],
    nutritionDeficitActive: false,
    currentMaxes: {},
  });

export const buildInsertDeloadWeekProposal = (
  program: Program,
  allWeeks: ProgramWeek[],
  currentWeekNumber: number,
  futureDays: ProgramDay[],
  options?: PlanAdjustmentOptions,
): PlanAdjustmentProposal => {
  const sortedWeeks = [...allWeeks].sort((a, b) => a.weekNumber - b.weekNumber);
  const sourceWeek =
    sortedWeeks.find((w) => w.weekNumber === currentWeekNumber) ??
    [...sortedWeeks].reverse().find((w) => w.weekNumber <= currentWeekNumber) ??
    sortedWeeks[0];

  const referenceDate = options?.referenceDate ?? formatLocalDate(new Date());
  const signals =
    options?.signals ??
    createFallbackSignals(
      program.id,
      currentWeekNumber,
      sourceWeek?.phase ?? 'accumulation',
      referenceDate,
    );

  const operations: PlanAdjustmentOperation[] = [];
  if (sourceWeek) {
    const newWeekNumber = currentWeekNumber + 1;
    const weeksToShift = sortedWeeks.filter((w) => w.weekNumber > currentWeekNumber);
    const shiftedWeekIds = new Set(weeksToShift.map((w) => w.id));

    const shiftedWeeks: ShiftedWeekRecord[] = weeksToShift.map((w) => ({
      programWeekId: w.id,
      fromWeekNumber: w.weekNumber,
      toWeekNumber: w.weekNumber + 1,
    }));

    const shiftedDays: ShiftedDayRecord[] = futureDays
      .filter((day) => shiftedWeekIds.has(day.programWeekId))
      .map((day) => ({
        programDayId: day.id,
        fromDate: day.scheduledDate,
        toDate: day.scheduledDate ? addDaysLocal(day.scheduledDate, 7) : undefined,
      }));

    const op: InsertDeloadWeekOperation = {
      kind: 'insert_deload_week',
      id: `insert_deload:${program.id}:after_w${currentWeekNumber}`,
      groupKey: `insert_deload:W${newWeekNumber}`,
      programId: program.id,
      insertAfterWeekNumber: currentWeekNumber,
      sourceWeekNumber: sourceWeek.weekNumber,
      newWeekNumber,
      loadMultiplier: 0.875,
      rpeDelta: -1.0,
      previousDurationWeeks: program.durationWeeks,
      shiftedWeeks,
      shiftedDays,
      reasonZh: `在第 ${currentWeekNumber} 周后插入第 ${newWeekNumber} 周减载周（87.5% 负荷、RPE -1.0、精简退阶组），并将后续 ${shiftedWeeks.length} 周顺延 1 周`,
      reasonEn: `Insert Deload Week ${newWeekNumber} after Week ${currentWeekNumber} (87.5% load, RPE -1.0, trimmed back-off sets) and shift ${shiftedWeeks.length} subsequent week(s) by +1 week`,
    };
    operations.push(op);
  }

  const newWeekNumber = currentWeekNumber + 1;
  const shiftedCount =
    operations[0]?.kind === 'insert_deload_week' ? operations[0].shiftedWeeks.length : 0;

  return {
    scope: 'insert_deload',
    mode: 'insert_deload',
    triggerSource: options?.triggerSource ?? 'manual_program',
    programId: program.id,
    cycleId: signals.cycleId,
    readinessLevel: signals.readinessLevel,
    shouldPrompt: operations.length > 0,
    titleZh: `插入第 ${newWeekNumber} 周减载周`,
    titleEn: `Insert Deload Week ${newWeekNumber}`,
    summaryZh:
      operations.length > 0
        ? `克隆第 ${currentWeekNumber} 周结构生成第 ${newWeekNumber} 周减载周（87.5% 负荷，RPE -1.0），后续 ${shiftedCount} 周顺延 +7 天`
        : '当前计划暂无可用周次模板，无法插入减载周',
    summaryEn:
      operations.length > 0
        ? `Clone Week ${currentWeekNumber} into Deload Week ${newWeekNumber} (87.5% load, RPE -1.0) and shift ${shiftedCount} subsequent week(s) by +7 days`
        : 'No source week available to insert a deload week',
    reasonCodes: ['insert_deload_week', ...signals.reasonCodes.filter((c) => c !== 'on_track')],
    signals,
    operations,
    usedAi: false,
  };
};

export const enhanceProposalWithAi = async (
  db: SQLiteDatabase,
  proposal: PlanAdjustmentProposal,
  futureSets: FuturePlannedSetWithContext[],
): Promise<PlanAdjustmentProposal> => {
  if (proposal.scope !== 'intra_week' && proposal.scope !== 'next_week') {
    return {
      ...proposal,
      usedAi: false,
      aiNoteZh: 'AI 微调仅支持周内或下周微周期校准，已保留本地规则方案',
      aiNoteEn: 'AI enhancement only applies to intra-week and next-week scopes; keeping deterministic proposal',
    };
  }

  if (!isAIConfigured()) {
    return {
      ...proposal,
      usedAi: false,
      aiNoteZh: '未配置 AI 服务，已使用本地运动科学规则引擎生成方案',
      aiNoteEn: 'AI service not configured; using deterministic sports-science rules engine',
    };
  }

  if (futureSets.length === 0) {
    return proposal;
  }

  try {
    const [trainingMaxes, recentOutcomes] = await Promise.all([
      getCurrentTrainingMaxes(db),
      getRecentInterventionOutcomes(db, proposal.programId, 5),
    ]);
    const dates = futureSets
      .map((s) => s.scheduledDate)
      .filter((d) => d.length > 0)
      .sort();
    const startDate = dates[0] ?? proposal.signals.referenceDate;
    const endDate = dates[dates.length - 1] ?? startDate;
    const startWeek = futureSets[0]?.weekNumber ?? proposal.signals.currentWeek;

    const liftTrends = BIG_THREE_LIFTS.map((lift) => {
      const sig = proposal.signals.byLiftFamily[lift];
      const deltaPct = sig?.e1rmTrendPct ?? undefined;
      const trend: 'up' | 'flat' | 'down' | 'unknown' =
        typeof deltaPct === 'number'
          ? deltaPct >= 2
            ? 'up'
            : deltaPct <= -2
              ? 'down'
              : 'flat'
          : 'unknown';
      return {
        liftFamily: lift,
        currentE1rm: sig?.latestTopE1rm ?? undefined,
        deltaPct,
        trend,
      };
    });

    const recoveryDates = Object.keys(proposal.signals.muscleRecoveryByDate).sort();
    const nearestProjection =
      proposal.signals.muscleRecoveryByDate[startDate] ??
      (recoveryDates.length > 0
        ? proposal.signals.muscleRecoveryByDate[recoveryDates[0]]
        : undefined);
    const muscleRecoverySummary = nearestProjection
      ? [...nearestProjection.entries]
          .sort((a, b) => a.recoveryPct - b.recoveryPct)
          .slice(0, 20)
          .map((entry) => ({
            muscleGroup: entry.muscleGroup,
            readinessPct: entry.recoveryPct,
            status: entry.status,
          }))
      : undefined;

    const clampText = (value: string, maxLen: number): string =>
      value.length <= maxLen ? value : `${value.slice(0, Math.max(0, maxLen - 1))}…`;

    const deterministicOpsSummary = proposal.operations.slice(0, 30).map((op) => {
      let line: string;
      if (op.kind === 'update_set') {
        line = `W${op.weekNumber}D${op.dayNumber} ${op.exerciseNameEn} Set ${op.setNumber}: ${op.before.targetLoad ?? 'RPE'} -> ${op.after.targetLoad ?? op.after.targetRpe ?? 'same'} (${op.reasonEn})`;
      } else if (op.kind === 'remove_set') {
        line = `W${op.weekNumber}D${op.dayNumber} ${op.exerciseNameEn} Set ${op.setNumber}: remove (${op.reasonEn})`;
      } else if (op.kind === 'update_week_phase') {
        line = `Week ${op.weekNumber}: phase ${op.beforePhase} -> ${op.afterPhase}`;
      } else {
        line = op.reasonEn;
      }
      return clampText(line, 240);
    });

    const rawPainNotes =
      proposal.signals.painNotes.length > 0
        ? clampText(proposal.signals.painNotes.join('; '), 500)
        : undefined;

    const enrichedPayload: FatigueAdjustmentRequest = {
      programId: proposal.programId,
      strategy: proposal.mode,
      adjustmentWindow: {
        startDate,
        endDate,
        startWeek,
        weeksToAdjust: 1,
      },
      userMaxes: {
        squat: trainingMaxes.squat?.value || undefined,
        bench: trainingMaxes.bench?.value || undefined,
        deadlift: trainingMaxes.deadlift?.value || undefined,
      },
      fatigueSignals: {
        recentCompletionRate: proposal.signals.recentCompletionRate,
        recentRpeDeviation: proposal.signals.overallAvgRpeDeviation ?? undefined,
        lastDeloadWeeksAgo: proposal.signals.lastDeloadWeeksAgo ?? undefined,
        avgRpe: proposal.signals.overallAvgRpe ?? undefined,
        painNotes: rawPainNotes,
      },
      liftTrends,
      ...(muscleRecoverySummary && muscleRecoverySummary.length > 0
        ? { muscleRecoverySummary }
        : {}),
      consecutiveFatigueWeeks: proposal.signals.consecutiveHighFatigueWeeks,
      ...(deterministicOpsSummary.length > 0 ? { deterministicOpsSummary } : {}),
      ...(recentOutcomes.length > 0
        ? {
            recentInterventionOutcomes: recentOutcomes.map((item) => ({
              appliedAt: clampText(item.appliedAt, 40),
              triggerType: clampText(item.triggerType, 60),
              summary: clampText(item.summary, 240),
              rpeDeviationBefore: item.rpeDeviationBefore,
              rpeDeviationAfter: item.rpeDeviationAfter,
              verdict: item.verdict,
            })),
          }
        : {}),
      plannedSetsPreview: futureSets.map((item) => ({
        plannedSetId: item.set.id,
        weekNumber: item.weekNumber,
        weekPhase: item.weekPhase,
        dayNumber: item.dayNumber,
        scheduledDate: item.scheduledDate,
        exerciseName: item.exerciseNameEn || item.exerciseNameZh,
        liftFamily: item.liftFamily,
        role: item.role,
        setLabel: item.set.setLabel ?? `Set ${item.set.setNumber}`,
        targetReps: item.set.targetReps,
        targetRepRange: item.set.targetRepRange,
        targetLoad: item.set.targetLoad,
        targetRpe: item.set.targetRpe,
        targetPercent: item.set.targetPercent,
      })),
    };

    const aiResponse = await requestFatigueAdjustment(enrichedPayload);

    const contextBySetId = new Map<string, SetAdjustmentContext>();
    const setItemById = new Map<string, FuturePlannedSetWithContext>();
    for (const item of futureSets) {
      setItemById.set(item.set.id, item);
      contextBySetId.set(item.set.id, {
        weekPhase: item.weekPhase,
        exerciseRole: item.role,
        liftFamily: item.liftFamily,
      });
    }

    const sanitized = sanitizeAndApplyAdjustments(
      futureSets.map((item) => item.set),
      aiResponse.adjustments ?? [],
      undefined,
      undefined,
      undefined,
      {
        contextBySetId,
        overallReadiness: aiResponse.summary?.overallReadiness,
      },
    );

    if (sanitized.length === 0) {
      return {
        ...proposal,
        usedAi: false,
        aiNoteZh: 'AI 未返回需修改的有效组次，已保留本地规则建议',
        aiNoteEn: 'AI returned no actionable sanitized patches; keeping deterministic proposal',
      };
    }

    // Preserve any non-set operations (e.g., UpdateWeekPhaseOperation) and surgically merge
    // AI set operations per plannedSetId so untouched sets keep their deterministic safety/deload ops.
    const nonSetOps = proposal.operations.filter(
      (op) => op.kind !== 'update_set' && op.kind !== 'remove_set',
    );
    const futureOrderBySetId = new Map<string, number>();
    const totalSetsByExercise = new Map<string, number>();
    const seenCountsByExercise = new Map<string, number>();
    for (let idx = 0; idx < futureSets.length; idx += 1) {
      const item = futureSets[idx];
      const exId = item.set.plannedExerciseId;
      futureOrderBySetId.set(item.set.id, idx);
      const nextSeen = (seenCountsByExercise.get(exId) ?? 0) + 1;
      seenCountsByExercise.set(exId, nextSeen);
      const declaredTotal = Math.max(item.totalSetsInExercise, nextSeen);
      totalSetsByExercise.set(
        exId,
        Math.max(totalSetsByExercise.get(exId) ?? 0, declaredTotal),
      );
    }

    const getMaxRemovableForExercise = (plannedExerciseId: string): number => {
      const total = totalSetsByExercise.get(plannedExerciseId) ?? 0;
      return total <= 1 ? 0 : Math.floor(total / 2);
    };

    const removedByExercise = new Map<string, number>();
    const aiOpsBySetId = new Map<string, PlanAdjustmentOperation>();
    const aiHandledSetIds = new Set<string>();

    for (const adj of sanitized) {
      const item = setItemById.get(adj.set.id);
      if (!item) continue;

      if (adj.removeSet === true) {
        // Hard invariant: never remove setNumber === 1
        if (item.set.setNumber === 1) continue;
        const exId = item.set.plannedExerciseId;
        const maxRemovable = getMaxRemovableForExercise(exId);
        const removedSoFar = removedByExercise.get(exId) ?? 0;
        if (removedSoFar >= maxRemovable) continue;

        removedByExercise.set(exId, removedSoFar + 1);
        aiHandledSetIds.add(item.set.id);
        aiOpsBySetId.set(
          item.set.id,
          makeRemoveSetOp(item, adj.reason, adj.reason, 'ai'),
        );
        continue;
      }

      const baseLoad = getBaseLoad(item.set);
      const hasLoad = baseLoad > 0 && adj.newTargetLoad != null;
      const newRpe =
        adj.rpeDelta !== 0 && typeof item.set.targetRpe === 'number'
          ? clamp(roundHalf(item.set.targetRpe + adj.rpeDelta), 5.5, 9.5)
          : item.set.targetRpe;

      if (
        (!hasLoad || adj.newTargetLoad === item.set.targetLoad) &&
        newRpe === item.set.targetRpe
      ) {
        continue;
      }

      const after: PlannedSet = {
        ...item.set,
        baseTargetLoad: hasLoad ? baseLoad : item.set.baseTargetLoad,
        targetLoad: hasLoad ? adj.newTargetLoad : item.set.targetLoad,
        targetRpe: newRpe,
        adjustmentFactor: round3(adj.loadMultiplier),
        adjustmentReason: adj.reason,
        adjustmentSource: 'plan_adjustment_ai',
      };

      // Only mark as AI-handled when an actual delta operation is stored, so AI echoing
      // an unchanged set (1.0x / 0 rpeDelta) never drops deterministic deload/safety ops.
      aiHandledSetIds.add(item.set.id);
      aiOpsBySetId.set(
        item.set.id,
        makeUpdateSetOp(
          item,
          after,
          round3(adj.loadMultiplier),
          adj.rpeDelta,
          adj.reason,
          adj.reason,
          'ai',
          false,
        ),
      );
    }

    const aiSetOps = Array.from(aiOpsBySetId.values());
    if (aiSetOps.length === 0) {
      return {
        ...proposal,
        usedAi: false,
        aiNoteZh: 'AI 建议与当前计划无差异，已保留本地规则方案',
        aiNoteEn: 'AI suggestions produced no delta; keeping deterministic proposal',
      };
    }

    // Retain deterministic update_set / remove_set operations for sets NOT touched by AI,
    // while enforcing the shared per-exercise 50% volume removal safety cap.
    const retainedRuleSetOps: PlanAdjustmentOperation[] = [];
    for (const op of proposal.operations) {
      if (op.kind !== 'update_set' && op.kind !== 'remove_set') continue;
      if (aiHandledSetIds.has(op.plannedSetId)) continue;

      if (op.kind === 'remove_set') {
        if (op.setNumber === 1) continue;
        const maxRemovable = getMaxRemovableForExercise(op.plannedExerciseId);
        const removedSoFar = removedByExercise.get(op.plannedExerciseId) ?? 0;
        if (removedSoFar >= maxRemovable) continue;
        removedByExercise.set(op.plannedExerciseId, removedSoFar + 1);
      }

      retainedRuleSetOps.push(op);
    }

    const mergedSetOps = [...aiSetOps, ...retainedRuleSetOps].sort((a, b) => {
      const aSetId = a.kind === 'update_set' || a.kind === 'remove_set' ? a.plannedSetId : '';
      const bSetId = b.kind === 'update_set' || b.kind === 'remove_set' ? b.plannedSetId : '';
      const aIdx = futureOrderBySetId.get(aSetId) ?? Number.MAX_SAFE_INTEGER;
      const bIdx = futureOrderBySetId.get(bSetId) ?? Number.MAX_SAFE_INTEGER;
      return aIdx - bIdx;
    });

    const mergedOps = [...nonSetOps, ...mergedSetOps];
    const mainReason = aiResponse.summary?.mainReason?.trim();
    const hasRetainedRuleOps = retainedRuleSetOps.length > 0;

    const summaryZh = hasRetainedRuleOps
      ? mainReason
        ? `AI 增强校准（AI ${aiSetOps.length} 组 + 规则保留 ${retainedRuleSetOps.length} 组）：${mainReason}`
        : `AI 增强校准：AI 调整 ${aiSetOps.length} 组，保留本地规则 ${retainedRuleSetOps.length} 组`
      : mainReason
        ? `AI 增强校准（${aiSetOps.length} 组）：${mainReason}`
        : `AI 增强校准：共生成 ${aiSetOps.length} 项安全校验后的调整`;

    const summaryEn = hasRetainedRuleOps
      ? mainReason
        ? `AI-enhanced calibration (${aiSetOps.length} AI + ${retainedRuleSetOps.length} rule set(s)): ${mainReason}`
        : `AI-enhanced calibration: ${aiSetOps.length} AI set op(s) merged with ${retainedRuleSetOps.length} rule set op(s)`
      : mainReason
        ? `AI-enhanced calibration (${aiSetOps.length} set(s)): ${mainReason}`
        : `AI-enhanced calibration: ${aiSetOps.length} sanitized set operation(s)`;

    return {
      ...proposal,
      mode: 'ai_enhanced',
      operations: mergedOps,
      shouldPrompt:
        mergedOps.length > 0 &&
        ((proposal.readinessLevel !== 'green' && proposal.readinessLevel !== 'unknown') ||
          aiSetOps.length > 0),
      usedAi: true,
      aiNoteZh: mainReason || '已结合 AI 疲劳分析并经本地安全护栏校验',
      aiNoteEn: mainReason || 'Enhanced with AI fatigue reasoning and sanitized by safety rules',
      summaryZh,
      summaryEn,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown AI error';
    return {
      ...proposal,
      usedAi: false,
      aiNoteZh: `AI 请求失败（${message}），已自动回退至本地规则引擎方案`,
      aiNoteEn: `AI request failed (${message}); fell back to deterministic rules proposal`,
    };
  }
};
