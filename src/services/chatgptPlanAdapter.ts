import type { ChatGPTPlanSyncRequest, ChatGPTSetRole } from './chatgptPlanSyncTypes';
import type { ImportedPlanData } from './importedPlanService';

const roleLabel: Record<ChatGPTSetRole, string> = { warmup: 'Warm-up', top_single: 'Top Single', top_set: 'Top Set', backoff: 'Back-off', volume: 'Volume', technique: 'Technique', speed: 'Speed', accessory: 'Accessory', amrap: 'AMRAP', deload: 'Deload' };
const phase = (name?: string, notes?: string): ImportedPlanData['weeks'][number]['phase'] => /deload/i.test(`${name ?? ''} ${notes ?? ''}`) ? 'deload' : 'accumulation';
const detail = (...parts: Array<string | undefined>): string | undefined => parts.filter((part) => part?.trim()).join(' · ') || undefined;

export const adaptChatGPTPlanToImportedPlan = (payload: ChatGPTPlanSyncRequest): ImportedPlanData => {
  const { plan } = payload;
  if (plan.durationWeeks !== plan.weeks.length || plan.weeks.length < 1) throw new Error('该计划格式不完整，未写入 IronBase。');
  return {
    name: plan.name, type: 'strength', description: plan.description,
    weeks: plan.weeks.map((week) => ({
      weekNumber: week.weekNumber, phase: phase(week.name, week.notes), focus: week.name, notes: week.notes,
      days: week.days.map((day) => ({
        dayNumber: day.dayNumber, title: day.name, mainFocus: day.notes,
        exercises: day.exercises.map((exercise) => {
          let nextSetNumber = 1;
          const sets = exercise.sets.flatMap((prescription) => Array.from({ length: prescription.sets }, () => ({
            setNumber: nextSetNumber++, setLabel: prescription.setLabel ?? roleLabel[prescription.setRole], targetReps: prescription.reps,
            targetLoad: prescription.weightKg, targetRpe: prescription.targetRpe, targetPercent: prescription.percentage,
            notes: detail(exercise.variation ? `Variation: ${exercise.variation}` : undefined, prescription.notes, prescription.restSeconds === undefined ? undefined : `Rest ${prescription.restSeconds}s`),
          })));
          return { exerciseNameEn: exercise.name, role: exercise.liftFamily ?? 'accessory', targetSets: sets.length, targetReps: sets[0]?.targetReps ?? 0, targetRpe: sets[0]?.targetRpe, targetPercent: sets[0]?.targetPercent, notes: detail(exercise.variation ? `Variation: ${exercise.variation}` : undefined, exercise.notes), sets };
        }),
      })),
    })),
  };
};
