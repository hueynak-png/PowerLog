import type {
  CyclePhase,
  Exercise,
  MainLiftPerformance,
  RpeDistribution,
  RuleSuggestion,
  SetFormAnalysisRecord,
  WorkoutExercise,
  WorkoutSet,
  WorkoutSummary,
} from '@/src/domain/types';
import i18n from '@/src/i18n';
import {
  calculateCompletionRate,
  calculateTotalVolume,
  calculateWarmupVolume,
  countEffectiveSets,
  getWorkingSets,
} from '@/src/lib/volume';
import { generateSuggestions } from '@/src/lib/localRulesEngine';
import { isMainLift } from '@/src/lib/rpe';

interface WorkoutExerciseWithDetails {
  workoutExercise: WorkoutExercise;
  exercise: Exercise;
  sets: WorkoutSet[];
}

export interface WorkoutFormHighlights {
  analyzedSetsCount: number;
  exercisesAnalyzed: number;
  avgVelocityLossPct: number | null;
  avgDepthPassRate: number | null;
  topFlags: Array<{ flag: string; count: number }>;
  highlightsZh: string[];
  highlightsEn: string[];
}

export interface FormAwareWorkoutSummary extends WorkoutSummary {
  formHighlights?: WorkoutFormHighlights;
}

export interface WorkoutSummaryOptions {
  currentPhase?: CyclePhase;
  painExerciseIds?: string[];
  formAnalyses?: SetFormAnalysisRecord[];
}

const createEmptyRpeDistribution = (): RpeDistribution => ({
  recovery: 0,
  low: 0,
  medium: 0,
  high: 0,
});

const calculateAverage = (values: number[]): number => {
  if (values.length === 0) {
    return 0;
  }

  return values.reduce((sum, value) => sum + value, 0) / values.length;
};

const isInRecoveryRpeBand = (rpe: number): boolean => rpe < 6;
const isInLowRpeBand = (rpe: number): boolean => rpe >= 6 && rpe < 7.5;
const isInMediumRpeBand = (rpe: number): boolean => rpe >= 7.5 && rpe < 9;
const isInHighRpeBand = (rpe: number): boolean => rpe >= 9;

const isEnglishLocale = (): boolean =>
  (i18n.language || 'zh').toLowerCase().startsWith('en');

const round1 = (value: number): number => Math.round(value * 10) / 10;

const matchFormAnalysesToExercises = (
  exercises: WorkoutExerciseWithDetails[],
  formAnalyses: SetFormAnalysisRecord[],
): Map<string, SetFormAnalysisRecord[]> => {
  const byExerciseId = new Map<string, SetFormAnalysisRecord[]>();
  const setToExerciseId = new Map<string, string>();
  for (const entry of exercises) {
    for (const set of entry.sets) {
      setToExerciseId.set(set.id, entry.exercise.id);
    }
  }

  for (const record of formAnalyses) {
    const matchedExerciseId =
      (record.workoutSetId ? setToExerciseId.get(record.workoutSetId) : undefined) ??
      record.exerciseId ??
      exercises.find(
        (e) =>
          e.exercise.nameEn.toLowerCase() === record.exerciseNameEn.toLowerCase() ||
          e.exercise.liftFamily === record.liftFamily,
      )?.exercise.id;

    if (!matchedExerciseId) continue;
    const list = byExerciseId.get(matchedExerciseId) ?? [];
    list.push(record);
    byExerciseId.set(matchedExerciseId, list);
  }
  return byExerciseId;
};

