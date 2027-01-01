import type { Exercise } from '@/src/domain/types';
import { normalizeMajorMuscleGroup } from '@/src/lib/muscleRecovery';
import {
  getAthleteCoachProfile,
  matchBlacklistedExercise,
  parseWeeklyVolumeBounds,
  type AthleteCoachProfile,
} from '@/src/services/athleteCoachContextService';
import type { ImportedPlanData } from '@/src/services/importedPlanService';
import type { FuturePlannedSetWithContext } from '@/src/repositories/programRepository';

export interface BlacklistedExerciseViolation {
  weekNumber?: number;
  dayNumber?: number;
  dayTitle?: string;
  exerciseNameEn: string;
  exerciseNameZh?: string;
  matchedRule: string;
  suggestedWhitelist: string[];
}

export interface WeeklyVolumeViolation {
  weekNumber: number;
  muscleGroup: string;
  totalSets: number;
  minSets: number;
  maxSets: number;
  kind: 'below_min' | 'above_max';
}

export interface PolicyPreflightReport {
  passed: boolean;
  policyEnabled: boolean;
  weeklyVolumeBounds: { min: number; max: number };
  blacklistedMatches: BlacklistedExerciseViolation[];
  volumeViolations: WeeklyVolumeViolation[];
  warningsZh: string[];
  warningsEn: string[];
}

export interface PolicyPreflightOptions {
  profile?: AthleteCoachProfile;
  exerciseCatalog?: Exercise[];
  checkVolumeBounds?: boolean;
  includeUnderMin?: boolean;
}

const normalizeKey = (value?: string | null): string =>
  typeof value === 'string'
    ? value
        .toLowerCase()
        .replace(/[\s\-_]+/g, ' ')
        .trim()
    : '';

const buildCatalogLookup = (catalog?: Exercise[]): Map<string, Exercise> => {
  const map = new Map<string, Exercise>();
  if (!catalog) return map;
  for (const ex of catalog) {
    const en = normalizeKey(ex.nameEn);
    const zh = normalizeKey(ex.nameZh);
    if (en) map.set(en, ex);
    if (zh) map.set(zh, ex);
  }
  return map;
};

const buildPolicyWarnings = (
  blacklistedMatches: BlacklistedExerciseViolation[],
  volumeViolations: WeeklyVolumeViolation[],
): { warningsZh: string[]; warningsEn: string[] } => {
  const warningsZh: string[] = [];
  const warningsEn: string[] = [];

  for (const match of blacklistedMatches) {
    const whereZh =
      match.weekNumber != null && match.dayNumber != null
        ? `W${match.weekNumber}D${match.dayNumber} `
        : '';
    const altZh =
      match.suggestedWhitelist.length > 0
        ? `；可替换为：${match.suggestedWhitelist.slice(0, 2).join(' / ')}`
        : '';
    const altEn =
      match.suggestedWhitelist.length > 0
        ? ` (swap with: ${match.suggestedWhitelist.slice(0, 2).join(' / ')})`
        : '';

    warningsZh.push(
      `${whereZh}${match.exerciseNameZh || match.exerciseNameEn} 命中禁忌动作规则「${match.matchedRule}」${altZh}`,
    );
    warningsEn.push(
      `${whereZh}${match.exerciseNameEn} matched blacklist rule "${match.matchedRule}"${altEn}`,
    );
  }

  for (const vol of volumeViolations) {
    if (vol.kind === 'above_max') {
      warningsZh.push(
        `第 ${vol.weekNumber} 周 ${vol.muscleGroup} 有效组数为 ${vol.totalSets} 组，超出周容量上限（${vol.maxSets} 组）`,
      );
      warningsEn.push(
        `Week ${vol.weekNumber} ${vol.muscleGroup} volume (${vol.totalSets} sets) exceeds weekly bound (${vol.maxSets} sets)`,
      );
    } else {
      warningsZh.push(
        `第 ${vol.weekNumber} 周 ${vol.muscleGroup} 有效组数为 ${vol.totalSets} 组，低于周容量下限（${vol.minSets} 组）`,
      );
      warningsEn.push(
        `Week ${vol.weekNumber} ${vol.muscleGroup} volume (${vol.totalSets} sets) is below weekly bound (${vol.minSets} sets)`,
      );
    }
  }

  return { warningsZh, warningsEn };
};

