import type { ImportedPlanData } from './importedPlanService';

type PlanSetRole =
  | 'warmup'
  | 'top_single'
  | 'top_set'
  | 'backoff'
  | 'volume'
  | 'technique'
  | 'speed'
  | 'accessory'
  | 'amrap'
  | 'deload';

const SET_ROLE_LABELS: Record<PlanSetRole, string> = {
  warmup: 'Warm-up',
  top_single: 'Top Single',
  top_set: 'Top Set',
  backoff: 'Back-off',
  volume: 'Volume',
  technique: 'Technique',
  speed: 'Speed',
  accessory: 'Accessory',
  amrap: 'AMRAP',
  deload: 'Deload',
};

const normalizedSetRole = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

const canonicalSetRole = (value?: string): PlanSetRole | undefined => {
  if (!value?.trim()) return undefined;
  const target = normalizedSetRole(value);
  return (Object.keys(SET_ROLE_LABELS) as PlanSetRole[]).find(
    (role) => normalizedSetRole(role) === target || normalizedSetRole(SET_ROLE_LABELS[role]) === target,
  );
};

type MetadataFields = {
  notes?: string;
  variation?: string;
  targetRpe?: number;
  targetPercent?: number;
  targetLoad?: number;
  restSeconds?: number;
};

type SetMetadata = MetadataFields & {
  setLabel: string;
  setCount?: number;
  targetReps?: number;
  sourceSetIndex?: number;
};

type ExerciseMetadata = MetadataFields & {
  weekNumber: number;
  dayNumber: number;
  exerciseName: string;
  sets: SetMetadata[];
};

type ParsedPlanTextMetadata = {
  planNotes?: string;
  weeks: Map<number, MetadataFields>;
  days: Map<string, MetadataFields>;
  exercises: ExerciseMetadata[];
};

const dayKey = (weekNumber: number, dayNumber: number): string => `${weekNumber}:${dayNumber}`;
const normalized = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

const matchesExerciseAnchor = (candidateName: string, sourceName: string): boolean => {
  if (normalized(candidateName) === normalized(sourceName)) return true;

  const candidate = candidateName.trim();
  const source = sourceName.trim();
  if (!candidate.toLocaleLowerCase().startsWith(source.toLocaleLowerCase())) return false;

  // The parser may materialize one source action as "Action - Top Set" entries.
  // Accept only a known set-role suffix, not a free-form name similarity.
  const suffix = candidate.slice(source.length).replace(/^[\s:—–\-([\]]+|[\s:—–\-([\]]+$/g, '');
  return canonicalSetRole(suffix) !== undefined;
};

const fieldValue = (value: string, field: string): string | undefined => {
  const match = value.match(new RegExp(`(?:^|\\|)\\s*${field}\\s*(?::|=)\\s*([^|]+)`, 'i'));
  const result = match?.[1]?.trim();
  return result || undefined;
};

const finiteNumber = (value: string | undefined, field: string, line: string): number | undefined => {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`原始 planText 的 ${field} 无效：${line}`);
  }
  return parsed;
};

const positiveWholeNumber = (value: string | undefined, field: string, line: string): number | undefined => {
  const parsed = finiteNumber(value, field, line);
  if (parsed === undefined) return undefined;
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`原始 planText 的 ${field} 必须是正整数：${line}`);
  return parsed;
};

