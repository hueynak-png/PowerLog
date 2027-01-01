import type { CyclePhase } from '@/src/domain/types';
import {
  getLoadIncrementForEquipment,
  parseRepRange,
  roundToIncrement,
} from '@/src/lib/exerciseProgression';

export type DoubleProgressionAction = 'add_load' | 'add_reps' | 'hold' | 'reduce_load';

export interface DoubleProgressionSetSample {
  actualWeight?: number | null;
  actualReps?: number | null;
  actualRpe?: number | null;
  plannedReps?: number | null;
  plannedRepRange?: string | null;
  completed?: boolean;
  isWarmup?: boolean;
}

export interface DoubleProgressionExposure {
  date: string;
  sets: readonly DoubleProgressionSetSample[];
  hasPain?: boolean;
}

export interface DoubleProgressionInput {
  exposures: readonly DoubleProgressionExposure[];
  targetRepRange?: string | null;
  targetReps?: number | null;
  targetRpe?: number | null;
  equipment?: string;
  muscleGroups?: string[];
  currentPhase?: CyclePhase;
  hasPain?: boolean;
}

export interface DoubleProgressionRecommendation {
  action: DoubleProgressionAction;
  currentWeight: number | null;
  recommendedWeight: number | null;
  incrementKg: number;
  targetRepMin: number;
  targetRepMax: number;
  recommendedReps: number;
  allSetsHitTop: boolean;
  avgRpe: number | null;
  rationaleZh: string;
  rationaleEn: string;
}

type ValidWorkingSet = DoubleProgressionSetSample & {
  actualWeight: number;
  actualReps: number;
};

const extractValidWorkingSets = (sets: readonly DoubleProgressionSetSample[]): ValidWorkingSet[] =>
  sets.filter(
    (set): set is ValidWorkingSet =>
      set.completed !== false &&
      set.isWarmup !== true &&
      typeof set.actualWeight === 'number' &&
      Number.isFinite(set.actualWeight) &&
      set.actualWeight > 0 &&
      typeof set.actualReps === 'number' &&
      Number.isFinite(set.actualReps) &&
      set.actualReps > 0,
  );

const selectPrimaryWorkingWeight = (sets: readonly ValidWorkingSet[]): number => {
  const counts = new Map<number, { count: number; lastIdx: number }>();
  sets.forEach((set, idx) => {
    const rounded = Math.round(set.actualWeight * 10) / 10;
    const prev = counts.get(rounded);
    if (prev) {
      prev.count += 1;
      prev.lastIdx = idx;
    } else {
      counts.set(rounded, { count: 1, lastIdx: idx });
    }
  });

  let bestWeight = sets[0].actualWeight;
  let bestCount = 0;
  let bestLastIdx = -1;
  counts.forEach((entry, weight) => {
    if (
      entry.count > bestCount ||
      (entry.count === bestCount &&
        (weight > bestWeight || (weight === bestWeight && entry.lastIdx > bestLastIdx)))
    ) {
      bestWeight = weight;
      bestCount = entry.count;
      bestLastIdx = entry.lastIdx;
    }
  });
  return bestWeight;
};

const formatKg = (weight: number): string =>
  Number.isInteger(weight) ? String(weight) : String(Math.round(weight * 10) / 10);

const computeAverageRpe = (sets: readonly ValidWorkingSet[]): number | null => {
  const values = sets
    .map((set) => set.actualRpe)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  if (values.length === 0) return null;
  return Math.round((values.reduce((sum, val) => sum + val, 0) / values.length) * 10) / 10;
};

/**
 * Pure Double Progression engine for non-Big-3, accessory, variation, and
 * unknown-1RM lifts. Progresses reps across the target rep range first and
 * recommends an equipment-rounded load increase only once all working sets hit
 * the top of the range under controlled RPE without pain.
 */
