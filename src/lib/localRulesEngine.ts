import type { CyclePhase, Exercise, RuleSuggestion, WorkoutSet } from '@/src/domain/types';
import { calculateCompletionRate, getWorkingSets } from '@/src/lib/volume';
import { getRpeDeviation, isMainLift } from '@/src/lib/rpe';
import i18n from '@/src/i18n';

export interface RuleEngineContext {
  currentPhase?: CyclePhase;
  hasPain?: boolean;
  muscleReadinessPct?: number | null;
}

type RpeDataSet = WorkoutSet & {
  plannedRpe: number;
  actualRpe: number;
};

const RPE_OVERSHOOT_THRESHOLD = 1;
const RPE_UNDERSHOOT_THRESHOLD = 1;
const RPE_UNDERSHOOT_SINGLE_SET_THRESHOLD = 1.5;
const RPE_UNDERSHOOT_AVERAGE_THRESHOLD = 1.5;
const MAIN_LIFT_COMPLETION_THRESHOLD = 0.8;
const LOW_MUSCLE_READINESS_THRESHOLD_PCT = 50;
const BACKOFF_OR_DELOAD_PATTERN = /back-?off|deload|退阶|减载/;

const hasRpeData = (set: WorkoutSet): set is RpeDataSet =>
  typeof set.plannedRpe === 'number' && typeof set.actualRpe === 'number';

const isEnglishLocale = (): boolean => i18n.language?.toLowerCase().startsWith('en') ?? false;

function getExerciseLabel(exercise?: Exercise): string {
  if (!exercise) {
    return '';
  }

  if (isEnglishLocale()) {
    return exercise.nameEn;
  }

  return exercise.nameZh || exercise.nameEn;
}

function isBackoffOrDeloadSet(set: WorkoutSet): boolean {
  const label = (set.setLabel ?? '').trim().toLowerCase();
  if (!label) {
    return false;
  }

  return BACKOFF_OR_DELOAD_PATTERN.test(label);
}

function withExercisePrefix(exercise: Exercise | undefined, message: string): string {
  const label = getExerciseLabel(exercise);
  if (!label || message.startsWith(label)) {
    return message;
  }

  return isEnglishLocale() ? `${label}: ${message}` : `${label}：${message}`;
}

export function checkRpeOvershoot(set: WorkoutSet, exercise?: Exercise): RuleSuggestion | null {
  if (set.isWarmup || !set.completed || !hasRpeData(set)) {
    return null;
  }

  const deviation = getRpeDeviation(set.plannedRpe, set.actualRpe);
  if (deviation < RPE_OVERSHOOT_THRESHOLD) {
    return null;
  }

  const suggestedAdjustmentPercent = deviation >= 1.5 ? -5 : -3.5;

  return {
    type: 'reduce_weight',
    severity: 'warning',
    suggestedAdjustmentPercent,
    message: withExercisePrefix(
      exercise,
      i18n.t('guidance.overshotRpe', {
        setNumber: set.setNumber,
        deviation: deviation.toFixed(1),
        defaultValue: `Set ${set.setNumber} overshot planned RPE by ${deviation.toFixed(1)}. Consider reducing weight 2.5-5%.`,
      }),
    ),
  };
}

export function checkConsecutiveOvershoot(sets: WorkoutSet[], exercise?: Exercise): RuleSuggestion | null {
  const completedSets = sets
    .filter((set) => set.completed && !set.isWarmup)
    .slice()
    .sort((a, b) => a.setNumber - b.setNumber);

  if (completedSets.length < 2) {
    return null;
  }

  const lastTwoSets = completedSets.slice(-2);
  const bothOvershot = lastTwoSets.every((set) => {
    if (!hasRpeData(set)) {
      return false;
    }

    return getRpeDeviation(set.plannedRpe, set.actualRpe) >= RPE_OVERSHOOT_THRESHOLD;
  });

  if (!bothOvershot) {
    return null;
  }

  return {
    type: 'stop_adding',
    severity: 'alert',
    message: withExercisePrefix(
      exercise,
      i18n.t('guidance.consecutiveOvershoot', {
        defaultValue: 'Two consecutive completed sets overshot the planned RPE. Stop adding load or reduce weight.',
      }),
    ),
  };
}

export function checkMainLiftCompletion(sets: WorkoutSet[], exercise: Exercise): RuleSuggestion | null {
  if (!isMainLift(exercise)) {
    return null;
  }

  const workingSets = getWorkingSets(sets);
  if (workingSets.length === 0) {
    return null;
  }

  const completionRate = calculateCompletionRate(workingSets);
  if (completionRate >= MAIN_LIFT_COMPLETION_THRESHOLD) {
    return null;
  }

  return {
    type: 'main_lift_underperformed',
    severity: 'warning',
    message: withExercisePrefix(
      exercise,
      i18n.t('guidance.mainLiftCompletionLow', {
        rate: (completionRate * 100).toFixed(0),
        defaultValue: `Main lift completion rate is ${(completionRate * 100).toFixed(0)}%, below the 80% target.`,
      }),
    ),
  };
}