const fieldsFrom = (value: string, line: string): MetadataFields => ({
  ...(fieldValue(value, 'notes') ? { notes: fieldValue(value, 'notes') } : {}),
  ...(fieldValue(value, 'variation') ? { variation: fieldValue(value, 'variation') } : {}),
  ...(finiteNumber(fieldValue(value, 'rpe') ?? fieldValue(value, 'targetRpe'), 'rpe', line) !== undefined
    ? { targetRpe: finiteNumber(fieldValue(value, 'rpe') ?? fieldValue(value, 'targetRpe'), 'rpe', line) }
    : {}),
  ...(finiteNumber(fieldValue(value, 'percentage') ?? fieldValue(value, 'targetPercent'), 'percentage', line) !== undefined
    ? { targetPercent: finiteNumber(fieldValue(value, 'percentage') ?? fieldValue(value, 'targetPercent'), 'percentage', line) }
    : {}),
  ...(finiteNumber(fieldValue(value, 'weightKg') ?? fieldValue(value, 'targetLoad'), 'weightKg', line) !== undefined
    ? { targetLoad: finiteNumber(fieldValue(value, 'weightKg') ?? fieldValue(value, 'targetLoad'), 'weightKg', line) }
    : {}),
  ...(finiteNumber(fieldValue(value, 'restSeconds'), 'restSeconds', line) !== undefined
    ? { restSeconds: finiteNumber(fieldValue(value, 'restSeconds'), 'restSeconds', line) }
    : {}),
});

/**
 * Reads only explicit, compact human-readable metadata lines. It deliberately
 * does not infer values from prose: unresolved anchors must fail closed before
 * a plan is saved or acknowledged.
 */
export const parsePlanTextMetadata = (planText: string): ParsedPlanTextMetadata => {
  const metadata: ParsedPlanTextMetadata = { weeks: new Map(), days: new Map(), exercises: [] };
  let weekNumber: number | undefined;
  let dayNumber: number | undefined;
  let exercise: ExerciseMetadata | undefined;

  for (const rawLine of planText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const planNotes = line.match(/^plan\s+notes\s*:\s*(.+)$/i);
    if (planNotes) {
      metadata.planNotes = planNotes[1].trim();
      continue;
    }

    const week = line.match(/^week\s+(\d+)(?:\s*\|.*)?$/i);
    if (week) {
      weekNumber = Number(week[1]);
      dayNumber = undefined;
      exercise = undefined;
      metadata.weeks.set(weekNumber, fieldsFrom(line, line));
      continue;
    }

    const day = line.match(/^day\s+(\d+)(?:\s*\|.*)?$/i);
    if (day) {
      if (weekNumber === undefined) throw new Error('原始 planText 的 Day 必须位于 Week 之后。');
      dayNumber = Number(day[1]);
      exercise = undefined;
      metadata.days.set(dayKey(weekNumber, dayNumber), fieldsFrom(line, line));
      continue;
    }

    const exerciseLine = line.match(/^exercise\s*:\s*([^|]+)(?:\|.*)?$/i);
    if (exerciseLine) {
      if (weekNumber === undefined || dayNumber === undefined) throw new Error('原始 planText 的 Exercise 必须位于 Week 和 Day 之后。');
      exercise = {
        weekNumber,
        dayNumber,
        exerciseName: exerciseLine[1].trim(),
        ...fieldsFrom(line, line),
        sets: [],
      };
      metadata.exercises.push(exercise);
      continue;
    }

    const setLine = line.match(/^set\s*:\s*([^|]+)(?:\|.*)?$/i);
    if (setLine) {
      if (!exercise) throw new Error('原始 planText 的 Set 必须位于 Exercise 之后。');
      exercise.sets.push({
        setLabel: setLine[1].trim(),
        ...fieldsFrom(line, line),
        ...(positiveWholeNumber(fieldValue(line, 'sets'), 'sets', line) !== undefined ? { setCount: positiveWholeNumber(fieldValue(line, 'sets'), 'sets', line) } : {}),
        ...(positiveWholeNumber(fieldValue(line, 'reps'), 'reps', line) !== undefined ? { targetReps: positiveWholeNumber(fieldValue(line, 'reps'), 'reps', line) } : {}),
        sourceSetIndex: exercise.sets.length,
      });
    }
  }

  return metadata;
};

const mergeFields = <T extends MetadataFields>(target: T, source: MetadataFields): T => ({
  ...target,
  ...(source.notes !== undefined ? { notes: source.notes } : {}),
  ...(source.variation !== undefined ? { variation: source.variation } : {}),
  ...(source.targetRpe !== undefined ? { targetRpe: source.targetRpe } : {}),
  ...(source.targetPercent !== undefined ? { targetPercent: source.targetPercent } : {}),
  ...(source.targetLoad !== undefined ? { targetLoad: source.targetLoad } : {}),
  ...(source.restSeconds !== undefined ? { restSeconds: source.restSeconds } : {}),
});

