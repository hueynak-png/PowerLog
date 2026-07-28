import { describe, expect, it } from '@jest/globals';

import { adaptChatGPTPlanToImportedPlan, assertParsedPlanMatchesInboxDuration } from './chatgptPlanAdapter';
import type { ChatGPTPlanSyncRequest } from './chatgptPlanSyncTypes';

const payload: ChatGPTPlanSyncRequest = {
  schemaVersion: 1, source: 'chatgpt_project', sourcePlanId: 'project-42',
  plan: {
    name: 'Five Week Strength', description: 'Full import fixture', durationWeeks: 5,
    weeks: [1, 2, 3, 4, 5].map((weekNumber) => ({
      weekNumber, name: weekNumber === 5 ? 'Deload' : `Week ${weekNumber}`, notes: `Week ${weekNumber} note`,
      days: [1, 2, 3, 4].map((dayNumber) => ({
        dayNumber, name: `Day ${dayNumber}`, notes: `Day ${dayNumber} note`,
        exercises: [{
          name: dayNumber === 1 ? 'Back Squat' : 'Bench Press', liftFamily: dayNumber === 1 ? 'squat' : 'bench', variation: 'Paused', notes: 'Keep technique strict',
          sets: [
            { setRole: 'top_single', sets: 1, reps: 1, targetRpe: 8, percentage: 90, weightKg: 180, notes: 'No grind' },
            { setRole: 'backoff', sets: 3, reps: 3, targetRpe: 7, percentage: 82.5, restSeconds: 180 },
          ],
        }],
      })),
    })),
  },
};

describe('adaptChatGPTPlanToImportedPlan', () => {
  it('preserves every week, day, prescription and deload marker', () => {
    const result = adaptChatGPTPlanToImportedPlan(payload);

    expect(result.weeks).toHaveLength(5);
    expect(result.weeks.flatMap((week) => week.days)).toHaveLength(20);
    expect(result.weeks[4].phase).toBe('deload');
    const sets = result.weeks[0].days[0].exercises[0].sets;
    expect(sets).toHaveLength(4);
    expect(sets.map((set) => set.setNumber)).toEqual([1, 2, 3, 4]);
    expect(sets[0]).toMatchObject({ setLabel: 'Top Single', targetReps: 1, targetRpe: 8, targetPercent: 90, targetLoad: 180 });
    expect(result.weeks[0].notes).toBe('Week 1 note');
    expect(result.weeks[0].days[0].notes).toBe('Day 1 note');
    expect(result.weeks[0].days[0].exercises[0]).toMatchObject({ variation: 'Paused', notes: 'Keep technique strict' });
    expect(sets[0].notes).toBe('No grind');
    expect(sets[1]).toMatchObject({ setLabel: 'Back-off', targetReps: 3, targetRpe: 7, targetPercent: 82.5 });
    expect(sets[1]).toMatchObject({ restSeconds: 180 });
  });

  it('rejects a duration that does not match all supplied weeks', () => {
    expect(() => adaptChatGPTPlanToImportedPlan({ ...payload, plan: { ...payload.plan, durationWeeks: 4 } })).toThrow('格式不完整');
  });

  it('blocks an AI parse that does not return every expected week before any save or acknowledgement', () => {
    const imported = adaptChatGPTPlanToImportedPlan(payload);
    expect(() => assertParsedPlanMatchesInboxDuration({ ...imported, weeks: imported.weeks.slice(0, 4) }, 5)).toThrow('预期 5 周，实际 4 周');
    expect(() => assertParsedPlanMatchesInboxDuration(imported, 5)).not.toThrow();
  });
});
