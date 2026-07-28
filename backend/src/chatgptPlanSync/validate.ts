import type {
  ChatGPTPlanSyncRequest,
  ChatGPTSetRole,
  ChatGPTTrainingWeek,
} from '../../../src/services/chatgptPlanSyncTypes';
import type { ChatGPTPlanUploadBeginRequest } from './stagingContract';

export interface PlanValidationError {
  code: 'INVALID_PLAN';
  message: string;
  path: string;
}

export class InvalidPlanError extends Error {
  readonly code = 'INVALID_PLAN' as const;

  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }

  toResponse(): PlanValidationError {
    return { code: this.code, message: this.message, path: this.path };
  }
}

const SET_ROLES = new Set<ChatGPTSetRole>([
  'warmup', 'top_single', 'top_set', 'backoff', 'volume',
  'technique', 'speed', 'accessory', 'amrap', 'deload',
]);
const LIFT_FAMILIES = new Set([
  'squat', 'bench', 'deadlift', 'upper', 'lower', 'accessory', 'other',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requireString = (value: unknown, path: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InvalidPlanError(path, `${path} must be a non-empty string`);
  }
  return value;
};

const optionalString = (value: unknown, path: string): void => {
  if (value !== undefined && typeof value !== 'string') {
    throw new InvalidPlanError(path, `${path} must be a string`);
  }
};

const requireIntegerInRange = (
  value: unknown,
  path: string,
  min: number,
  max: number,
): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new InvalidPlanError(path, `${path} must be an integer between ${min} and ${max}`);
  }
  return value;
};

const optionalNumberInRange = (
  value: unknown,
  path: string,
  min: number,
  max: number,
): void => {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)) {
    throw new InvalidPlanError(path, `${path} must be a number between ${min} and ${max}`);
  }
};

const requireArray = (value: unknown, path: string, maxItems?: number): unknown[] => {
  if (!Array.isArray(value) || value.length === 0) {
    throw new InvalidPlanError(path, `${path} must contain at least one item`);
  }
  if (maxItems !== undefined && value.length > maxItems) {
    throw new InvalidPlanError(path, `${path} must contain at most ${maxItems} items`);
  }
  return value;
};

const requireObject = (value: unknown, path: string): Record<string, unknown> => {
  if (!isRecord(value)) throw new InvalidPlanError(path, `${path} must be an object`);
  return value;
};

export const validateChatGPTTrainingWeekAtPath = (input: unknown, weekPath: string): ChatGPTTrainingWeek => {
  const week = requireObject(input, weekPath);
  const weekNumber = requireIntegerInRange(week.weekNumber, `${weekPath}.weekNumber`, 1, Number.MAX_SAFE_INTEGER);
  optionalString(week.name, `${weekPath}.name`);
  optionalString(week.notes, `${weekPath}.notes`);

  const days = requireArray(week.days, `${weekPath}.days`);
  const dayNumbers = new Set<number>();
  days.forEach((dayValue, dayIndex) => {
    const dayPath = `${weekPath}.days[${dayIndex}]`;
    const day = requireObject(dayValue, dayPath);
    const dayNumber = requireIntegerInRange(day.dayNumber, `${dayPath}.dayNumber`, 1, Number.MAX_SAFE_INTEGER);
    if (dayNumbers.has(dayNumber)) {
      throw new InvalidPlanError(`${dayPath}.dayNumber`, 'dayNumber must not be duplicated within a week');
    }
    dayNumbers.add(dayNumber);
    requireString(day.name, `${dayPath}.name`);
    optionalString(day.notes, `${dayPath}.notes`);

    const exercises = requireArray(day.exercises, `${dayPath}.exercises`);
    exercises.forEach((exerciseValue, exerciseIndex) => {
      const exercisePath = `${dayPath}.exercises[${exerciseIndex}]`;
      const exercise = requireObject(exerciseValue, exercisePath);
      requireString(exercise.name, `${exercisePath}.name`);
      if (exercise.liftFamily !== undefined && (typeof exercise.liftFamily !== 'string' || !LIFT_FAMILIES.has(exercise.liftFamily))) {
        throw new InvalidPlanError(`${exercisePath}.liftFamily`, 'liftFamily is not supported');
      }
      optionalString(exercise.variation, `${exercisePath}.variation`);
      optionalString(exercise.notes, `${exercisePath}.notes`);

      const prescriptions = requireArray(exercise.sets, `${exercisePath}.sets`);
      prescriptions.forEach((setValue, setIndex) => {
        const setPath = `${exercisePath}.sets[${setIndex}]`;
        const prescription = requireObject(setValue, setPath);
        if (typeof prescription.setRole !== 'string' || !SET_ROLES.has(prescription.setRole as ChatGPTSetRole)) {
          throw new InvalidPlanError(`${setPath}.setRole`, 'setRole is not supported');
        }
        optionalString(prescription.setLabel, `${setPath}.setLabel`);
        requireIntegerInRange(prescription.sets, `${setPath}.sets`, 1, 20);
        requireIntegerInRange(prescription.reps, `${setPath}.reps`, 1, 100);
        optionalNumberInRange(prescription.targetRpe, `${setPath}.targetRpe`, 1, 10);
        optionalNumberInRange(prescription.percentage, `${setPath}.percentage`, 0, 100);
        optionalNumberInRange(prescription.weightKg, `${setPath}.weightKg`, 0, Number.MAX_SAFE_INTEGER);
        optionalNumberInRange(prescription.restSeconds, `${setPath}.restSeconds`, 0, Number.MAX_SAFE_INTEGER);
        optionalString(prescription.notes, `${setPath}.notes`);
      });
    });
  });
  return { ...week, weekNumber } as unknown as ChatGPTTrainingWeek;
};