const hasMetadata = (value: MetadataFields): boolean => Object.values(value).some((item) => item !== undefined);

const expandedSets = (sets: SetMetadata[]): SetMetadata[] => sets.flatMap((set) =>
  Array.from({ length: set.setCount ?? 1 }, () => ({ ...set, setCount: 1 })));

const completeRepSignature = (sets: Array<{ targetReps?: number }>): number[] | undefined => {
  const reps = sets.map((set) => set.targetReps);
  return reps.every((rep): rep is number => typeof rep === 'number') ? reps : undefined;
};

const sameRepSignature = (left: number[] | undefined, right: number[] | undefined): boolean =>
  left !== undefined && right !== undefined && left.length === right.length && left.every((rep, index) => rep === right[index]);

const compatibleReps = (raw: SetMetadata, parsed: ImportedPlanData['weeks'][number]['days'][number]['exercises'][number]['sets'][number]): boolean =>
  raw.targetReps === undefined || parsed.targetReps === undefined || raw.targetReps === parsed.targetReps;

const setMergeError = (weekNumber: number, dayNumber: number, exerciseName: string, setLabel: string, reason: string): Error =>
  new Error(`AI 解析未保留原始组别锚点：Week ${weekNumber} Day ${dayNumber} ${exerciseName} ${setLabel}（${reason}）。未写入 IronBase。`);

const mergeSet = (target: ImportedPlanData['weeks'][number]['days'][number]['exercises'][number]['sets'][number], source: SetMetadata) => ({
  ...mergeFields(target, source),
  setLabel: source.setLabel,
  ...(source.targetReps === undefined ? {} : { targetReps: source.targetReps }),
});

