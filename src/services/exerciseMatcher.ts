import type { Exercise, ExerciseCategory, ExerciseRole, LiftFamily } from '@/src/domain/types';

export interface CustomExerciseMetadata {
  nameZh?: string;
  category?: ExerciseCategory;
  liftFamily?: LiftFamily;
  role?: ExerciseRole;
  muscleGroups?: string[];
  equipment?: string;
}

/**
 * Normalizes an exercise name for comparison:
 * lowercase, trimmed, punctuation/slashes/hyphens turned into spaces,
 * and repeated whitespace collapsed into a single space.
 */
export function normalizeExerciseName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[-_/(),.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Maps normalized LLM/import variations onto the canonical `nameEn`
 * values used by `seedExercises.ts`.
 */
export const EXERCISE_NAME_ALIASES: Record<string, string> = {
  // Squat
  'competition squat': 'Squat',
  'barbell back squat': 'Squat',
  'barbell squat': 'Squat',

  // Bench
  'competition bench': 'Bench Press',
  'competition bench press': 'Bench Press',
  'barbell bench press': 'Bench Press',
  'flat barbell bench press': 'Bench Press',
  'close grip bench press': 'Close-Grip Bench Press',

  // Deadlift
  'competition deadlift': 'Deadlift',
  'barbell deadlift': 'Deadlift',
  rdl: 'Romanian Deadlift',
  'barbell rdl': 'Romanian Deadlift',
  'barbell romanian deadlift': 'Romanian Deadlift',
  'db rdl': 'Dumbbell Romanian Deadlift',
  'dumbbell rdl': 'Dumbbell Romanian Deadlift',

  // Pressing
  'barbell overhead press': 'Overhead Press',
  'standing overhead press': 'Overhead Press',
  'military press': 'Overhead Press',
  ohp: 'Overhead Press',
  'incline db press': 'Incline Dumbbell Press',
  'incline dumbbell bench press': 'Incline Dumbbell Press',
  'flat dumbbell bench press': 'Dumbbell Bench Press',
  'db bench press': 'Dumbbell Bench Press',
  'dumbbell press': 'Dumbbell Bench Press',
  'machine shoulder press': 'Machine Shoulder Press',
  'seated machine shoulder press': 'Machine Shoulder Press',

  // Back
  'chest supported dumbbell row': 'Chest Supported Row',
  'chest supported machine row': 'Chest Supported Row',
  'lat pull down': 'Lat Pulldown',
  'wide grip lat pulldown': 'Lat Pulldown',
  'cable lat pulldown': 'Lat Pulldown',
  'cable row': 'Seated Cable Row',
  'seated row': 'Seated Cable Row',
  pullup: 'Pull-Up',
  'pull ups': 'Pull-Up',
  pullups: 'Pull-Up',
  'bodyweight pull up': 'Pull-Up',
  chinup: 'Chin-Up',
  'chin ups': 'Chin-Up',
  chinups: 'Chin-Up',

  // Arms
  'tricep pushdown': 'Triceps Pushdown',
  'cable tricep pushdown': 'Triceps Pushdown',
  'cable triceps pushdown': 'Triceps Pushdown',
  'rope pushdown': 'Triceps Pushdown',
  'rope tricep pushdown': 'Triceps Pushdown',
  'cable overhead triceps extension': 'Overhead Triceps Extension',
  'cable overhead tricep extension': 'Overhead Triceps Extension',
  'overhead tricep extension': 'Overhead Triceps Extension',
  'dumbbell lateral raise': 'Lateral Raise',
  'db lateral raise': 'Lateral Raise',
  'side lateral raise': 'Lateral Raise',
  'dumbbell biceps curl': 'Biceps Curl',
  'dumbbell bicep curl': 'Biceps Curl',
  'bicep curl': 'Biceps Curl',
  'cable face pull': 'Face Pull',
  'rope face pull': 'Face Pull',

  // Chest / shoulders machines and bodyweight
  'machine chest press': 'Chest Press Machine',
  'seated chest press': 'Chest Press Machine',
  'seated chest press machine': 'Chest Press Machine',
  'pec deck': 'Pec Fly',
  'pec deck fly': 'Pec Fly',
  'machine fly': 'Pec Fly',
  'machine pec fly': 'Pec Fly',
  dips: 'Dip',
  'parallel bar dip': 'Dip',
  'bodyweight dip': 'Dip',
  'chest dip': 'Dip',
  pushup: 'Push-Up',
  'push ups': 'Push-Up',
  pushups: 'Push-Up',

  // Lower body
  'barbell hip thrust': 'Hip Thrust',
  'machine leg press': 'Leg Press',
  '45 degree leg press': 'Leg Press',
  'angled leg press': 'Leg Press',
  'goblet squats': 'Goblet Squat',
  'bulgarian split squats': 'Bulgarian Split Squat',
  'db bulgarian split squat': 'Bulgarian Split Squat',
  'dumbbell bulgarian split squat': 'Bulgarian Split Squat',
  'seated leg curls': 'Seated Leg Curl',
  'machine seated leg curl': 'Seated Leg Curl',
  'lying leg curls': 'Lying Leg Curl',
  'machine lying leg curl': 'Lying Leg Curl',
  'machine leg extension': 'Leg Extension',
  'leg extensions': 'Leg Extension',

  // Core
  'hanging leg raises': 'Hanging Leg Raise',
  'ab wheel rollout': 'Ab Wheel',
};

/**
 * Finds the best matching exercise for a given (English, Chinese) name pair.
 * Deterministic order:
 *   1. exact case-insensitive `nameEn`
 *   2. normalized `nameEn`
 *   3. normalized `nameEn` after alias resolution
 *   4. exact trimmed `nameZh`
 */
export function findMatchingExercise(exercises: Exercise[], nameEn: string, nameZh?: string): Exercise | undefined {
  const trimmedNameEn = nameEn.trim();
  if (!trimmedNameEn) {
    return undefined;
  }

  const loweredNameEn = trimmedNameEn.toLowerCase();
  const exactMatch = exercises.find((exercise) => exercise.nameEn.trim().toLowerCase() === loweredNameEn);
  if (exactMatch) {
    return exactMatch;
  }

  const normalized = normalizeExerciseName(trimmedNameEn);
  if (normalized) {
    const normalizedMatch = exercises.find((exercise) => normalizeExerciseName(exercise.nameEn) === normalized);
    if (normalizedMatch) {
      return normalizedMatch;
    }

    const aliasTarget = EXERCISE_NAME_ALIASES[normalized];
    if (aliasTarget) {
      const aliasNormalized = normalizeExerciseName(aliasTarget);
      const aliasMatch = exercises.find((exercise) => normalizeExerciseName(exercise.nameEn) === aliasNormalized);
      if (aliasMatch) {
        return aliasMatch;
      }
    }
  }

  const trimmedNameZh = nameZh?.trim();
  if (trimmedNameZh) {
    return exercises.find((exercise) => exercise.nameZh.trim() === trimmedNameZh);
  }

  return undefined;
}

const EXERCISE_CATEGORIES: ExerciseCategory[] = ['barbell', 'dumbbell', 'machine', 'cable', 'bodyweight'];
const LIFT_FAMILIES: LiftFamily[] = ['squat', 'bench', 'deadlift', 'upper', 'lower', 'core', 'accessory'];
const EXERCISE_ROLES: ExerciseRole[] = ['competition', 'variation', 'accessory'];

const parseCategory = (value?: string): ExerciseCategory | undefined => {
  const candidate = value?.trim().toLowerCase();
  if (!candidate) {
    return undefined;
  }
  return EXERCISE_CATEGORIES.find((category) => category === candidate);
};

const parseLiftFamily = (value?: string): LiftFamily | undefined => {
  const candidate = value?.trim().toLowerCase();
  if (!candidate) {
    return undefined;
  }
  return LIFT_FAMILIES.find((liftFamily) => liftFamily === candidate);
};

const parseRole = (value?: string): ExerciseRole | undefined => {
  const candidate = value?.trim().toLowerCase();
  if (!candidate) {
    return undefined;
  }
  return EXERCISE_ROLES.find((role) => role === candidate);
};

const DUMBBELL_PATTERN = /\b(dumbbell|db|goblet|hammer curl|arnold)\b/i;
const CABLE_PATTERN = /\b(cable|pulldown|pushdown|face pull|pallof|rope)\b/i;
const MACHINE_PATTERN =
  /\b(machine|smith|hack|leg press|leg curl|leg extension|pec deck|pec fly|chest press|calf raise|assisted|adductor|abductor|belt squat|t-bar|chest supported|pendulum|converging)\b/i;
const BODYWEIGHT_PATTERN =
  /\b(bodyweight|pull[- ]?up|chin[- ]?up|push[- ]?up|dips?|plank|dead bug|bird dog|hanging|ab wheel|sit[- ]?up|back extension|hyperextension|nordic|step[- ]?up|lunge)\b/i;

/**
 * Infers the equipment category from the exercise name.
 * Checked in a fixed order so e.g. "Dumbbell Pull-Up" resolves to `dumbbell`
 * and "Machine Chest Press" resolves to `machine`.
 */
function inferCategory(nameEn: string): ExerciseCategory {
  if (DUMBBELL_PATTERN.test(nameEn)) {
    return 'dumbbell';
  }
  if (CABLE_PATTERN.test(nameEn)) {
    return 'cable';
  }
  if (MACHINE_PATTERN.test(nameEn)) {
    return 'machine';
  }
  if (BODYWEIGHT_PATTERN.test(nameEn)) {
    return 'bodyweight';
  }
  return 'barbell';
}

const CORE_LIFT_PATTERN = /\b(plank|crunch|ab |abs|core|pallof|dead bug|hanging leg|hanging knee|sit[- ]?up|woodchop|hollow)\b/i;
const SQUAT_LIFT_PATTERN = /\b(squat|leg press)\b/i;
const DEADLIFT_LIFT_PATTERN = /\b(deadlift|rdl|good morning|back extension|hyperextension)\b/i;
const BENCH_LIFT_PATTERN = /\b(bench press|chest press|spoto|larsen)\b/i;
const LOWER_LIFT_PATTERN =
  /\b(lunge|leg curl|leg extension|hip thrust|glute|calf|adductor|abductor|step[- ]?up|hamstring|quad|split squat)\b/i;
const UPPER_LIFT_PATTERN =
  /\b(press|row|pulldown|pull[- ]?up|chin[- ]?up|dip|push[- ]?up|fly|raise|curl|tricep|bicep|face pull|shrug|pullover)\b/i;

function inferLiftFamily(nameEn: string): LiftFamily {
  if (CORE_LIFT_PATTERN.test(nameEn)) {
    return 'core';
  }
  if (SQUAT_LIFT_PATTERN.test(nameEn)) {
    return 'squat';
  }
  if (DEADLIFT_LIFT_PATTERN.test(nameEn)) {
    return 'deadlift';
  }
  if (BENCH_LIFT_PATTERN.test(nameEn)) {
    return 'bench';
  }
  if (LOWER_LIFT_PATTERN.test(nameEn)) {
    return 'lower';
  }
  if (UPPER_LIFT_PATTERN.test(nameEn)) {
    return 'upper';
  }
  return 'accessory';
}

const MUSCLE_GROUP_RULES: Array<{ pattern: RegExp; muscleGroups: string[] }> = [
  { pattern: /\b(chest|bench|pec|fly|push[- ]?up|dips?)\b/i, muscleGroups: ['chest', 'triceps'] },
  { pattern: /\b(row|pulldown|pull[- ]?up|chin[- ]?up|lat|lats|pullover)\b/i, muscleGroups: ['back', 'biceps'] },
  {
    pattern: /\b(shoulder|shoulders|ohp|overhead press|lateral raise|rear delt|face pull|front raise)\b/i,
    muscleGroups: ['shoulders'],
  },
  { pattern: /\b(squat|leg press|leg extension|lunge|split squat)\b/i, muscleGroups: ['quads', 'glutes'] },
  {
    pattern: /\b(deadlift|rdl|leg curl|hip thrust|glute|glutes|back extension|hyperextension|good morning)\b/i,
    muscleGroups: ['hamstrings', 'glutes'],
  },
  { pattern: /\b(calf|calves)\b/i, muscleGroups: ['calves'] },
  { pattern: /\b(curl|bicep|biceps)\b/i, muscleGroups: ['biceps'] },
  { pattern: /\b(tricep|triceps|pushdown|skull crusher)\b/i, muscleGroups: ['triceps'] },
  {
    // "extension" only counts as triceps work when paired with tricep/arm wording
    pattern: /\b(?:tricep\w*|arms?)\b[\s\w-]*\bextension\b|\bextension\b[\s\w-]*\b(?:tricep\w*|arms?)\b/i,
    muscleGroups: ['triceps'],
  },
  {
    pattern: /\b(core|plank|crunch|abs?|pallof|dead bug|hanging leg|hanging knee|sit[- ]?up|woodchop|hollow)\b/i,
    muscleGroups: ['core'],
  },
];

function inferMuscleGroups(nameEn: string): string[] {
  const muscleGroups: string[] = [];
  for (const rule of MUSCLE_GROUP_RULES) {
    if (!rule.pattern.test(nameEn)) {
      continue;
    }
    for (const group of rule.muscleGroups) {
      if (!muscleGroups.includes(group)) {
        muscleGroups.push(group);
      }
    }
  }
  return muscleGroups;
}

/**
 * Resolves fully-populated metadata for a custom exercise, validating any
 * provided enum values and inferring the rest from the English name.
 */
export function inferCustomExerciseMetadata(input: {
  nameEn: string;
  nameZh?: string;
  role?: string;
  category?: string;
  liftFamily?: string;
  equipment?: string;
  muscleGroups?: string[];
}): Required<Pick<Exercise, 'nameZh' | 'category' | 'liftFamily' | 'role' | 'muscleGroups' | 'equipment'>> {
  const nameEn = input.nameEn.trim();

  const category = parseCategory(input.category) ?? inferCategory(nameEn);
  const liftFamily = parseLiftFamily(input.liftFamily) ?? inferLiftFamily(nameEn);
  const role = parseRole(input.role) ?? 'accessory';

  const providedEquipment = input.equipment?.trim();
  const equipment = providedEquipment && providedEquipment.length > 0 ? providedEquipment : category;

  const providedMuscleGroups = (input.muscleGroups ?? []).map((group) => group.trim()).filter((group) => group.length > 0);
  const muscleGroups = providedMuscleGroups.length > 0 ? providedMuscleGroups : inferMuscleGroups(nameEn);

  const providedNameZh = input.nameZh?.trim();
  const nameZh = providedNameZh && providedNameZh.length > 0 ? providedNameZh : nameEn;

  return {
    nameZh,
    category,
    liftFamily,
    role,
    muscleGroups,
    equipment,
  };
}
