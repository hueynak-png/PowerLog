const MOVEKIT_CDN_BASE = 'https://previews.movekit.com/exercises';

export interface ExerciseMedia {
  slug: string;
  posterUrl: string;
  videoUrl: string;
  sourceUrl: string;
}

function normalizeExerciseName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export const EXACT_EXERCISE_SLUG_MAP: Record<string, string> = {
  squat: 'barbell-squat',
  'back squat': 'barbell-squat',
  'high bar squat': 'barbell-squat',
  'low bar squat': 'barbell-squat',
  'safety bar squat': 'barbell-squat',
  'pin squat': 'barbell-squat',
  'tempo squat': 'barbell-squat',
  'pause squat': 'pause-squat',
  'front squat': 'front-squat',
  'box squat': 'barbell-box-squats',
  'belt squat': 'belt-squat',
  'hack squat': 'machine-hack-squat',
  'goblet squat': 'dumbbell-goblet-squat',
  'bulgarian split squat': 'bulgarian-split-squat',
  'split squat': 'barbell-split-squat',

  'bench press': 'barbell-bench-press',
  'paused bench press': 'barbell-bench-press',
  'pause bench press': 'barbell-bench-press',
  'tempo bench press': 'barbell-bench-press',
  'spoto press': 'barbell-bench-press',
  'larsen press': 'barbell-bench-press',
  'close grip bench': 'barbell-close-grip-bench-press',
  'close grip bench press': 'barbell-close-grip-bench-press',
  'incline bench press': 'barbell-incline-bench-press',
  'incline barbell bench press': 'barbell-incline-bench-press',
  'dumbbell bench press': 'dumbbell-bench-press',
  'incline dumbbell bench press': 'dumbbell-incline-bench-press',
  'incline dumbbell press': 'dumbbell-incline-bench-press',
  'chest press machine': 'machine-chest-press',
  'dumbbell fly': 'dumbbell-chest-fly',
  'pec fly': 'dumbbell-chest-fly',
  'incline dumbbell fly': 'dumbbell-incline-chest-fly',
  'cable fly': 'cable-pec-fly',
  'dumbbell pullover': 'dumbbell-pullover',
  'push up': 'push-up',
  dip: 'parralel-bar-dips',

  deadlift: 'barbell-deadlift',
  'conventional deadlift': 'barbell-deadlift',
  'pause deadlift': 'barbell-deadlift',
  'sumo deadlift': 'sumo-deadlift',
  'romanian deadlift': 'barbell-romanian-deadlift',
  'dumbbell romanian deadlift': 'dumbbell-deadlift',
  'stiff leg deadlift': 'barbell-stiff-leg-deadlifts',
  'deficit deadlift': 'deficit-deadlift',
  'block pull': 'barbell-rack-pull',
  'rack pull': 'barbell-rack-pull',
  'trap bar deadlift': 'trap-bar-deadlift',

  'overhead press': 'barbell-overhead-press',
  'push press': 'dumbbell-push-press',
  'dumbbell shoulder press': 'dumbbell-seated-overhead-press',
  'seated dumbbell shoulder press': 'dumbbell-seated-overhead-press',
  'machine shoulder press': 'selectorized-overhead-press-machine',
  'lateral raise': 'dumbbell-lateral-raise',
  'cable lateral raise': 'cable-low-single-arm-lateral-raise',
  'front raise': 'barbell-front-raise',
  'rear delt fly': 'dumbbell-rear-delt-fly',
  'face pull': 'cable-seated-rope-face-pull',

  'barbell row': 'barbell-bent-over-row',
  'pendlay row': 'pendlay-row',
  't bar row': 'chest-supported-t-bar-row',
  'chest supported row': 'chest-supported-dumbbell-row',
  'seal row': 'chest-supported-dumbbell-row',
  'dumbbell row': 'dumbbell-row-unilateral',
  'seated cable row': 'machine-seated-cable-row',
  'lat pulldown': 'lat-pulldown',
  'pull up': 'pull-ups',
  'neutral grip pull up': 'pull-ups',
  'assisted pull up': 'machine-assisted-pull-up',
  'chin up': 'chin-ups',

  'leg press': 'machine-leg-press',
  'leg extension': 'machine-leg-extension',
  'leg curl': 'lying-leg-curl',
  'lying leg curl': 'lying-leg-curl',
  'seated leg curl': 'seated-leg-curl',
  'walking lunge': 'lunge-walking',
  'reverse lunge': 'barbell-reverse-lunge',
  'hip thrust': 'barbell-hip-thrust',
  'glute bridge': 'glute-bridge',
  'good morning': 'good-mornings',
  'back extension': 'back-extension',
  hyperextension: 'back-extension',
  'reverse hyperextension': 'reverse-hyperextension',
  'adductor machine': 'machine-hip-adduction',
  'calf raise': 'standing-calf-raise-machine',
  'standing calf raise': 'standing-calf-raise-machine',
  'seated calf raise': 'seated-calf-raise',

  'biceps curl': 'barbell-curl',
  'barbell curl': 'barbell-curl',
  'dumbbell curl': 'dumbbell-curl',
  'hammer curl': 'dumbbell-hammer-curl',
  'triceps pushdown': 'cable-bar-pushdown',
  'skull crusher': 'barbell-skullcrusher',
  'overhead triceps extension': 'cable-rope-overhead-tricep-extension',
  'single arm triceps extension': 'single-arm-tricep-extension',

  plank: 'front-plank',
  'side plank': 'elbow-side-plank',
  'copenhagen plank': 'copenhagen-plank',
  'ab wheel': 'suspension-kneeling-rollout',
  'hanging leg raise': 'hanging-leg-raise',
  'hanging knee raise': 'hanging-knee-raises',
  'cable crunch': 'kneeling-cable-crunch',
  'decline sit up': 'decline-sit-up',
  'pallof press': 'pallof-press',
  'dead bug': 'dead-bug',
};

