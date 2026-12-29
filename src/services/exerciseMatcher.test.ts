// @ts-nocheck
import { EXERCISE_SEEDS } from '../db/seedExercises';
import type { PowerLogDatabase } from '../db/types';
import type { Exercise } from '../domain/types';
import {
  EXERCISE_NAME_ALIASES,
  findMatchingExercise,
  inferCustomExerciseMetadata,
  normalizeExerciseName,
} from './exerciseMatcher';
import { assertCompleteImportedPlan, saveImportedPlan, verifyImportedPlan } from './importedPlanService';
import type { ImportedPlanData } from './importedPlanService';

const INCOMPLETE_PLAN_MESSAGE = '该计划格式不完整，未写入 IronBase。';

/**
 * The real seed catalog (105 exercises), mapped to `Exercise` objects with
 * synthetic ids so the matcher is validated against production data instead of
 * hand-written fixtures.
 */
const catalog: Exercise[] = EXERCISE_SEEDS.map((seed, index) => ({
  id: `seed-${index}`,
  nameEn: seed.nameEn,
  nameZh: seed.nameZh,
  category: seed.category,
  liftFamily: seed.liftFamily,
  role: seed.role,
  muscleGroups: [...seed.muscleGroups],
  equipment: seed.equipment,
})) as Exercise[];

describe('normalizeExerciseName', () => {
  it('collapses hyphens, punctuation and repeated whitespace', () => {
    expect(normalizeExerciseName('  Chest-Supported   Row ')).toBe('chest supported row');
    expect(normalizeExerciseName('T-Bar Row')).toBe('t bar row');
    expect(normalizeExerciseName('Close-Grip Bench Press')).toBe('close grip bench press');
    expect(normalizeExerciseName('Pull-Up')).toBe('pull up');
  });
});

describe('findMatchingExercise', () => {
  it('loads the real seed catalog', () => {
    expect(catalog).toHaveLength(EXERCISE_SEEDS.length);
    expect(EXERCISE_SEEDS.length).toBeGreaterThanOrEqual(100);
  });

  it('resolves every canonical seed exercise to itself', () => {
    for (const seed of EXERCISE_SEEDS) {
      const match = findMatchingExercise(catalog, seed.nameEn);
      expect(match).toBeDefined();
      expect(match?.nameEn).toBe(seed.nameEn);
    }
  });

  it('matches hyphenated/spaced LLM variants against seed names', () => {
    expect(findMatchingExercise(catalog, 'Chest-Supported Row')?.nameEn).toBe('Chest Supported Row');
    expect(findMatchingExercise(catalog, 'chest-supported row')?.nameEn).toBe('Chest Supported Row');
    expect(findMatchingExercise(catalog, 'Chest Supported  Row')?.nameEn).toBe('Chest Supported Row');
    expect(findMatchingExercise(catalog, '  Chest-Supported Row  ')?.nameEn).toBe('Chest Supported Row');
    expect(findMatchingExercise(catalog, 'T Bar Row')?.nameEn).toBe('T-Bar Row');
    expect(findMatchingExercise(catalog, 'Stiff Leg Deadlift')?.nameEn).toBe('Stiff-Leg Deadlift');
  });

  it('resolves common aliases onto canonical seed exercises', () => {
    expect(EXERCISE_NAME_ALIASES['competition squat']).toBe('Squat');

    expect(findMatchingExercise(catalog, 'Competition Squat')?.nameEn).toBe('Squat');
    expect(findMatchingExercise(catalog, 'Close Grip Bench Press')?.nameEn).toBe('Close-Grip Bench Press');
    expect(findMatchingExercise(catalog, 'DB RDL')?.nameEn).toBe('Dumbbell Romanian Deadlift');
    expect(findMatchingExercise(catalog, 'Cable Tricep Pushdown')?.nameEn).toBe('Triceps Pushdown');
    expect(findMatchingExercise(catalog, 'Pec Deck')?.nameEn).toBe('Pec Fly');
    expect(findMatchingExercise(catalog, 'OHP')?.nameEn).toBe('Overhead Press');
    expect(findMatchingExercise(catalog, 'Machine Chest Press')?.nameEn).toBe('Chest Press Machine');
  });

  it('falls back to nameZh when the English name differs from the catalog', () => {
    expect(findMatchingExercise(catalog, 'Unlisted Squat Variation', '腿举')?.nameEn).toBe('Leg Press');
    expect(findMatchingExercise(catalog, 'Whatever Name', '悬垂举腿')?.nameEn).toBe('Hanging Leg Raise');
    expect(findMatchingExercise(catalog, 'Unlisted Squat Variation', ' 腿举 ')?.nameEn).toBe('Leg Press');
  });

  it('prefers an English match over a conflicting Chinese name', () => {
    expect(findMatchingExercise(catalog, 'Squat', '硬拉')?.nameEn).toBe('Squat');
    expect(findMatchingExercise(catalog, 'Chest-Supported Row', '腿举')?.nameEn).toBe('Chest Supported Row');
  });

  it('returns undefined for genuinely unknown exercises', () => {
    expect(findMatchingExercise(catalog, 'Zercher Sled Drag')).toBeUndefined();
    expect(findMatchingExercise(catalog, 'Sled Push Sprint')).toBeUndefined();
    expect(findMatchingExercise(catalog, 'Fancy Unlisted Movement', '完全未知动作')).toBeUndefined();
    expect(findMatchingExercise(catalog, '')).toBeUndefined();
    expect(findMatchingExercise(catalog, '   ')).toBeUndefined();
  });
});