const summarizeWorkoutFormAnalyses = (
  exercises: WorkoutExerciseWithDetails[],
  formAnalyses: SetFormAnalysisRecord[],
): {
  highlights: WorkoutFormHighlights;
  formSuggestionsByExerciseId: Map<string, RuleSuggestion>;
  suppressIncreaseExerciseIds: Set<string>;
} => {
  const byExercise = matchFormAnalysesToExercises(exercises, formAnalyses);
  const vlValues = formAnalyses
    .map((r) => r.velocityLossPct)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const depthValues = formAnalyses
    .map((r) => r.depthPassRate)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  const flagCounts = new Map<string, number>();
  for (const record of formAnalyses) {
    for (const [flag, count] of Object.entries(record.flagSummary ?? {})) {
      if (count > 0) {
        flagCounts.set(flag, (flagCounts.get(flag) ?? 0) + count);
      }
    }
  }

  const topFlags = Array.from(flagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([flag, count]) => ({ flag, count }));

  const avgVelocityLossPct = vlValues.length > 0 ? round1(calculateAverage(vlValues)) : null;
  const avgDepthPassRate = depthValues.length > 0 ? round1(calculateAverage(depthValues) * 100) / 100 : null;

  const highlightsZh: string[] = [];
  const highlightsEn: string[] = [];
  const formSuggestionsByExerciseId = new Map<string, RuleSuggestion>();
  const suppressIncreaseExerciseIds = new Set<string>();
  const english = isEnglishLocale();

  for (const entry of exercises) {
    const records = byExercise.get(entry.exercise.id);
    if (!records || records.length === 0) continue;

    const exVl = records
      .map((r) => r.velocityLossPct)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const maxVl = exVl.length > 0 ? Math.max(...exVl) : null;
    const exDepth = records
      .map((r) => r.depthPassRate)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const minDepth = exDepth.length > 0 ? Math.min(...exDepth) : null;
    const exFlags = records.flatMap((r) =>
      Object.entries(r.flagSummary ?? {})
        .filter(([, cnt]) => cnt > 0)
        .map(([flag]) => flag),
    );

    const hasHighVl = maxVl !== null && maxVl >= 25;
    const hasLowDepth = minDepth !== null && minDepth < 0.7;
    const hasNotableFlags = exFlags.length > 0;

    if (hasHighVl || hasLowDepth || hasNotableFlags) {
      suppressIncreaseExerciseIds.add(entry.exercise.id);
      const label = english ? entry.exercise.nameEn : entry.exercise.nameZh || entry.exercise.nameEn;
      const partsZh: string[] = [];
      const partsEn: string[] = [];
      if (hasHighVl && maxVl !== null) {
        partsZh.push(`速度衰减 ${round1(maxVl)}%`);
        partsEn.push(`velocity loss ${round1(maxVl)}%`);
      }
      if (hasLowDepth && minDepth !== null) {
        partsZh.push(`深度达标率 ${Math.round(minDepth * 100)}%`);
        partsEn.push(`depth pass ${Math.round(minDepth * 100)}%`);
      }
      if (hasNotableFlags) {
        const uniqFlags = Array.from(new Set(exFlags)).slice(0, 2).join(', ');
        partsZh.push(`动作标记 ${uniqFlags}`);
        partsEn.push(`flags: ${uniqFlags}`);
      }

      const zhLine = `${entry.exercise.nameZh || entry.exercise.nameEn}：${partsZh.join('，')}，下次建议稳住当前重量打磨质量`;
      const enLine = `${entry.exercise.nameEn}: ${partsEn.join(', ')} — hold current load next session and prioritize form`;
      highlightsZh.push(zhLine);
      highlightsEn.push(enLine);

      formSuggestionsByExerciseId.set(entry.exercise.id, {
        type: 'stop_adding',
        severity: hasHighVl && maxVl! >= 30 ? 'warning' : 'info',
        suggestedAdjustmentPercent: 0,
        message: `${label}: ${english ? enLine : zhLine}`,
      });
    }
  }

  return {
    highlights: {
      analyzedSetsCount: formAnalyses.length,
      exercisesAnalyzed: byExercise.size,
      avgVelocityLossPct,
      avgDepthPassRate,
      topFlags,
      highlightsZh,
      highlightsEn,
    },
    formSuggestionsByExerciseId,
    suppressIncreaseExerciseIds,
  };
};