export function checkMissedReps(sets: WorkoutSet[], exercise?: Exercise): RuleSuggestion | null {
  const completedWorking = sets.filter((set) => set.completed && !set.isWarmup);
  const exerciseLabel = getExerciseLabel(exercise);
  const exerciseName = exerciseLabel || 'Exercise';
  const prefix = exerciseLabel ? `${exerciseLabel}${isEnglishLocale() ? ': ' : '：'}` : '';

  let hasSingleDeficit = false;
  for (const set of completedWorking) {
    if (typeof set.plannedReps !== 'number' || typeof set.actualReps !== 'number') {
      continue;
    }

    const deficit = set.plannedReps - set.actualReps;
    if (deficit >= 2) {
      return {
        type: 'stop_adding',
        severity: 'alert',
        suggestedAdjustmentPercent: -7.5,
        message: withExercisePrefix(
          exercise,
          i18n.t('guidance.missedMultipleReps', {
            exercise: exerciseName,
            defaultValue: `${prefix}Missed 2 or more planned reps. Stop adding load and reduce weight by 7.5% or end the exercise.`,
          }),
        ),
      };
    }

    if (deficit === 1) {
      hasSingleDeficit = true;
    }
  }

  if (hasSingleDeficit) {
    return {
      type: 'reduce_weight',
      severity: 'warning',
      suggestedAdjustmentPercent: -5,
      message: withExercisePrefix(
        exercise,
        i18n.t('guidance.missedSingleRep', {
          exercise: exerciseName,
          defaultValue: `${prefix}Missed 1 planned rep. Reduce weight by 5% on the next set.`,
        }),
      ),
    };
  }

  return null;
}

/**
 * Generates strictly non-contradictory coaching suggestions for an exercise.
 *
 * Resolves ONE primary load-direction tier per exercise:
 *   pain_alert > stop_adding (missed >= 2 reps / consecutive overshoot)
 *   > reduce_weight (missed 1 rep / RPE overshoot) > increase_weight (gated by readiness & phase)
 *
 * Never emits both `increase_weight` and `reduce_weight`/`stop_adding` for the same exercise.
 */