export const computeDoubleProgression = (
  input: DoubleProgressionInput,
): DoubleProgressionRecommendation => {
  const sortedExposures = [...input.exposures].sort((a, b) => a.date.localeCompare(b.date));

  let latestExposure: DoubleProgressionExposure | null = null;
  let latestSets: ValidWorkingSet[] = [];
  for (let i = sortedExposures.length - 1; i >= 0; i -= 1) {
    const sets = extractValidWorkingSets(sortedExposures[i].sets);
    if (sets.length > 0) {
      latestExposure = sortedExposures[i];
      latestSets = sets;
      break;
    }
  }

  const inferredRange =
    parseRepRange(input.targetRepRange, input.targetReps) ??
    parseRepRange(
      latestSets.find((s) => s.plannedRepRange)?.plannedRepRange,
      latestSets.find((s) => typeof s.plannedReps === 'number')?.plannedReps,
    ) ?? { min: 8, max: 12 };

  const targetRepMin = inferredRange.min;
  const targetRepMax = Math.max(inferredRange.min, inferredRange.max);

  if (!latestExposure || latestSets.length === 0) {
    const fallbackIncrement = getLoadIncrementForEquipment(input.equipment, 0, input.muscleGroups);
    return {
      action: 'hold',
      currentWeight: null,
      recommendedWeight: null,
      incrementKg: fallbackIncrement,
      targetRepMin,
      targetRepMax,
      recommendedReps: targetRepMin,
      allSetsHitTop: false,
      avgRpe: null,
      rationaleZh: `暂无有效历史工作组，建议先以可控重量完成 ${targetRepMin}-${targetRepMax} 次建立基线。`,
      rationaleEn: `No completed working sets yet — establish a baseline load in the ${targetRepMin}-${targetRepMax} rep range.`,
    };
  }

  const currentWeight = selectPrimaryWorkingWeight(latestSets);
  const incrementKg = getLoadIncrementForEquipment(
    input.equipment,
    currentWeight,
    input.muscleGroups,
  );
  const avgRpe = computeAverageRpe(latestSets);
  const minReps = Math.min(...latestSets.map((set) => set.actualReps));
  const avgReps = latestSets.reduce((sum, set) => sum + set.actualReps, 0) / latestSets.length;
  const missedFloorCount = latestSets.filter((set) => set.actualReps < targetRepMin).length;
  const allSetsHitTop = latestSets.every((set) => set.actualReps >= targetRepMax);

  const hasPain = input.hasPain === true || latestExposure.hasPain === true;
  if (hasPain) {
    const rawDrop = Math.max(0, currentWeight * 0.9);
    let reduced = roundToIncrement(rawDrop, incrementKg);
    if (reduced >= currentWeight && currentWeight > incrementKg) {
      reduced = roundToIncrement(currentWeight - incrementKg, incrementKg);
    }
    return {
      action: 'reduce_load',
      currentWeight,
      recommendedWeight: reduced,
      incrementKg,
      targetRepMin,
      targetRepMax,
      recommendedReps: targetRepMin,
      allSetsHitTop,
      avgRpe,
      rationaleZh: `上次训练标记有不适或疼痛，建议回调至 ${formatKg(reduced)} kg（${targetRepMin} 次）或更换无痛替代动作。`,
      rationaleEn: `Pain was flagged on the last exposure — reduce load to ${formatKg(reduced)} kg (${targetRepMin} reps) or swap to a pain-free variation.`,
    };
  }

  const targetRpe =
    typeof input.targetRpe === 'number' && Number.isFinite(input.targetRpe)
      ? input.targetRpe
      : null;

  const severeRpeOvershoot =
    avgRpe !== null &&
    ((targetRpe !== null && avgRpe >= targetRpe + 1.5) || avgRpe >= 9.5);
  const mildRpeOvershoot =
    avgRpe !== null &&
    ((targetRpe !== null && avgRpe >= targetRpe + 1.0) || (targetRpe === null && avgRpe >= 9.0));

  const severeRepMiss = minReps <= targetRepMin - 2 || missedFloorCount >= 2;

  if (severeRepMiss || severeRpeOvershoot) {
    const rawDrop = Math.max(0, currentWeight * 0.94);
    let reduced = roundToIncrement(rawDrop, incrementKg);
    if (reduced >= currentWeight && currentWeight > incrementKg) {
      reduced = roundToIncrement(currentWeight - incrementKg, incrementKg);
    }
    return {
      action: 'reduce_load',
      currentWeight,
      recommendedWeight: reduced,
      incrementKg,
      targetRepMin,
      targetRepMax,
      recommendedReps: targetRepMin,
      allSetsHitTop,
      avgRpe,
      rationaleZh: severeRepMiss
        ? `多组未达下限 ${targetRepMin} 次，建议下调至 ${formatKg(reduced)} kg 稳住动作质量。`
        : `上次平均 RPE 偏高（${avgRpe}），建议下调至 ${formatKg(reduced)} kg 控制疲劳。`,
      rationaleEn: severeRepMiss
        ? `Working sets fell short of the ${targetRepMin}-rep floor — reduce load to ${formatKg(reduced)} kg to rebuild crisp reps.`
        : `Average RPE was too high (${avgRpe}) — reduce load to ${formatKg(reduced)} kg to manage fatigue.`,
    };
  }

  if (input.currentPhase === 'deload') {
    return {
      action: 'hold',
      currentWeight,
      recommendedWeight: currentWeight,
      incrementKg,
      targetRepMin,
      targetRepMax,
      recommendedReps: targetRepMin,
      allSetsHitTop,
      avgRpe,
      rationaleZh: `当前处于减载周，保持 ${formatKg(currentWeight)} kg × ${targetRepMin} 次，暂不加重。`,
      rationaleEn: `Deload phase — hold ${formatKg(currentWeight)} kg × ${targetRepMin} reps and focus on recovery.`,
    };
  }

  if (missedFloorCount > 0 || mildRpeOvershoot) {
    const nextReps = Math.min(targetRepMax, Math.max(targetRepMin, minReps + 1));
    return {
      action: 'hold',
      currentWeight,
      recommendedWeight: currentWeight,
      incrementKg,
      targetRepMin,
      targetRepMax,
      recommendedReps: nextReps,
      allSetsHitTop,
      avgRpe,
      rationaleZh:
        missedFloorCount > 0
          ? `仍有组次略低于 ${targetRepMin} 次，保持 ${formatKg(currentWeight)} kg 先把所有组稳定打满下限。`
          : `上次平均 RPE ${avgRpe} 偏紧，先保持 ${formatKg(currentWeight)} kg 巩固当前次数，再考虑加重。`,
      rationaleEn:
        missedFloorCount > 0
          ? `At least one set dipped below ${targetRepMin} reps — hold ${formatKg(currentWeight)} kg until every set clears the floor.`
          : `Average RPE (${avgRpe}) was slightly high — consolidate ${formatKg(currentWeight)} kg before adding load.`,
    };
  }

  const rpeControlled =
    avgRpe === null || (targetRpe !== null ? avgRpe <= targetRpe + 0.5 : avgRpe <= 8.5);

  if (allSetsHitTop && rpeControlled) {
    let nextWeight = roundToIncrement(currentWeight + incrementKg, incrementKg);
    if (nextWeight <= currentWeight) {
      nextWeight = Math.round((currentWeight + incrementKg) * 10) / 10;
    }

    return {
      action: 'add_load',
      currentWeight,
      recommendedWeight: nextWeight,
      incrementKg,
      targetRepMin,
      targetRepMax,
      recommendedReps: targetRepMin,
      allSetsHitTop: true,
      avgRpe,
      rationaleZh: `所有工作组已达上限 ${targetRepMax} 次且 RPE 可控，下次加重 +${formatKg(incrementKg)} kg 至 ${formatKg(nextWeight)} kg（从 ${targetRepMin} 次重新积累）。`,
      rationaleEn: `All working sets hit the ${targetRepMax}-rep ceiling with controlled RPE — add ${formatKg(incrementKg)} kg to ${formatKg(nextWeight)} kg and reset to ${targetRepMin} reps.`,
    };
  }

  if (minReps >= targetRepMin && !allSetsHitTop && rpeControlled) {
    const nextReps = Math.min(targetRepMax, minReps + 1);
    return {
      action: 'add_reps',
      currentWeight,
      recommendedWeight: currentWeight,
      incrementKg,
      targetRepMin,
      targetRepMax,
      recommendedReps: nextReps,
      allSetsHitTop: false,
      avgRpe,
      rationaleZh: `保持 ${formatKg(currentWeight)} kg，下次争取把最低组推到 ${nextReps} 次（达全组 ${targetRepMax} 次后自动加重）。`,
      rationaleEn: `Hold ${formatKg(currentWeight)} kg and push your working sets toward ${nextReps} reps (add load once all sets hit ${targetRepMax}).`,
    };
  }

  const holdReps = Math.min(targetRepMax, Math.max(targetRepMin, Math.round(avgReps)));
  return {
    action: 'hold',
    currentWeight,
    recommendedWeight: currentWeight,
    incrementKg,
    targetRepMin,
    targetRepMax,
    recommendedReps: holdReps,
    allSetsHitTop,
    avgRpe,
    rationaleZh: `保持 ${formatKg(currentWeight)} kg × ${holdReps} 次继续巩固动作质量与余量。`,
    rationaleEn: `Hold ${formatKg(currentWeight)} kg × ${holdReps} reps to consolidate technique and RPE.`,
  };
};
