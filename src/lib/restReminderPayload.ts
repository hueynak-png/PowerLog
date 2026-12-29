import type { Exercise, WorkoutSet } from '@/src/domain/types';

/**
 * `src/domain/types.ts` does not currently export a combined "exercise with
 * sets" interface (there is only the flat `WorkoutExercise` / `WorkoutSet`
 * pair), so the composite shape consumed here is declared locally and kept
 * structurally compatible with the domain types. It is read-only metadata for
 * building rest-timer payloads, never a persisted record.
 */
export interface WorkoutExerciseWithSets {
  id: string;
  exercise: Exercise;
  sets: WorkoutSet[];
}

export interface RestTimerReminderMeta {
  title: string;
  body: string;
  url: string;
  sessionId?: string;
  nextSetSummary: string;
}

export interface BuildRestReminderInput {
  exercises: Array<{
    id: string;
    exercise: { nameEn: string; nameZh?: string | null };
    sets: Array<{
      id: string;
      setNumber: number;
      plannedWeight?: number | null;
      plannedReps?: number | null;
      plannedRepRange?: string | null;
      plannedRpe?: number | null;
      plannedPercent?: number | null;
      setLabel?: string | null;
      isWarmup?: boolean;
      completed: boolean;
    }>;
  }>;
  nextTarget: { setId: string; exerciseId: string } | null;
  sessionId?: string | null;
  locale?: string;
}

type ReminderExercise = BuildRestReminderInput['exercises'][number];
type ReminderSet = ReminderExercise['sets'][number];

const MAX_BODY_LENGTH = 180;

const truncate = (text: string, maxLength: number): string =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength - 1).trimEnd()}…`;

const wrapLabel = (label: string): string => (/^\(.*\)$/.test(label) ? label : `(${label})`);

/**
 * Formats a load for display, stripping any trailing zero decimals:
 * 80 -> "80kg", 82.5 -> "82.5kg".
 */
export const formatWeightKg = (weight: number): string => {
  if (!Number.isFinite(weight)) {
    return '0kg';
  }
  // Round to two decimals so float noise does not leak, then let String() drop
  // trailing zeros (80 stays "80", 82.5 stays "82.5").
  const rounded = Math.round(weight * 100) / 100;
  return `${rounded}kg`;
};

const buildPrescription = (set: ReminderSet, isZh: boolean): string | null => {
  const weight =
    set.plannedWeight != null && set.plannedWeight > 0 ? formatWeightKg(set.plannedWeight) : null;

  let reps: string | null = null;
  if (set.plannedReps != null && set.plannedReps > 0) {
    reps = isZh ? `${set.plannedReps}次` : `${set.plannedReps} reps`;
  } else {
    const range = set.plannedRepRange?.trim();
    if (range) {
      reps = isZh ? `${range}次` : `${range} reps`;
    }
  }

  let load: string | null = null;
  if (weight && reps) {
    load = `${weight} × ${reps}`;
  } else {
    load = weight ?? reps;
  }

  let intensity: string | null = null;
  if (set.plannedRpe != null && set.plannedRpe > 0) {
    intensity = `@ RPE ${set.plannedRpe}`;
  } else if (set.plannedPercent != null && set.plannedPercent > 0) {
    intensity = `@ ${set.plannedPercent}% 1RM`;
  }

  const label = set.setLabel?.trim();
  let tag: string | null = null;
  if (set.isWarmup) {
    tag = isZh ? '(热身)' : '(Warm-up)';
  } else if (label) {
    tag = wrapLabel(label);
  }

  const segments = [tag, load, intensity].filter((segment): segment is string => Boolean(segment));

  return segments.length > 0 ? segments.join(' ') : null;
};

const findTarget = (
  exercises: ReminderExercise[],
  target: { setId: string; exerciseId: string },
): { exercise: ReminderExercise; set: ReminderSet } | null => {
  const exercise = exercises.find((item) => item.id === target.exerciseId);
  if (!exercise) {
    return null;
  }
  const set = exercise.sets.find((item) => item.id === target.setId);
  if (!set) {
    return null;
  }
  return { exercise, set };
};

export const buildRestReminderPayload = (input: BuildRestReminderInput): RestTimerReminderMeta => {
  const isZh = !input.locale || input.locale.toLowerCase().startsWith('zh');
  const sessionId = input.sessionId ?? undefined;
  const url = sessionId ? `/workout/${sessionId}` : '/workout';

  const target = input.nextTarget ? findTarget(input.exercises, input.nextTarget) : null;

  if (!target) {
    const title = isZh ? '本组休息结束' : 'Rest Done';
    const body = isZh
      ? '所有计划组已完成，准备收尾或自由加组。'
      : 'All planned sets are complete — ready to wrap up or add a bonus set.';
    const nextSetSummary = isZh ? '所有计划组已完成' : 'All planned sets complete';

    return sessionId
      ? { title, body, url, sessionId, nextSetSummary }
      : { title, body, url, nextSetSummary };
  }

  const { exercise, set } = target;
  const exerciseName = isZh
    ? exercise.exercise.nameZh?.trim() || exercise.exercise.nameEn
    : exercise.exercise.nameEn;

  const setNumber = set.setNumber;
  const totalSets = exercise.sets.length;
  const prescription = buildPrescription(set, isZh);

  const title = isZh
    ? `休息结束 · 第 ${setNumber}/${totalSets} 组`
    : `Rest Done · Set ${setNumber}/${totalSets}`;

  const emptyBody = isZh ? `下一组：${exerciseName}` : `Next up: ${exerciseName}`;
  const body = truncate(
    prescription ? `${exerciseName} · ${prescription}` : emptyBody,
    MAX_BODY_LENGTH,
  );

  const progressLabel = isZh ? `第${setNumber}/${totalSets}组` : `Set ${setNumber}/${totalSets}`;
  const prefix = isZh ? '下一组：' : 'Next: ';
  const nextSetSummary = `${prefix}${exerciseName} ${progressLabel}${
    prescription ? ` · ${prescription}` : ''
  }`;

  return sessionId
    ? { title, body, url, sessionId, nextSetSummary }
    : { title, body, url, nextSetSummary };
};