export function calculateWorkoutSummary(
  exercises: WorkoutExerciseWithDetails[],
  durationSeconds: number,
  options?: WorkoutSummaryOptions,
): FormAwareWorkoutSummary {
  const allSets = exercises.flatMap((entry) => entry.sets);
  const workingSets = getWorkingSets(allSets);
  const setsTotal = workingSets.length;
  const setsCompleted = workingSets.filter((set) => set.completed).length;

  const totalVolume = calculateTotalVolume(allSets);
  const warmupVolume = calculateWarmupVolume(allSets);
  const effectiveSets = countEffectiveSets(allSets);
  const completionRate = calculateCompletionRate(allSets);

  const mainLiftPerformance: MainLiftPerformance[] = exercises
    .filter((entry) => isMainLift(entry.exercise))
    .map((entry) => {
      const entryWorkingSets = getWorkingSets(entry.sets);
      const completedWorkingSets = entryWorkingSets.filter((set) => set.completed);
      const weightValues = completedWorkingSets
        .map((set) => set.actualWeight)
        .filter((value): value is number => typeof value === 'number');
      const repValues = completedWorkingSets
        .map((set) => set.actualReps)
        .filter((value): value is number => typeof value === 'number');
      const rpeValues = completedWorkingSets
        .map((set) => set.actualRpe)
        .filter((value): value is number => typeof value === 'number');

      return {
        exerciseId: entry.exercise.id,
        exerciseNameEn: entry.exercise.nameEn,
        exerciseNameZh: entry.exercise.nameZh,
        topWeight: weightValues.length > 0 ? Math.max(...weightValues) : 0,
        topReps: repValues.length > 0 ? Math.max(...repValues) : 0,
        avgRpe: calculateAverage(rpeValues),
        allSetsCompleted:
          entryWorkingSets.length > 0 && entryWorkingSets.every((set) => set.completed),
      };
    });

  const rpeDistribution = exercises.reduce<RpeDistribution>((distribution, entry) => {
    for (const set of entry.sets) {
      if (!set.completed || set.isWarmup || typeof set.actualRpe !== 'number') {
        continue;
      }

      if (isInRecoveryRpeBand(set.actualRpe)) {
        distribution.recovery = (distribution.recovery ?? 0) + 1;
      } else if (isInLowRpeBand(set.actualRpe)) {
        distribution.low += 1;
      } else if (isInMediumRpeBand(set.actualRpe)) {
        distribution.medium += 1;
      } else if (isInHighRpeBand(set.actualRpe)) {
        distribution.high += 1;
      }
    }

    return distribution;
  }, createEmptyRpeDistribution());

  const formSummary =
    options?.formAnalyses && options.formAnalyses.length > 0
      ? summarizeWorkoutFormAnalyses(exercises, options.formAnalyses)
      : null;

  const suggestions = exercises.flatMap((entry) => {
    let baseSuggestions = generateSuggestions(entry.sets, entry.exercise, {
      currentPhase: options?.currentPhase,
      hasPain: options?.painExerciseIds?.includes(entry.exercise.id),
    });

    if (formSummary?.suppressIncreaseExerciseIds.has(entry.exercise.id)) {
      baseSuggestions = baseSuggestions.filter((s) => s.type !== 'increase_weight');
    }

    const formSuggestion = formSummary?.formSuggestionsByExerciseId.get(entry.exercise.id);
    if (formSuggestion && !baseSuggestions.some((s) => s.type === 'pain_alert')) {
      baseSuggestions = [...baseSuggestions, formSuggestion];
    }

    return baseSuggestions;
  });

  const baseResult: FormAwareWorkoutSummary = {
    durationSeconds,
    completionRate,
    totalVolume,
    warmupVolume,
    effectiveSets,
    setsCompleted,
    setsTotal,
    mainLiftPerformance,
    rpeDistribution,
    suggestions,
  };

  if (formSummary) {
    baseResult.formHighlights = formSummary.highlights;
  }

  return baseResult;
}

export type { WorkoutExerciseWithDetails };
