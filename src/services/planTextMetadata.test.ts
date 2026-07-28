import { mergePlanTextMetadata } from './planTextMetadata';
import type { ImportedPlanData } from './importedPlanService';

const parsed: ImportedPlanData = {
  name: 'TEST', type: 'strength', description: 'AI description', weeks: [{
    weekNumber: 1, phase: 'accumulation', focus: 'AI focus', days: [{
      dayNumber: 1, title: 'AI day', exercises: [
        { exerciseNameEn: 'Squat', role: 'competition', targetSets: 1, targetReps: 1, sets: [{ setNumber: 1, setLabel: 'Top Single', targetReps: 1 }] },
        { exerciseNameEn: 'Squat', role: 'competition', targetSets: 1, targetReps: 3, sets: [{ setNumber: 1, setLabel: 'Top Set', targetReps: 3 }] },
        { exerciseNameEn: 'Squat', role: 'competition', targetSets: 1, targetReps: 5, sets: [{ setNumber: 1, setLabel: 'Back-off', targetReps: 5 }] },
      ],
    }],
  }],
};

describe('raw planText metadata merge', () => {
  it('restores explicit plan, week, day, exercise, and set metadata after AI omits it', () => {
    const result = mergePlanTextMetadata(parsed, [
      'Plan Notes: TEST plan note',
      'Week 1 | notes: TEST week note',
      'Day 1 | notes: TEST day note',
      'Exercise: Squat | variation: TEST paused | notes: TEST exercise note',
      'Set: Top Single | rpe: 8 | percentage: 88 | weightKg: 180 | restSeconds: 240 | notes: TEST single note',
      'Set: Top Set | rpe: 7.5 | percentage: 78 | weightKg: 155 | restSeconds: 180 | notes: TEST top set note',
      'Set: Back-off | rpe: 7 | percentage: 70 | weightKg: 140 | restSeconds: 150 | notes: TEST back-off note',
    ].join('\n'));

    expect(result).toMatchObject({ description: 'TEST plan note', weeks: [{ notes: 'TEST week note', days: [{ notes: 'TEST day note' }] }] });
    expect(result.weeks[0].days[0].exercises).toEqual(expect.arrayContaining([
      expect.objectContaining({ variation: 'TEST paused', notes: 'TEST exercise note', sets: [expect.objectContaining({ setLabel: 'Top Single', targetRpe: 8, targetPercent: 88, targetLoad: 180, restSeconds: 240, notes: 'TEST single note' })] }),
      expect.objectContaining({ variation: 'TEST paused', sets: [expect.objectContaining({ setLabel: 'Top Set', targetPercent: 78, targetLoad: 155, restSeconds: 180 })] }),
      expect.objectContaining({ variation: 'TEST paused', sets: [expect.objectContaining({ setLabel: 'Back-off', targetPercent: 70, targetLoad: 140, restSeconds: 150 })] }),
    ]));
  });

  it('fails closed when the AI response loses an explicit exercise or set anchor', () => {
    expect(() => mergePlanTextMetadata(parsed, [
      'Week 1',
      'Day 1',
      'Exercise: Bench | variation: TEST paused',
      'Set: Top Single | percentage: 88',
    ].join('\n'))).toThrow('未保留原始动作锚点');
  });

  it('fails closed when the AI response loses an explicitly annotated week or day', () => {
    expect(() => mergePlanTextMetadata(parsed, [
      'Week 2 | notes: TEST missing week note',
      'Day 1 | notes: TEST missing day note',
    ].join('\n'))).toThrow('未保留原始 Week 2');
  });

  it('uses the sole parsed set only when a one-set exercise loses its label', () => {
    const oneSetPlan: ImportedPlanData = {
      ...parsed,
      weeks: [{ ...parsed.weeks[0], days: [{ ...parsed.weeks[0].days[0], exercises: [
        { exerciseNameEn: 'Squat', role: 'competition', targetSets: 1, targetReps: 1, sets: [{ setNumber: 1, targetReps: 1 }] },
      ] }] }],
    };

    const result = mergePlanTextMetadata(oneSetPlan, [
      'Week 1',
      'Day 1',
      'Exercise: Squat | variation: TEST paused',
      'Set: Top Single | percentage: 88 | weightKg: 180 | restSeconds: 240 | notes: TEST single note',
    ].join('\n'));

    expect(result.weeks[0].days[0].exercises[0].sets[0]).toMatchObject({ targetPercent: 88, targetLoad: 180, restSeconds: 240, notes: 'TEST single note' });
  });
});