/**
 * Deterministically validates an imported or AI-generated plan against the athlete's
 * blacklist/whitelist rules and weekly muscle-group volume boundaries.
 */
export function validatePlanAgainstAthletePolicy(
  plan: ImportedPlanData,
  options: PolicyPreflightOptions = {},
): PolicyPreflightReport {
  const profile = options.profile ?? getAthleteCoachProfile();
  const bounds = parseWeeklyVolumeBounds(profile);
  const checkVolumeBounds = options.checkVolumeBounds !== false;
  const includeUnderMin = options.includeUnderMin === true;

  if (!profile.enabled) {
    return {
      passed: true,
      policyEnabled: false,
      weeklyVolumeBounds: bounds,
      blacklistedMatches: [],
      volumeViolations: [],
      warningsZh: [],
      warningsEn: [],
    };
  }

  const catalogMap = buildCatalogLookup(options.exerciseCatalog);
  const blacklistedMatches: BlacklistedExerciseViolation[] = [];
  const volumeViolations: WeeklyVolumeViolation[] = [];

  for (const week of plan.weeks ?? []) {
    const muscleSets = new Map<string, number>();

    for (const day of week.days ?? []) {
      for (const exercise of day.exercises ?? []) {
        const catalogHit =
          catalogMap.get(normalizeKey(exercise.exerciseNameEn)) ??
          catalogMap.get(normalizeKey(exercise.exerciseNameZh));

        const resolvedNameZh = exercise.exerciseNameZh ?? catalogHit?.nameZh;
        const resolvedLiftFamily = exercise.liftFamily ?? catalogHit?.liftFamily;

        const match = matchBlacklistedExercise(
          {
            nameEn: exercise.exerciseNameEn,
            nameZh: resolvedNameZh,
            liftFamily: resolvedLiftFamily,
          },
          profile,
        );

        if (match.isBlacklisted) {
          blacklistedMatches.push({
            weekNumber: week.weekNumber,
            dayNumber: day.dayNumber,
            dayTitle: day.title,
            exerciseNameEn: exercise.exerciseNameEn,
            exerciseNameZh: resolvedNameZh,
            matchedRule: match.matchedRule ?? 'blacklist',
            suggestedWhitelist: match.suggestedWhitelist,
          });
        }

        if (checkVolumeBounds) {
          const workingSetCount =
            Array.isArray(exercise.sets) && exercise.sets.length > 0
              ? exercise.sets.length
              : Number.isFinite(exercise.targetSets) && exercise.targetSets > 0
                ? exercise.targetSets
                : 0;

          const rawGroups =
            exercise.muscleGroups && exercise.muscleGroups.length > 0
              ? exercise.muscleGroups
              : catalogHit?.muscleGroups ?? [];

          const uniqueGroups = new Set<string>();
          for (const raw of rawGroups) {
            const norm = normalizeMajorMuscleGroup(raw);
            if (norm) uniqueGroups.add(norm);
          }

          // Primary muscle receives full set count; secondary muscles receive 0.5 credit
          const groupArray = Array.from(uniqueGroups);
          for (let i = 0; i < groupArray.length; i += 1) {
            const group = groupArray[i];
            const credit = i === 0 ? workingSetCount : workingSetCount * 0.5;
            muscleSets.set(group, (muscleSets.get(group) ?? 0) + credit);
          }
        }
      }
    }

    if (checkVolumeBounds) {
      for (const [muscleGroup, rawSets] of muscleSets.entries()) {
        const totalSets = Math.round(rawSets * 10) / 10;
        if (totalSets > bounds.max) {
          volumeViolations.push({
            weekNumber: week.weekNumber,
            muscleGroup,
            totalSets,
            minSets: bounds.min,
            maxSets: bounds.max,
            kind: 'above_max',
          });
        } else if (
          includeUnderMin &&
          (week.days?.length ?? 0) >= 3 &&
          totalSets > 0 &&
          totalSets < bounds.min
        ) {
          volumeViolations.push({
            weekNumber: week.weekNumber,
            muscleGroup,
            totalSets,
            minSets: bounds.min,
            maxSets: bounds.max,
            kind: 'below_min',
          });
        }
      }
    }
  }

  const { warningsZh, warningsEn } = buildPolicyWarnings(
    blacklistedMatches,
    volumeViolations,
  );

  return {
    passed: blacklistedMatches.length === 0 && volumeViolations.length === 0,
    policyEnabled: true,
    weeklyVolumeBounds: bounds,
    blacklistedMatches,
    volumeViolations,
    warningsZh,
    warningsEn,
  };
}

