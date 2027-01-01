import type { CyclePhase, ExerciseCategory, ExerciseRole, LiftFamily, Program, ProgramSource } from '@/src/domain/types';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  createPlannedExercise, createPlannedSets, createProgram, createProgramDay, createProgramWeek,
  getPlannedExercises, getPlannedSets, getProgram, getProgramDays, getProgramWeeks,
  getAllExercises, insertCustomExercise,
} from '@/src/repositories';
import { findMatchingExercise } from './exerciseMatcher';
import {
  validatePlanAgainstAthletePolicy,
  type PolicyPreflightOptions,
  type PolicyPreflightReport,
} from './athletePolicyPreflight';
import {
  decodeImportedExerciseNotes,
  decodeImportedSetNotes,
  encodeImportedExerciseNotes,
  encodeImportedSetNotes,
} from './importedPlanMetadata';

export interface ImportedPlanSet { setNumber: number; setLabel?: string; targetReps?: number; targetRepRange?: string; targetLoad?: number; targetRpe?: number; targetPercent?: number; restSeconds?: number; notes?: string; }
export interface ImportedPlanExercise { exerciseNameEn: string; exerciseNameZh?: string; variation?: string; role: string; targetSets: number; targetReps: number; targetRepRange?: string; targetRpe?: number; targetPercent?: number; notes?: string; category?: ExerciseCategory; liftFamily?: LiftFamily; equipment?: string; muscleGroups?: string[]; sets: ImportedPlanSet[]; }
export interface ImportedPlanData { name: string; type: string; description?: string; weeks: Array<{ weekNumber: number; phase: CyclePhase; focus?: string; notes?: string; days: Array<{ dayNumber: number; title: string; notes?: string; mainFocus?: string; estimatedDuration?: number; exercises: ImportedPlanExercise[] }> }>; }

export const assertCompleteImportedPlan = (data: ImportedPlanData): void => {
  if (!data || typeof data !== 'object' || typeof data.name !== 'string' || !data.name.trim() || !Array.isArray(data.weeks) || data.weeks.length < 1) {
    throw new Error('该计划格式不完整，未写入 IronBase。');
  }
  const weeks = new Set<number>();
  for (const week of data.weeks) {
    if (!week || typeof week !== 'object' || weeks.has(week.weekNumber) || !Array.isArray(week.days) || week.days.length < 1) {
      throw new Error('该计划格式不完整，未写入 IronBase。');
    }
    weeks.add(week.weekNumber);
    const days = new Set<number>();
    for (const day of week.days) {
      if (!day || typeof day !== 'object' || days.has(day.dayNumber) || !Array.isArray(day.exercises) || day.exercises.length < 1) {
        throw new Error('该计划格式不完整，未写入 IronBase。');
      }
      days.add(day.dayNumber);
      for (const exercise of day.exercises) {
        if (!exercise || typeof exercise !== 'object' || typeof exercise.exerciseNameEn !== 'string' || !exercise.exerciseNameEn.trim() || !Array.isArray(exercise.sets) || exercise.sets.length < 1) {
          throw new Error('该计划格式不完整，未写入 IronBase。');
        }
      }
    }
  }
};

export interface SaveImportedPlanOptions {
  source?: ProgramSource;
  goal?: string;
  includesDeload?: boolean;
  descriptionSuffix?: string;
  strictAthletePolicy?: boolean;
  policyOptions?: PolicyPreflightOptions;
  onPolicyReport?: (report: PolicyPreflightReport) => void;
}

export const evaluateImportedPlanPolicy = async (
  db: PowerLogDatabase,
  data: ImportedPlanData,
  options: PolicyPreflightOptions = {},
): Promise<PolicyPreflightReport> => {
  assertCompleteImportedPlan(data);
  const exerciseCatalog =
    options.exerciseCatalog ?? (await getAllExercises(db).catch(() => []));
  return validatePlanAgainstAthletePolicy(data, {
    ...options,
    exerciseCatalog,
  });
};