describe('inferCustomExerciseMetadata', () => {
  it('infers dumbbell + upper for "Incline Dumbbell Squeeze Press" (never barbell + empty muscles)', () => {
    const metadata = inferCustomExerciseMetadata({ nameEn: 'Incline Dumbbell Squeeze Press' });

    expect(metadata.category).toBe('dumbbell');
    expect(metadata.category).not.toBe('barbell');
    expect(metadata.equipment).toBe('dumbbell');
    expect(metadata.liftFamily).toBe('upper');
    expect(metadata.role).toBe('accessory');
    expect(metadata.nameZh).toBe('Incline Dumbbell Squeeze Press');
    expect(Array.isArray(metadata.muscleGroups)).toBe(true);

    // Any press-family movement that resolves muscles must target chest + triceps.
    if (metadata.muscleGroups.length > 0) {
      expect(metadata.muscleGroups).toEqual(expect.arrayContaining(['chest', 'triceps']));
    }
  });

  it('infers chest/triceps for dumbbell and machine pressing work', () => {
    const fly = inferCustomExerciseMetadata({ nameEn: 'Incline Dumbbell Fly' });
    expect(fly.category).toBe('dumbbell');
    expect(fly.liftFamily).toBe('upper');
    expect(fly.muscleGroups).toEqual(['chest', 'triceps']);

    const machinePress = inferCustomExerciseMetadata({ nameEn: 'Machine Chest Press' });
    expect(machinePress.category).toBe('machine');
    expect(machinePress.liftFamily).toBe('bench');
    expect(machinePress.muscleGroups).toEqual(['chest', 'triceps']);
  });

  it('infers machine + lower + quads/glutes for machine leg work', () => {
    const legExtension = inferCustomExerciseMetadata({ nameEn: 'Single-Leg Machine Leg Extension' });
    expect(legExtension.category).toBe('machine');
    expect(legExtension.equipment).toBe('machine');
    expect(legExtension.liftFamily).toBe('lower');
    expect(legExtension.muscleGroups).toEqual(['quads', 'glutes']);

    const pendulumSquat = inferCustomExerciseMetadata({ nameEn: 'Pendulum Squat Machine' });
    expect(pendulumSquat.category).toBe('machine');
    expect(pendulumSquat.equipment).toBe('machine');
    expect(['squat', 'lower']).toContain(pendulumSquat.liftFamily);
    expect(pendulumSquat.muscleGroups).toEqual(expect.arrayContaining(['quads', 'glutes']));
  });

  it('infers cable + upper + back/biceps for cable pulldown work', () => {
    const pulldown = inferCustomExerciseMetadata({ nameEn: 'Single-Arm Cable Lat Pulldown' });

    expect(pulldown.category).toBe('cable');
    expect(pulldown.equipment).toBe('cable');
    expect(pulldown.liftFamily).toBe('upper');
    expect(pulldown.muscleGroups).toEqual(['back', 'biceps']);
  });

  it('respects explicit AI-provided nameZh, category, liftFamily, equipment and muscleGroups', () => {
    const metadata = inferCustomExerciseMetadata({
      nameEn: 'Incline Dumbbell Squeeze Press',
      nameZh: '上斜哑铃夹胸推',
      category: 'machine',
      liftFamily: 'bench',
      equipment: 'smith machine',
      muscleGroups: ['upper_chest', 'triceps'],
    });

    expect(metadata).toEqual({
      nameZh: '上斜哑铃夹胸推',
      category: 'machine',
      liftFamily: 'bench',
      role: 'accessory',
      muscleGroups: ['upper_chest', 'triceps'],
      equipment: 'smith machine',
    });
  });

  it('keeps an explicit AI-provided role', () => {
    const metadata = inferCustomExerciseMetadata({ nameEn: 'Zercher Squat', role: 'competition' });

    expect(metadata.role).toBe('competition');
    expect(metadata.category).toBe('barbell');
    expect(metadata.liftFamily).toBe('squat');
  });

  it('falls back to heuristics for blank or invalid AI-provided values', () => {
    const metadata = inferCustomExerciseMetadata({
      nameEn: '  Single-Arm Cable Lat Pulldown  ',
      nameZh: '   ',
      category: 'kettlebell',
      liftFamily: 'full_body',
      role: 'not-a-role',
      equipment: '   ',
      muscleGroups: ['   ', ''],
    });

    expect(metadata.nameZh).toBe('Single-Arm Cable Lat Pulldown');
    expect(metadata.category).toBe('cable');
    expect(metadata.liftFamily).toBe('upper');
    expect(metadata.role).toBe('accessory');
    expect(metadata.equipment).toBe('cable');
    expect(metadata.muscleGroups).toEqual(['back', 'biceps']);
  });
});