/**
 * Validates already-instantiated future planned sets (e.g., before program activation
 * or post-calibration review) against the athlete's coach policy.
 */
export function validateFutureSetsAgainstAthletePolicy(
  futureSets: FuturePlannedSetWithContext[],
  options: Omit<PolicyPreflightOptions, 'exerciseCatalog'> = {},
): PolicyPreflightReport {
  const profile = options.profile ?? getAthleteCoachProfile();
  const bounds = parseWeeklyVolumeBounds(profile);
  const checkVolumeBounds = options.checkVolumeBounds !== false;

  if (!profile.enabled) {
    return {
      passed: true,
      policyEnabled: false,
      weeklyVolumeBounds: bounds,
      blacklistedMatches: [],
      volumeViolations: [],
      warningsZh: [],
      warningsEn: [],
    };
  }

  const blacklistedMatches: BlacklistedExerciseViolation[] = [];
  const seenExercises = new Set<string>();
  const weeklyMuscleSets = new Map<number, Map<string, number>>();
  const seenExerciseSets = new Map<string, number>();

  for (const item of futureSets) {
    const exKey = `${item.weekNumber}:${item.dayNumber}:${item.set.plannedExerciseId}`;
    if (!seenExercises.has(exKey)) {
      seenExercises.add(exKey);
      const match = matchBlacklistedExercise(
        {
          nameEn: item.exerciseNameEn,
          nameZh: item.exerciseNameZh,
          liftFamily: item.liftFamily,
        },
        profile,
      );
      if (match.isBlacklisted) {
        blacklistedMatches.push({
          weekNumber: item.weekNumber,
          dayNumber: item.dayNumber,
          dayTitle: item.dayTitle,
          exerciseNameEn: item.exerciseNameEn,
          exerciseNameZh: item.exerciseNameZh,
          matchedRule: match.matchedRule ?? 'blacklist',
          suggestedWhitelist: match.suggestedWhitelist,
        });
      }
    }

    if (checkVolumeBounds) {
      let weekMap = weeklyMuscleSets.get(item.weekNumber);
      if (!weekMap) {
        weekMap = new Map<string, number>();
        weeklyMuscleSets.set(item.weekNumber, weekMap);
      }
      const uniqueGroups = Array.from(
        new Set(
          item.muscleGroups
            .map((g) => normalizeMajorMuscleGroup(g))
            .filter((g): g is string => g !== null),
        ),
      );
      seenExerciseSets.set(exKey, (seenExerciseSets.get(exKey) ?? 0) + 1);
      for (let i = 0; i < uniqueGroups.length; i += 1) {
        const group = uniqueGroups[i];
        const credit = i === 0 ? 1 : 0.5;
        weekMap.set(group, (weekMap.get(group) ?? 0) + credit);
      }
    }
  }

  const volumeViolations: WeeklyVolumeViolation[] = [];
  if (checkVolumeBounds) {
    for (const [weekNumber, weekMap] of weeklyMuscleSets.entries()) {
      for (const [muscleGroup, rawSets] of weekMap.entries()) {
        const totalSets = Math.round(rawSets * 10) / 10;
        if (totalSets > bounds.max) {
          volumeViolations.push({
            weekNumber,
            muscleGroup,
            totalSets,
            minSets: bounds.min,
            maxSets: bounds.max,
            kind: 'above_max',
          });
        }
      }
    }
  }

  const { warningsZh, warningsEn } = buildPolicyWarnings(
    blacklistedMatches,
    volumeViolations,
  );

  return {
    passed: blacklistedMatches.length === 0 && volumeViolations.length === 0,
    policyEnabled: true,
    weeklyVolumeBounds: bounds,
    blacklistedMatches,
    volumeViolations,
    warningsZh,
    warningsEn,
  };
}