export const saveImportedPlanWithPreflight = async (
  db: PowerLogDatabase,
  data: ImportedPlanData,
  options: SaveImportedPlanOptions = {},
): Promise<{ program: Program; policyReport: PolicyPreflightReport }> => {
  assertCompleteImportedPlan(data);
  const exerciseCatalog =
    options.policyOptions?.exerciseCatalog ?? (await getAllExercises(db).catch(() => []));
  const policyReport = validatePlanAgainstAthletePolicy(data, {
    ...options.policyOptions,
    exerciseCatalog,
  });
  options.onPolicyReport?.(policyReport);

  if (options.strictAthletePolicy && !policyReport.passed) {
    throw new Error(
      policyReport.warningsZh[0] ||
        policyReport.warningsEn[0] ||
        '该计划未通过运动员安全策略校验，未写入 IronBase。',
    );
  }

  let saved!: Program;
  const write = async () => {
    const program = await createProgram(db, {
      name: data.name, type: data.type || 'strength', goal: options.goal ?? 'strength', source: options.source ?? 'imported_text',
      durationWeeks: data.weeks.length,
      includesDeload: options.includesDeload ?? data.weeks.some((week) => week.phase === 'deload'),
      description: [data.description, options.descriptionSuffix].filter(Boolean).join('\n\n') || undefined,
      createdAt: new Date().toISOString(),
    });
    const exercises = exerciseCatalog.length > 0 ? [...exerciseCatalog] : await getAllExercises(db);
    for (const week of data.weeks) {
      const savedWeek = await createProgramWeek(db, { programId: program.id, weekNumber: week.weekNumber, phase: week.phase, focus: week.focus, notes: week.notes });
      for (const day of week.days) {
        const savedDay = await createProgramDay(db, { programWeekId: savedWeek.id, dayNumber: day.dayNumber, title: day.title, mainFocus: day.notes ?? day.mainFocus, estimatedDuration: day.estimatedDuration });
        for (let index = 0; index < day.exercises.length; index += 1) {
          const exercise = day.exercises[index];
          let match = findMatchingExercise(exercises, exercise.exerciseNameEn, exercise.exerciseNameZh);
          if (!match) {
            const role = (exercise.role === 'competition' || exercise.role === 'variation' || exercise.role === 'accessory' ? exercise.role : 'accessory') as ExerciseRole;
            match = await insertCustomExercise(db, exercise.exerciseNameEn, role, {
              nameZh: exercise.exerciseNameZh,
              category: exercise.category,
              liftFamily: exercise.liftFamily,
              equipment: exercise.equipment,
              muscleGroups: exercise.muscleGroups,
            });
            exercises.push(match);
          }
          const savedExercise = await createPlannedExercise(db, {
            programDayId: savedDay.id, exerciseId: match.id, orderIndex: index, targetSets: exercise.targetSets,
            targetReps: exercise.targetReps,
            ...(exercise.targetRepRange ? { targetRepRange: exercise.targetRepRange } : {}),
            targetRpe: exercise.targetRpe, targetPercent: exercise.targetPercent,
            notes: encodeImportedExerciseNotes(exercise.variation, exercise.notes?.trim() || undefined),
          });
          await createPlannedSets(db, savedExercise.id, exercise.sets.map((set) => ({
            ...set, notes: encodeImportedSetNotes(set.restSeconds, set.notes?.trim() || undefined),
          })));
        }
      }
    }
    saved = program;
  };
  if (db.withBatchAsync) await db.withBatchAsync(write); else await write();
  return { program: saved, policyReport };
};

export const saveImportedPlan = async (
  db: PowerLogDatabase,
  data: ImportedPlanData,
  options: SaveImportedPlanOptions = {},
): Promise<Program> => {
  const { program } = await saveImportedPlanWithPreflight(db, data, options);
  return program;
};

const sameOptional = <T,>(a: T | null | undefined, b: T | null | undefined): boolean =>
  (a ?? undefined) === (b ?? undefined);

const sameOptionalText = (a: string | null | undefined, b: string | null | undefined): boolean =>
  (a?.trim() || undefined) === (b?.trim() || undefined);

export const verifyImportedPlan = async (db: PowerLogDatabase, programId: string, expected: ImportedPlanData): Promise<Program> => {
  assertCompleteImportedPlan(expected);
  const program = await getProgram(db, programId);
  if (!program || program.durationWeeks !== expected.weeks.length) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
  const weeks = await getProgramWeeks(db, programId);
  if (weeks.length !== expected.weeks.length) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
  for (const expectedWeek of expected.weeks) {
    const week = weeks.find((item) => item.weekNumber === expectedWeek.weekNumber);
    if (!week || week.phase !== expectedWeek.phase) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
    const days = await getProgramDays(db, week.id);
    if (days.length !== expectedWeek.days.length) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
    for (const expectedDay of expectedWeek.days) {
      const day = days.find((item) => item.dayNumber === expectedDay.dayNumber);
      if (!day || day.title !== expectedDay.title || day.mainFocus !== (expectedDay.notes ?? expectedDay.mainFocus)) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
      const exercises = await getPlannedExercises(db, day.id);
      if (exercises.length !== expectedDay.exercises.length) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
      for (let index = 0; index < expectedDay.exercises.length; index += 1) {
        const savedExercise = exercises[index];
        const expectedExercise = expectedDay.exercises[index];
        const exerciseMetadata = decodeImportedExerciseNotes(savedExercise.notes);
        if (savedExercise.orderIndex !== index || !sameOptional(savedExercise.targetSets, expectedExercise.targetSets) || !sameOptional(savedExercise.targetReps, expectedExercise.targetReps) || !sameOptional(savedExercise.targetRepRange, expectedExercise.targetRepRange) || !sameOptional(savedExercise.targetRpe, expectedExercise.targetRpe) || !sameOptional(savedExercise.targetPercent, expectedExercise.targetPercent) || !sameOptionalText(exerciseMetadata.variation, expectedExercise.variation) || !sameOptionalText(exerciseMetadata.notes, expectedExercise.notes)) {
          throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
        }
        const sets = await getPlannedSets(db, savedExercise.id);
        if (sets.length !== expectedExercise.sets.length) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
        for (let setIndex = 0; setIndex < expectedExercise.sets.length; setIndex += 1) {
          const actualSet = sets[setIndex];
          const expectedSet = expectedExercise.sets[setIndex];
          const setMetadata = decodeImportedSetNotes(actualSet.notes);
          if (actualSet.setNumber !== expectedSet.setNumber || !sameOptional(actualSet.setLabel, expectedSet.setLabel) || !sameOptional(actualSet.targetReps, expectedSet.targetReps) || !sameOptional(actualSet.targetRepRange, expectedSet.targetRepRange) || !sameOptional(actualSet.targetLoad, expectedSet.targetLoad) || !sameOptional(actualSet.targetRpe, expectedSet.targetRpe) || !sameOptional(actualSet.targetPercent, expectedSet.targetPercent) || !sameOptional(setMetadata.restSeconds, expectedSet.restSeconds) || !sameOptionalText(setMetadata.notes, expectedSet.notes)) {
            throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
          }
        }
      }
    }
  }
  return program;
};
