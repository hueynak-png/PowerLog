import type { CyclePhase, ExerciseCategory, ExerciseRole, WorkoutSet } from '@/src/domain/types';
import i18n from '@/src/i18n';

export interface SetLoadGuidance {
  action: 'add' | 'hold' | 'reduce' | 'stop';
  severity: 'info' | 'warning' | 'alert';
  title: string;
  message: string;
  adjustmentPercent: number;
}

export interface SetGuidanceContext {
  exerciseRole?: ExerciseRole;
  exerciseCategory?: ExerciseCategory;
  equipment?: string;
  currentPhase?: CyclePhase;
  hasPain?: boolean;
  painNote?: string;
}

export const getPhaseDefaultTargetRpe = (phase?: CyclePhase): number | null => {
  switch (phase) {
    case 'deload':
      return 6;
    case 'entry':
      return 7;
    case 'maintenance':
      return 7;
    case 'accumulation':
      return 7.5;
    case 'intensification':
      return 8;
    case 'peak':
      return 8.5;
    case 'test':
      return 9;
    default:
      return null;
  }
};

const buildStopGuidance = (): SetLoadGuidance => ({
  action: 'stop',
  severity: 'alert',
  title: i18n.t('guidance.stopAddingLoad', { defaultValue: 'Stop adding load' }),
  message: i18n.t('guidance.stopAddingLoadMessage', {
    defaultValue: 'Recent sets are too close to failure. Keep the next set conservative or end this exercise.',
  }),
  adjustmentPercent: -7.5,
});

const buildReduceGuidance = (adjustmentPercent: number): SetLoadGuidance => ({
  action: 'reduce',
  severity: 'warning',
  title: i18n.t('guidance.reduceNextSet', { defaultValue: 'Reduce next set' }),
  message: i18n.t('guidance.reduceNextSetMessage', {
    defaultValue: 'The last set was harder than target. Drop 2.5–5% to stay in the planned RPE zone.',
  }),
  adjustmentPercent,
});

const buildHoldGuidance = (message?: string): SetLoadGuidance => ({
  action: 'hold',
  severity: 'info',
  title: i18n.t('guidance.holdThisLoad', { defaultValue: 'Hold this load' }),
  message:
    message ??
    i18n.t('guidance.holdThisLoadMessage', {
      defaultValue: 'The last set landed near the target RPE. Keep the same weight for the next set.',
    }),
  adjustmentPercent: 0,
});

export const getSetLoadGuidance = (
  sets: WorkoutSet[],
  context?: SetGuidanceContext,
): SetLoadGuidance | null => {
  if (context?.hasPain === true) {
    return {
      action: 'stop',
      severity: 'alert',
      title: i18n.t('guidance.painStopTitle', { defaultValue: 'Joint discomfort flagged' }),
      message: i18n.t('guidance.painStopMessage', {
        defaultValue:
          'Pain or joint discomfort is flagged. Stop adding load, reduce weight/sets, or switch to a pain-free whitelist alternative.',
      }),
      adjustmentPercent: -10,
    };
  }

  const completedWorking = sets
    .filter((set) => set.completed && !set.isWarmup)
    .sort((a, b) => a.setNumber - b.setNumber);

  if (completedWorking.length === 0) {
    return null;
  }

  const completedWithRpe = completedWorking.filter((set) => typeof set.actualRpe === 'number');

  if (completedWithRpe.length === 0) {
    const lastWorking = completedWorking[completedWorking.length - 1];
    const repDeficit =
      typeof lastWorking.plannedReps === 'number' && typeof lastWorking.actualReps === 'number'
        ? lastWorking.plannedReps - lastWorking.actualReps
        : 0;

    if (repDeficit >= 2) {
      return buildStopGuidance();
    }

    if (repDeficit === 1) {
      return buildReduceGuidance(-5);
    }

    return null;
  }

  const last = completedWithRpe[completedWithRpe.length - 1];
  const targetRpe = last.plannedRpe ?? getPhaseDefaultTargetRpe(context?.currentPhase);
  const repDeficit =
    typeof last.plannedReps === 'number' && typeof last.actualReps === 'number'
      ? last.plannedReps - last.actualReps
      : 0;
  const isAccessory = context?.exerciseRole === 'accessory';
  const isPeakOrTestSingle =
    (context?.currentPhase === 'peak' || context?.currentPhase === 'test') &&
    (last.plannedReps ?? last.actualReps ?? 0) <= 1;

  const lastTwo = completedWithRpe.slice(-2);
  const twoHardSets =
    lastTwo.length === 2 &&
    lastTwo.every((set) => {
      const t = set.plannedRpe ?? getPhaseDefaultTargetRpe(context?.currentPhase);
      return t != null && typeof set.actualRpe === 'number' && set.actualRpe >= t + 1;
    });

  // STOP (alert, -7.5)
  const missedTwoOrZero =
    repDeficit >= 2 || (typeof last.plannedReps === 'number' && last.plannedReps >= 1 && last.actualReps === 0);
  const twoHardSetsTrigger =
    (!isAccessory && twoHardSets) ||
    (isAccessory && twoHardSets && (repDeficit >= 1 || (last.actualRpe ?? 0) >= 10));
  const nonPeakHighRpeTrigger = !isAccessory && !isPeakOrTestSingle && (last.actualRpe ?? 0) >= 9.5;
  const peakSingleTrigger =
    !isAccessory &&
    isPeakOrTestSingle &&
    targetRpe != null &&
    (last.actualRpe ?? 0) >= Math.max(9.5, targetRpe + 1);

  if (missedTwoOrZero || twoHardSetsTrigger || nonPeakHighRpeTrigger || peakSingleTrigger) {
    return buildStopGuidance();
  }

  // REDUCE (warning)
  if (repDeficit === 1) {
    return buildReduceGuidance(-5);
  }

  const actualRpe = last.actualRpe!;
  if (targetRpe != null && actualRpe - targetRpe >= 1.5) {
    return buildReduceGuidance(-5);
  }

  if (targetRpe != null && actualRpe - targetRpe >= 1.0) {
    if (isAccessory && last.plannedRpe == null && actualRpe <= 9.5) {
      return buildHoldGuidance();
    }
    return buildReduceGuidance(-3.5);
  }

  // ADD (info)
  if (targetRpe != null && targetRpe - actualRpe >= 1.0) {
    if (context?.currentPhase === 'deload') {
      return buildHoldGuidance(
        i18n.t('guidance.deloadHoldMessage', {
          defaultValue: 'Deload phase: conserve recovery and keep weight steady instead of adding load.',
        }),
      );
    }

    const adjustmentPercent = !isAccessory && targetRpe - actualRpe >= 1.5 ? 3.5 : 2.5;
    const message = isAccessory
      ? i18n.t('guidance.addAccessoryLoadMessage', {
          defaultValue:
            'The last set was easier than target. Use rep-first double progression before adding 2.5% load if technique felt solid.',
        })
      : i18n.t('guidance.addALittleWeightMessage', {
          defaultValue: 'The last set was easier than target. Add 2.5–5% if technique felt solid.',
        });

    return {
      action: 'add',
      severity: 'info',
      title: i18n.t('guidance.addALittleWeight', { defaultValue: 'Add a little weight' }),
      message,
      adjustmentPercent,
    };
  }

  // HOLD (info, 0)
  return buildHoldGuidance();
};
