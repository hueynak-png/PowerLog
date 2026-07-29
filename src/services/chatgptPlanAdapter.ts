import type { ChatGPTPlanSyncRequest, ChatGPTSetRole } from './chatgptPlanSyncTypes';
import type { ImportedPlanData } from './importedPlanService';
import { assertCompleteImportedPlan } from './importedPlanService';

export const chatGPTSetRoleLabel: Record<ChatGPTSetRole, string> = { warmup: 'Warm-up', top_single: 'Top Single', top_set: 'Top Set', backoff: 'Back-off', volume: 'Volume', technique: 'Technique', speed: 'Speed', accessory: 'Accessory', amrap: 'AMRAP', deload: 'Deload' };

const normalizedSetRole = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Resolves display labels and transport values to the one supported set-role vocabulary. */
export const canonicalChatGPTSetRole = (value?: string): ChatGPTSetRole | undefined => {
  if (!value?.trim()) return undefined;
  const normalized = normalizedSetRole(value);
  return (Object.keys(chatGPTSetRoleLabel) as ChatGPTSetRole[])
    .find((role) => normalizedSetRole(role) === normalized || normalizedSetRole(chatGPTSetRoleLabel[role]) === normalized);
};
const phase = (name?: string, notes?: string): ImportedPlanData['weeks'][number]['phase'] => /deload/i.test(`${name ?? ''} ${notes ?? ''}`) ? 'deload' : 'accumulation';

export const adaptChatGPTPlanToImportedPlan = (payload: ChatGPTPlanSyncRequest): ImportedPlanData => {
  const { plan } = payload;
  if (plan.durationWeeks !== plan.weeks.length || plan.weeks.length < 1) throw new Error('该计划格式不完整，未写入 IronBase。');
  return {
    name: plan.name, type: 'strength', description: plan.description,
    weeks: plan.weeks.map((week) => ({
      weekNumber: week.weekNumber, phase: phase(week.name, week.notes), focus: week.name, notes: week.notes,
      days: week.days.map((day) => ({
        dayNumber: day.dayNumber, title: day.name, notes: day.notes,
        exercises: day.exercises.map((exercise) => {
          let nextSetNumber = 1;
          const sets = exercise.sets.flatMap((prescription) => Array.from({ length: prescription.sets }, () => ({
            setNumber: nextSetNumber++, setLabel: prescription.setLabel ?? chatGPTSetRoleLabel[prescription.setRole], targetReps: prescription.reps,
            targetLoad: prescription.weightKg, targetRpe: prescription.targetRpe, targetPercent: prescription.percentage,
            restSeconds: prescription.restSeconds, notes: prescription.notes,
          })));
          return { exerciseNameEn: exercise.name, variation: exercise.variation, role: exercise.liftFamily ?? 'accessory', targetSets: sets.length, targetReps: sets[0]?.targetReps ?? 0, targetRpe: sets[0]?.targetRpe, targetPercent: sets[0]?.targetPercent, notes: exercise.notes, sets };
        }),
      })),
    })),
  };
};

export const assertParsedPlanMatchesInboxDuration = (data: ImportedPlanData, expectedDurationWeeks: number): void => {
  assertCompleteImportedPlan(data);
  if (data.weeks.length !== expectedDurationWeeks) {
    throw new Error(`AI 解析结果不完整：预期 ${expectedDurationWeeks} 周，实际 ${data.weeks.length} 周。未写入 IronBase。`);
  }
};