const buildCompletePlan = (): ImportedPlanData => ({
  name: 'AI Upper/Lower Block',
  type: 'strength',
  description: 'Generated by the AI planner',
  weeks: [
    {
      weekNumber: 1,
      phase: 'deload',
      focus: 'Accumulation',
      notes: 'Week 1',
      days: [
        {
          dayNumber: 1,
          title: 'Upper A',
          notes: 'Chest emphasis',
          estimatedDuration: 55,
          exercises: [
            {
              exerciseNameEn: 'Incline Dumbbell Squeeze Press',
              exerciseNameZh: '上斜哑铃夹胸推',
              variation: '3-1-1 tempo',
              role: 'accessory',
              targetSets: 3,
              targetReps: 10,
              targetRpe: 8,
              category: 'dumbbell',
              liftFamily: 'upper',
              equipment: 'dumbbell',
              muscleGroups: ['chest', 'triceps'],
              sets: [
                { setNumber: 1, targetReps: 10, targetRpe: 7.5, restSeconds: 90, notes: 'prime the pattern' },
                { setNumber: 2, targetReps: 10, targetRpe: 8, restSeconds: 120 },
              ],
            },
          ],
        },
      ],
    },
  ],
});

const planWithDay = (day: Record<string, unknown>): ImportedPlanData =>
  ({
    name: 'AI Upper/Lower Block',
    type: 'strength',
    weeks: [
      {
        weekNumber: 1,
        phase: 'deload',
        days: [day],
      },
    ],
  }) as unknown as ImportedPlanData;

const validExercisePayload = (): Record<string, unknown> => ({
  exerciseNameEn: 'Chest-Supported Row',
  exerciseNameZh: '胸托划船',
  role: 'accessory',
  targetSets: 3,
  targetReps: 10,
  sets: [{ setNumber: 1, targetReps: 10, restSeconds: 90 }],
});