export const validateChatGPTTrainingWeek = (input: unknown): ChatGPTTrainingWeek =>
  validateChatGPTTrainingWeekAtPath(input, 'week');

export const validateChatGPTPlanUploadBeginRequest = (input: unknown): ChatGPTPlanUploadBeginRequest => {
  const request = requireObject(input, 'request');
  if (request.schemaVersion !== 1) throw new InvalidPlanError('schemaVersion', 'schemaVersion must equal 1');
  if (request.source !== 'chatgpt_project') throw new InvalidPlanError('source', 'source must equal chatgpt_project');
  requireString(request.sourcePlanId, 'sourcePlanId');
  const idempotencyKey = requireString(request.idempotencyKey, 'idempotencyKey');
  if (idempotencyKey.length > 512) {
    throw new InvalidPlanError('idempotencyKey', 'idempotencyKey must be at most 512 characters');
  }
  const plan = requireObject(request.plan, 'plan');
  requireString(plan.name, 'plan.name');
  optionalString(plan.description, 'plan.description');
  requireIntegerInRange(plan.durationWeeks, 'plan.durationWeeks', 1, 52);
  if (plan.weeks !== undefined) {
    throw new InvalidPlanError('plan.weeks', 'plan.weeks must be uploaded one week at a time');
  }
  return request as unknown as ChatGPTPlanUploadBeginRequest;
};

/**
 * Validates in place and returns the original payload so the inbox retains
 * every validated week and future non-breaking optional fields verbatim.
 */
export const validateChatGPTPlanSyncRequest = (input: unknown): ChatGPTPlanSyncRequest => {
  const request = requireObject(input, 'request');
  if (request.schemaVersion !== 1) {
    throw new InvalidPlanError('schemaVersion', 'schemaVersion must equal 1');
  }
  if (request.source !== 'chatgpt_project') {
    throw new InvalidPlanError('source', 'source must equal chatgpt_project');
  }
  requireString(request.sourcePlanId, 'sourcePlanId');

  const plan = requireObject(request.plan, 'plan');
  requireString(plan.name, 'plan.name');
  optionalString(plan.description, 'plan.description');
  requireIntegerInRange(plan.durationWeeks, 'plan.durationWeeks', 1, 52);
  const weeks = requireArray(plan.weeks, 'plan.weeks', 52);
  if (plan.durationWeeks !== weeks.length) {
    throw new InvalidPlanError('plan.durationWeeks', 'durationWeeks must equal weeks.length');
  }

  const weekNumbers = new Set<number>();
  weeks.forEach((weekValue, weekIndex) => {
    const weekPath = `plan.weeks[${weekIndex}]`;
    const week = validateChatGPTTrainingWeekAtPath(weekValue, weekPath);
    const weekNumber = week.weekNumber;
    if (weekNumbers.has(weekNumber)) {
      throw new InvalidPlanError(`${weekPath}.weekNumber`, 'weekNumber must not be duplicated');
    }
    weekNumbers.add(weekNumber);
  });

  return request as unknown as ChatGPTPlanSyncRequest;
};