export const mergePlanTextMetadata = (parsed: ImportedPlanData, planText: string): ImportedPlanData => {
  const metadata = parsePlanTextMetadata(planText);
  if (!metadata.planNotes && metadata.weeks.size === 0 && metadata.days.size === 0 && metadata.exercises.length === 0) return parsed;

  for (const rawWeekNumber of metadata.weeks.keys()) {
    if (!parsed.weeks.some((week) => week.weekNumber === rawWeekNumber)) {
      throw new Error(`AI 解析未保留原始 Week ${rawWeekNumber}。未写入 IronBase。`);
    }
  }
  for (const [rawDayKey] of metadata.days) {
    const [rawWeekNumber, rawDayNumber] = rawDayKey.split(':').map(Number);
    const week = parsed.weeks.find((item) => item.weekNumber === rawWeekNumber);
    if (!week?.days.some((day) => day.dayNumber === rawDayNumber)) {
      throw new Error(`AI 解析未保留原始 Week ${rawWeekNumber} Day ${rawDayNumber}。未写入 IronBase。`);
    }
  }
  for (const rawExercise of metadata.exercises) {
    const week = parsed.weeks.find((item) => item.weekNumber === rawExercise.weekNumber);
    if (!week?.days.some((day) => day.dayNumber === rawExercise.dayNumber)) {
      throw new Error(`AI 解析未保留原始 Week ${rawExercise.weekNumber} Day ${rawExercise.dayNumber}。未写入 IronBase。`);
    }
  }

  const weeks = parsed.weeks.map((week) => {
    const weekMetadata = metadata.weeks.get(week.weekNumber);
    if (weekMetadata && hasMetadata(weekMetadata)) {
      week = { ...week, ...(weekMetadata.notes !== undefined ? { notes: weekMetadata.notes } : {}) };
    }

    const days = week.days.map((day) => {
      const dayMetadata = metadata.days.get(dayKey(week.weekNumber, day.dayNumber));
      if (dayMetadata && hasMetadata(dayMetadata)) {
        day = { ...day, ...(dayMetadata.notes !== undefined ? { notes: dayMetadata.notes } : {}) };
      }

      const exercises = day.exercises.map((exercise) => ({ ...exercise, sets: exercise.sets.map((set) => ({ ...set })) }));
      const rawExercises = metadata.exercises.filter((item) => item.weekNumber === week.weekNumber && item.dayNumber === day.dayNumber);
      const rawExerciseNames = new Set<string>();
      for (const exerciseMetadata of rawExercises) {
        const rawExerciseName = normalized(exerciseMetadata.exerciseName);
        if (rawExerciseNames.has(rawExerciseName)) {
          throw new Error(`原始 planText 的动作锚点不唯一：Week ${week.weekNumber} Day ${day.dayNumber} ${exerciseMetadata.exerciseName}。未写入 IronBase。`);
        }
        rawExerciseNames.add(rawExerciseName);
      }
      for (const exerciseMetadata of rawExercises) {
        let candidateIndexes = exercises.flatMap((item, index) => matchesExerciseAnchor(item.exerciseNameEn, exerciseMetadata.exerciseName) ? [index] : []);
        let recoveredExerciseByStructure = false;
        if (candidateIndexes.length === 0) {
          const rawSignature = completeRepSignature(expandedSets(exerciseMetadata.sets));
          const matchingRawExercises = rawExercises.filter((raw) => sameRepSignature(
            completeRepSignature(expandedSets(raw.sets)), rawSignature,
          ));
          const parsedGroups = new Map<string, number[]>();
          exercises.forEach((item, index) => {
            const key = normalized(item.exerciseNameEn);
            parsedGroups.set(key, [...(parsedGroups.get(key) ?? []), index]);
          });
          const structuralMatches = [...parsedGroups.values()].filter((indexes) => sameRepSignature(
            completeRepSignature(indexes.flatMap((index) => exercises[index].sets)), rawSignature,
          ));
          if (matchingRawExercises.length === 1 && structuralMatches.length === 1) {
            candidateIndexes = structuralMatches[0];
            recoveredExerciseByStructure = true;
          }
        }
        if (candidateIndexes.length === 0) {
          throw new Error(`AI 解析未保留原始动作锚点：Week ${week.weekNumber} Day ${day.dayNumber} ${exerciseMetadata.exerciseName}。未写入 IronBase。`);
        }

        const exerciseIndex = candidateIndexes[0];
        // AI can split one source exercise into same-name entries per prescription.
        // They are a single local anchor only within this Week/Day/name scope; collapse
        // them before matching so no set can escape to another exercise or day.
        const exercise = mergeFields({
          ...exercises[exerciseIndex],
          ...(recoveredExerciseByStructure ? { exerciseNameEn: exerciseMetadata.exerciseName } : {}),
          sets: candidateIndexes.flatMap((index) => exercises[index].sets),
        }, exerciseMetadata);
        const replaceCandidates = (next: typeof exercise): void => {
          exercises[exerciseIndex] = next;
          candidateIndexes.slice(1).reverse().forEach((index) => exercises.splice(index, 1));
        };
        if (exerciseMetadata.sets.length === 0) {
          replaceCandidates(exercise);
          continue;
        }
        const rawSets = expandedSets(exerciseMetadata.sets);
        if (rawSets.length !== exercise.sets.length) {
          throw setMergeError(week.weekNumber, day.dayNumber, exerciseMetadata.exerciseName, rawSets[0]?.setLabel ?? 'Set', `原始 ${rawSets.length} 组与 AI ${exercise.sets.length} 组数量不一致`);
        }

        const assignments = new Map<number, number>();
        const usedParsedIndexes = new Set<number>();
        const assign = (rawIndex: number, parsedIndex: number): void => {
          assignments.set(rawIndex, parsedIndex);
          usedParsedIndexes.add(parsedIndex);
        };

        const rawGroups = new Map<number, number[]>();
        rawSets.forEach((set, index) => {
          const key = set.sourceSetIndex ?? index;
          rawGroups.set(key, [...(rawGroups.get(key) ?? []), index]);
        });
        const unmatchedGroups = () => [...rawGroups.values()].filter((indexes) => indexes.every((index) => !assignments.has(index)));
        const assignGroup = (rawIndexes: number[], parsedIndexes: number[]): void => rawIndexes.forEach((rawIndex, index) => assign(rawIndex, parsedIndexes[index]));

        // 1. Canonical roles win when one source prescription maps to one compatible AI group.
        for (const rawIndexes of unmatchedGroups()) {
          const rawSet = rawSets[rawIndexes[0]];
          const role = canonicalSetRole(rawSet.setLabel);
          if (!role) continue;
          const sameRoleGroups = unmatchedGroups().filter((indexes) => canonicalSetRole(rawSets[indexes[0]].setLabel) === role);
          const matches = exercise.sets.flatMap((set, parsedIndex) => !usedParsedIndexes.has(parsedIndex)
            && canonicalSetRole(set.setLabel) === role
            && rawIndexes.every((rawIndex) => compatibleReps(rawSets[rawIndex], set))
            ? [parsedIndex] : []);
          if (sameRoleGroups.length === 1 && matches.length === rawIndexes.length) assignGroup(rawIndexes, matches);
        }

        // 2. Without a role, a source sets/reps group must be unique within this exercise.
        for (const rawIndexes of unmatchedGroups()) {
          const rawSet = rawSets[rawIndexes[0]];
          if (rawSet.targetReps === undefined) continue;
          const sameSignatureGroups = unmatchedGroups().filter((indexes) => rawSets[indexes[0]].targetReps === rawSet.targetReps);
          const matches = exercise.sets.flatMap((set, parsedIndex) => !usedParsedIndexes.has(parsedIndex)
            && set.targetReps === rawSet.targetReps
            ? [parsedIndex] : []);
          if (sameSignatureGroups.length === 1 && matches.length === rawIndexes.length) assignGroup(rawIndexes, matches);
        }

        const unmatchedRaw = rawSets.map((_, index) => index).filter((index) => !assignments.has(index));
        const unmatchedParsed = exercise.sets.map((_, index) => index).filter((index) => !usedParsedIndexes.has(index));
        if (unmatchedRaw.length > 0) {
          const allHaveCompatibleOrder = unmatchedRaw.length === unmatchedParsed.length
            && unmatchedRaw.every((rawIndex, index) => compatibleReps(rawSets[rawIndex], exercise.sets[unmatchedParsed[index]]));
          const rawSignatures = unmatchedRaw.map((index) => rawSets[index].targetReps).filter((value): value is number => value !== undefined);
          const parsedSignatures = unmatchedParsed.map((index) => exercise.sets[index].targetReps).filter((value): value is number => value !== undefined);
          const signaturesAreUnique = rawSignatures.length === unmatchedRaw.length
            && parsedSignatures.length === unmatchedParsed.length
            && new Set(rawSignatures).size === rawSignatures.length
            && new Set(parsedSignatures).size === parsedSignatures.length;
          if (!allHaveCompatibleOrder || !signaturesAreUnique) {
            const first = rawSets[unmatchedRaw[0]];
            throw setMergeError(week.weekNumber, day.dayNumber, exerciseMetadata.exerciseName, first.setLabel, '缺少唯一的 sets/reps 结构匹配，顺序匹配存在歧义或冲突');
          }
          unmatchedRaw.forEach((rawIndex, index) => assign(rawIndex, unmatchedParsed[index]));
        }

        exercise.sets = exercise.sets.map((set, parsedIndex) => {
          const rawIndex = [...assignments.entries()].find(([, value]) => value === parsedIndex)?.[0];
          return rawIndex === undefined ? set : mergeSet(set, rawSets[rawIndex]);
        });
        exercise.targetSets = exercise.sets.length;
        exercise.targetReps = exercise.sets[0]?.targetReps ?? exercise.targetReps;
        exercise.targetRpe = exercise.sets[0]?.targetRpe;
        exercise.targetPercent = exercise.sets[0]?.targetPercent;
        replaceCandidates(exercise);
      }
      return { ...day, exercises };
    });
    return { ...week, days };
  });

  return { ...parsed, ...(metadata.planNotes ? { description: metadata.planNotes } : {}), weeks };
};
