import type { ImportedPlanData } from './importedPlanService';

type MetadataFields = {
  notes?: string;
  variation?: string;
  targetRpe?: number;
  targetPercent?: number;
  targetLoad?: number;
  restSeconds?: number;
};

type SetMetadata = MetadataFields & { setLabel: string };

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

const fieldValue = (value: string, field: string): string | undefined => {
  const match = value.match(new RegExp(`(?:^|\\|)\\s*${field}\\s*:\\s*([^|]+)`, 'i'));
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
      exercise.sets.push({ setLabel: setLine[1].trim(), ...fieldsFrom(line, line) });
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
      for (const exerciseMetadata of metadata.exercises.filter((item) => item.weekNumber === week.weekNumber && item.dayNumber === day.dayNumber)) {
        const candidateIndexes = exercises.flatMap((item, index) => normalized(item.exerciseNameEn) === normalized(exerciseMetadata.exerciseName) ? [index] : []);
        if (candidateIndexes.length === 0) {
          throw new Error(`AI 解析未保留原始动作锚点：Week ${week.weekNumber} Day ${day.dayNumber} ${exerciseMetadata.exerciseName}。未写入 IronBase。`);
        }

        for (const index of candidateIndexes) {
          exercises[index] = mergeFields(exercises[index], exerciseMetadata);
        }
        const candidates = candidateIndexes.map((index) => exercises[index]);

        for (const setMetadata of exerciseMetadata.sets) {
          const labelledMatches = candidates.flatMap((candidate) => candidate.sets.filter((set) => normalized(set.setLabel ?? '') === normalized(setMetadata.setLabel)));
          const allCandidateSets = candidates.flatMap((candidate) => candidate.sets);
          // Some AI responses retain a one-set exercise but omit that set's label.
          // With exactly one source set and one parsed set, position is an unambiguous
          // structural anchor; multi-set exercises must continue to match by label.
          const useOnlySetFallback = labelledMatches.length === 0
            && exerciseMetadata.sets.length === 1
            && allCandidateSets.length === 1;
          if (labelledMatches.length === 0 && !useOnlySetFallback) {
            throw new Error(`AI 解析未保留原始组别锚点：Week ${week.weekNumber} Day ${day.dayNumber} ${exerciseMetadata.exerciseName} ${setMetadata.setLabel}。未写入 IronBase。`);
          }
          for (const candidate of candidates) {
            candidate.sets = candidate.sets.map((set) => (useOnlySetFallback || normalized(set.setLabel ?? '') === normalized(setMetadata.setLabel))
              ? mergeFields(set, setMetadata)
              : set);
            if (candidate.sets[0]) {
              candidate.targetRpe = candidate.sets[0].targetRpe;
              candidate.targetPercent = candidate.sets[0].targetPercent;
            }
          }
        }
      }
      return { ...day, exercises };
    });
    return { ...week, days };
  });

  return { ...parsed, ...(metadata.planNotes ? { description: metadata.planNotes } : {}), weeks };
};
