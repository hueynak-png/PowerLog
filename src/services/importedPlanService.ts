import type { CyclePhase, Program, ProgramSource } from '@/src/domain/types';
import type { PowerLogDatabase } from '@/src/db/types';
import {
  createPlannedExercise, createPlannedSets, createProgram, createProgramDay, createProgramWeek,
  getCurrentCycle, getPlannedExercises, getPlannedSets, getProgram, getProgramDays, getProgramWeeks,
  getAllExercises, insertCustomExercise,
} from '@/src/repositories';
import {
  decodeImportedExerciseNotes,
  decodeImportedSetNotes,
  encodeImportedExerciseNotes,
  encodeImportedSetNotes,
} from './importedPlanMetadata';

export interface ImportedPlanSet { setNumber: number; setLabel?: string; targetReps?: number; targetLoad?: number; targetRpe?: number; targetPercent?: number; restSeconds?: number; notes?: string; }
export interface ImportedPlanExercise { exerciseNameEn: string; variation?: string; role: string; targetSets: number; targetReps: number; targetRpe?: number; targetPercent?: number; notes?: string; sets: ImportedPlanSet[]; }
export interface ImportedPlanData { name: string; type: string; description?: string; weeks: Array<{ weekNumber: number; phase: CyclePhase; focus?: string; notes?: string; days: Array<{ dayNumber: number; title: string; notes?: string; mainFocus?: string; estimatedDuration?: number; exercises: ImportedPlanExercise[] }> }>; }

export const assertCompleteImportedPlan = (data: ImportedPlanData): void => {
  if (!data.name.trim() || data.weeks.length < 1) throw new Error('该计划格式不完整，未写入 IronBase。');
  const weeks = new Set<number>();
  for (const week of data.weeks) {
    if (weeks.has(week.weekNumber) || week.days.length < 1) throw new Error('该计划格式不完整，未写入 IronBase。');
    weeks.add(week.weekNumber);
    const days = new Set<number>();
    for (const day of week.days) {
      if (days.has(day.dayNumber) || day.exercises.length < 1) throw new Error('该计划格式不完整，未写入 IronBase。');
      days.add(day.dayNumber);
      if (day.exercises.some((exercise) => !exercise.exerciseNameEn.trim() || exercise.sets.length < 1)) throw new Error('该计划格式不完整，未写入 IronBase。');
    }
  }
};

export const chatGPTSyncMarker = (syncId: string): string => `[IronBase ChatGPT Sync: ${syncId}]`;
export const isChatGPTSyncImport = (program: Program, syncId: string): boolean => program.description?.includes(chatGPTSyncMarker(syncId)) ?? false;

export const saveImportedPlan = async (db: PowerLogDatabase, data: ImportedPlanData, options: { source?: ProgramSource; descriptionSuffix?: string } = {}): Promise<Program> => {
  assertCompleteImportedPlan(data);
  let saved!: Program;
  const write = async () => {
    const program = await createProgram(db, {
      name: data.name, type: data.type || 'strength', goal: 'strength', source: options.source ?? 'imported_text',
      durationWeeks: data.weeks.length, includesDeload: data.weeks.some((week) => week.phase === 'deload'),
      description: [data.description, options.descriptionSuffix].filter(Boolean).join('\n\n') || undefined,
      createdAt: new Date().toISOString(),
    });
    const exercises = await getAllExercises(db);
    for (const week of data.weeks) {
      const savedWeek = await createProgramWeek(db, { programId: program.id, weekNumber: week.weekNumber, phase: week.phase, focus: week.focus, notes: week.notes });
      for (const day of week.days) {
        const savedDay = await createProgramDay(db, { programWeekId: savedWeek.id, dayNumber: day.dayNumber, title: day.title, mainFocus: day.notes ?? day.mainFocus, estimatedDuration: day.estimatedDuration });
        for (let index = 0; index < day.exercises.length; index += 1) {
          const exercise = day.exercises[index];
          let match = exercises.find((item) => item.nameEn.toLowerCase() === exercise.exerciseNameEn.toLowerCase());
          if (!match) { match = await insertCustomExercise(db, exercise.exerciseNameEn); exercises.push(match); }
          const savedExercise = await createPlannedExercise(db, {
            programDayId: savedDay.id, exerciseId: match.id, orderIndex: index, targetSets: exercise.targetSets,
            targetReps: exercise.targetReps, targetRpe: exercise.targetRpe, targetPercent: exercise.targetPercent,
            notes: encodeImportedExerciseNotes(exercise.variation, exercise.notes),
          });
          await createPlannedSets(db, savedExercise.id, exercise.sets.map((set) => ({
            ...set, notes: encodeImportedSetNotes(set.restSeconds, set.notes),
          })));
        }
      }
    }
    saved = program;
  };
  if (db.withBatchAsync) await db.withBatchAsync(write); else await write();
  return saved;
};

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
        if (savedExercise.orderIndex !== index || savedExercise.targetSets !== expectedExercise.targetSets || savedExercise.targetReps !== expectedExercise.targetReps || savedExercise.targetRpe !== expectedExercise.targetRpe || savedExercise.targetPercent !== expectedExercise.targetPercent || exerciseMetadata.variation !== expectedExercise.variation || exerciseMetadata.notes !== expectedExercise.notes) {
          throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
        }
        const sets = await getPlannedSets(db, savedExercise.id);
        if (sets.length !== expectedExercise.sets.length) throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
        for (let setIndex = 0; setIndex < expectedExercise.sets.length; setIndex += 1) {
          const actualSet = sets[setIndex];
          const expectedSet = expectedExercise.sets[setIndex];
          const setMetadata = decodeImportedSetNotes(actualSet.notes);
          if (actualSet.setNumber !== expectedSet.setNumber || actualSet.setLabel !== expectedSet.setLabel || actualSet.targetReps !== expectedSet.targetReps || actualSet.targetLoad !== expectedSet.targetLoad || actualSet.targetRpe !== expectedSet.targetRpe || actualSet.targetPercent !== expectedSet.targetPercent || setMetadata.restSeconds !== expectedSet.restSeconds || setMetadata.notes !== expectedSet.notes) {
            throw new Error('计划未完整保存，服务器状态未确认，现有训练数据未受影响。');
          }
        }
      }
    }
  }
  return program;
};

export const activeCycleId = async (db: PowerLogDatabase): Promise<string | null> => (await getCurrentCycle(db))?.id ?? null;