const KEYWORD_SLUG_FALLBACKS: ReadonlyArray<readonly [string, string]> = [
  ['squat', 'barbell-squat'],
  ['bench', 'barbell-bench-press'],
  ['deadlift', 'barbell-deadlift'],
  ['pulldown', 'lat-pulldown'],
  ['row', 'barbell-bent-over-row'],
  ['press', 'barbell-overhead-press'],
  ['curl', 'barbell-curl'],
  ['tricep', 'cable-bar-pushdown'],
  ['lunge', 'lunge-walking'],
  ['plank', 'front-plank'],
];

const LIFT_FAMILY_SLUG_MAP: Record<string, string> = {
  squat: 'barbell-squat',
  bench: 'barbell-bench-press',
  deadlift: 'barbell-deadlift',
  core: 'front-plank',
};

function createExerciseMedia(slug: string): ExerciseMedia {
  return {
    slug,
    posterUrl: `${MOVEKIT_CDN_BASE}/${slug}/poster-thumb.webp`,
    videoUrl: `${MOVEKIT_CDN_BASE}/${slug}/video.mp4`,
    sourceUrl: `${MOVEKIT_CDN_BASE}/${slug}`,
  };
}

export function getExerciseMedia(
  nameEn?: string | null,
  liftFamily?: string | null,
): ExerciseMedia | null {
  const normalizedName = nameEn ? normalizeExerciseName(nameEn) : '';

  if (normalizedName) {
    const exactSlug = EXACT_EXERCISE_SLUG_MAP[normalizedName];
    if (exactSlug) {
      return createExerciseMedia(exactSlug);
    }

    for (const [keyword, slug] of KEYWORD_SLUG_FALLBACKS) {
      if (normalizedName.includes(keyword)) {
        return createExerciseMedia(slug);
      }
    }
  }

  const normalizedFamily = liftFamily ? normalizeExerciseName(liftFamily) : '';
  if (normalizedFamily) {
    const familySlug = LIFT_FAMILY_SLUG_MAP[normalizedFamily];
    if (familySlug) {
      return createExerciseMedia(familySlug);
    }
  }

  return null;
}