export function generateSuggestions(
  sets: WorkoutSet[],
  exercise?: Exercise,
  context?: RuleEngineContext,
): RuleSuggestion[] {
  const suggestions: RuleSuggestion[] = [];
  const english = isEnglishLocale();
  const exerciseName = getExerciseLabel(exercise) || 'Exercise';

  const readinessPct =
    typeof context?.muscleReadinessPct === 'number' && Number.isFinite(context.muscleReadinessPct)
      ? Math.max(0, Math.min(100, Math.round(context.muscleReadinessPct)))
      : null;
  const lowMuscleReadiness =
    readinessPct !== null && readinessPct < LOW_MUSCLE_READINESS_THRESHOLD_PCT;

  // Tier 1: Pain / joint discomfort (highest safety priority)
  let primaryLoadDirective: RuleSuggestion | null = null;

  if (context?.hasPain) {
    primaryLoadDirective = {
      type: 'pain_alert',
      severity: 'alert',
      suggestedAdjustmentPercent: -10,
      message: withExercisePrefix(
        exercise,
        i18n.t('guidance.painAlertMessage', {
          defaultValue:
            'Pain or joint discomfort is flagged. Stop adding load, reduce weight/sets, or switch to a pain-free alternative.',
        }),
      ),
    };
  }

  // Evaluate overshoot & missed-rep candidates
  const missedReps = checkMissedReps(sets, exercise);
  const consecutiveOvershoot = checkConsecutiveOvershoot(sets, exercise);

  let rpeReduceSuggestion: RuleSuggestion | null = null;
  if (!consecutiveOvershoot) {
    const overshotSets = sets.filter((set): set is RpeDataSet => {
      if (!set.completed || set.isWarmup || !hasRpeData(set)) {
        return false;
      }

      return getRpeDeviation(set.plannedRpe, set.actualRpe) >= RPE_OVERSHOOT_THRESHOLD;
    });

    if (overshotSets.length === 1) {
      const worstSet = overshotSets[0];
      if (worstSet) {
        rpeReduceSuggestion = checkRpeOvershoot(worstSet, exercise);
      }
    } else if (overshotSets.length > 1) {
      const deviations = overshotSets.map((set) => getRpeDeviation(set.plannedRpe, set.actualRpe));
      const maxDeviation = Math.max(...deviations);
      const avgDeviation = deviations.reduce((sum, value) => sum + value, 0) / deviations.length;
      const count = overshotSets.length;

      rpeReduceSuggestion = {
        type: 'reduce_weight',
        severity: 'warning',
        suggestedAdjustmentPercent: maxDeviation >= 1.5 ? -5 : -3.5,
        message: withExercisePrefix(
          exercise,
          i18n.t('guidance.overshotRpeSummary', {
            exercise: exerciseName,
            count,
            deviation: avgDeviation.toFixed(1),
            defaultValue: english
              ? `${count} sets overshot the planned RPE by ${avgDeviation.toFixed(1)} on average. Consider reducing weight 2.5-5%.`
              : `${count} 组平均超出计划 RPE ${avgDeviation.toFixed(1)}，建议减重 2.5-5%。`,
          }),
        ),
      };
    }
  }

  // Tier 2: Stop adding load (missed >= 2 reps OR consecutive RPE overshoot)
  if (!primaryLoadDirective) {
    if (missedReps?.type === 'stop_adding') {
      primaryLoadDirective = missedReps;
    } else if (consecutiveOvershoot) {
      primaryLoadDirective = consecutiveOvershoot;
    }
  }

  // Tier 3: Reduce load (missed 1 rep OR RPE overshoot)
  if (!primaryLoadDirective) {
    if (missedReps?.type === 'reduce_weight') {
      primaryLoadDirective = missedReps;
    } else if (rpeReduceSuggestion) {
      primaryLoadDirective = rpeReduceSuggestion;
    }
  }

  // Tier 4: Increase load (only when NO pain, NO stop, NO reduce, NOT deload, and main lift)
  const skipUndershoot =
    primaryLoadDirective !== null ||
    context?.currentPhase === 'deload' ||
    context?.hasPain ||
    (exercise !== undefined && !isMainLift(exercise));

  if (!skipUndershoot) {
    const candidateSets = sets
      .filter((set): set is RpeDataSet => {
        if (!set.completed || set.isWarmup || isBackoffOrDeloadSet(set) || !hasRpeData(set)) {
          return false;
        }

        return true;
      })
      .sort((a, b) => a.setNumber - b.setNumber);

    if (candidateSets.length > 0) {
      const deviations = candidateSets.map((set) => set.plannedRpe - set.actualRpe);
      const avgDeviation = deviations.reduce((sum, value) => sum + value, 0) / deviations.length;
      const lastDeviation = deviations[deviations.length - 1] ?? 0;
      const lightCount = deviations.filter((value) => value >= RPE_UNDERSHOOT_THRESHOLD).length;

      let shouldSuggestIncrease: boolean;
      if (candidateSets.length >= 2) {
        const lastTwoLight = deviations
          .slice(-2)
          .every((value) => value >= RPE_UNDERSHOOT_THRESHOLD);
        const sustainedLight =
          avgDeviation >= RPE_UNDERSHOOT_AVERAGE_THRESHOLD &&
          lastDeviation >= RPE_UNDERSHOOT_THRESHOLD;
        shouldSuggestIncrease = lastTwoLight || sustainedLight;
      } else {
        shouldSuggestIncrease = lastDeviation >= RPE_UNDERSHOOT_SINGLE_SET_THRESHOLD;
      }

      if (shouldSuggestIncrease) {
        if (lowMuscleReadiness) {
          primaryLoadDirective = {
            type: 'stop_adding',
            severity: 'info',
            suggestedAdjustmentPercent: 0,
            message: withExercisePrefix(
              exercise,
              english
                ? `Target muscle readiness is low (${readinessPct}%). Hold current weight instead of increasing load and prioritize recovery.`
                : `目标肌群恢复度仅 ${readinessPct}%，暂不加重，保持当前重量并优先恢复。`,
            ),
          };
        } else {
          const deviationText = avgDeviation.toFixed(1);
          primaryLoadDirective = {
            type: 'increase_weight',
            severity: 'info',
            suggestedAdjustmentPercent: 2.5,
            message: withExercisePrefix(
              exercise,
              i18n.t('guidance.undershotRpeSummary', {
                exercise: exerciseName,
                count: lightCount,
                deviation: deviationText,
                defaultValue: english
                  ? `Overall RPE is ${deviationText} below plan (${lightCount} light ${lightCount === 1 ? 'set' : 'sets'}). Consider a small weight increase next time.`
                  : `整体低于计划 RPE ${deviationText}（${lightCount} 组偏轻），下次可考虑小幅加重。`,
              }),
            ),
          };
        }
      }
    }
  }

  if (primaryLoadDirective) {
    suggestions.push(primaryLoadDirective);
  }

  // Orthogonal completion-rate check (does not contradict load direction)
  if (exercise) {
    const mainLiftCompletion = checkMainLiftCompletion(sets, exercise);
    if (mainLiftCompletion) {
      suggestions.push(mainLiftCompletion);
    }
  }

  return suggestions;
}