describe('assertCompleteImportedPlan', () => {
  it('accepts a complete AI-generated plan payload', () => {
    expect(() => assertCompleteImportedPlan(buildCompletePlan())).not.toThrow();
  });

  it('rejects a day whose exercises field is undefined with the friendly error, not a raw TypeError', () => {
    const malformed = planWithDay({ dayNumber: 1, title: 'Upper A', exercises: undefined });

    let captured: unknown;
    try {
      assertCompleteImportedPlan(malformed);
    } catch (error) {
      captured = error;
    }

    expect(captured).toBeInstanceOf(Error);
    expect(captured).not.toBeInstanceOf(TypeError);
    expect((captured as Error).message).toBe(INCOMPLETE_PLAN_MESSAGE);
    expect((captured as Error).message).not.toContain('Cannot read properties of undefined');
    expect(() => assertCompleteImportedPlan(malformed)).toThrow(INCOMPLETE_PLAN_MESSAGE);
  });

  it('rejects empty exercise lists and missing day lists', () => {
    expect(() =>
      assertCompleteImportedPlan(planWithDay({ dayNumber: 1, title: 'Upper A', exercises: [] })),
    ).toThrow(INCOMPLETE_PLAN_MESSAGE);

    expect(() =>
      assertCompleteImportedPlan({
        name: 'AI Upper/Lower Block',
        type: 'strength',
        weeks: [{ weekNumber: 1, phase: 'deload', days: undefined }],
      } as unknown as ImportedPlanData),
    ).toThrow(INCOMPLETE_PLAN_MESSAGE);

    expect(() =>
      assertCompleteImportedPlan({ name: 'AI Upper/Lower Block', type: 'strength', weeks: [] } as unknown as ImportedPlanData),
    ).toThrow(INCOMPLETE_PLAN_MESSAGE);
  });

  it('rejects blank names, duplicate week numbers and incomplete exercises', () => {
    const blankName = buildCompletePlan();
    blankName.name = '   ';
    expect(() => assertCompleteImportedPlan(blankName)).toThrow(INCOMPLETE_PLAN_MESSAGE);

    const duplicateWeeks = buildCompletePlan();
    duplicateWeeks.weeks.push({ ...buildCompletePlan().weeks[0] });
    expect(() => assertCompleteImportedPlan(duplicateWeeks)).toThrow(INCOMPLETE_PLAN_MESSAGE);

    expect(() =>
      assertCompleteImportedPlan(
        planWithDay({ dayNumber: 1, title: 'Upper A', exercises: [{ ...validExercisePayload(), sets: undefined }] }),
      ),
    ).toThrow(INCOMPLETE_PLAN_MESSAGE);

    expect(() =>
      assertCompleteImportedPlan(
        planWithDay({ dayNumber: 1, title: 'Upper A', exercises: [{ ...validExercisePayload(), exerciseNameEn: '   ' }] }),
      ),
    ).toThrow(INCOMPLETE_PLAN_MESSAGE);

    expect(() =>
      assertCompleteImportedPlan(
        planWithDay({ dayNumber: 1, title: 'Upper A', exercises: [{ ...validExercisePayload(), sets: [] }] }),
      ),
    ).toThrow(INCOMPLETE_PLAN_MESSAGE);
  });
});

describe('saveImportedPlan / verifyImportedPlan guards', () => {
  const malformedPlan = (): ImportedPlanData =>
    planWithDay({ dayNumber: 1, title: 'Upper A', exercises: undefined });

  it('saveImportedPlan refuses an incomplete plan before touching the database', async () => {
    const db = {} as PowerLogDatabase;

    await expect(saveImportedPlan(db, malformedPlan())).rejects.toThrow(INCOMPLETE_PLAN_MESSAGE);
    await expect(saveImportedPlan(db, malformedPlan(), { source: 'ai_generated' })).rejects.toThrow(INCOMPLETE_PLAN_MESSAGE);
  });

  it('verifyImportedPlan refuses to verify an incomplete expected plan before touching the database', async () => {
    const db = {} as PowerLogDatabase;

    await expect(verifyImportedPlan(db, 'program-1', malformedPlan())).rejects.toThrow(INCOMPLETE_PLAN_MESSAGE);
  });

  it('exposes AI-plan metadata fields on imported exercises', () => {
    const plan = buildCompletePlan();
    const [exercise] = plan.weeks[0].days[0].exercises;

    expect(exercise.category).toBe('dumbbell');
    expect(exercise.liftFamily).toBe('upper');
    expect(exercise.equipment).toBe('dumbbell');
    expect(exercise.muscleGroups).toEqual(['chest', 'triceps']);
  });
});
