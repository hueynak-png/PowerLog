import { mergePlanTextMetadata } from './planTextMetadata';
import type { ImportedPlanData, ImportedPlanSet } from './importedPlanService';

const importedPlan = (sets: ImportedPlanSet[], dayTwoSets?: ImportedPlanSet[]): ImportedPlanData => ({
  name: 'TEST', type: 'strength', description: 'AI description', weeks: [{
    weekNumber: 1, phase: 'accumulation', focus: 'AI focus', days: [
      { dayNumber: 1, title: 'AI day 1', exercises: [{ exerciseNameEn: 'TEST Squat Pattern', role: 'competition', targetSets: sets.length, targetReps: sets[0]?.targetReps ?? 0, sets }] },
      ...(dayTwoSets ? [{ dayNumber: 2, title: 'AI day 2', exercises: [{ exerciseNameEn: 'TEST Squat Pattern', role: 'competition', targetSets: dayTwoSets.length, targetReps: dayTwoSets[0]?.targetReps ?? 0, sets: dayTwoSets }] }] : []),
    ],
  }],
});

const set = (setNumber: number, targetReps: number, setLabel?: string): ImportedPlanSet => ({ setNumber, targetReps, ...(setLabel ? { setLabel } : {}) });

const metadataPlanText = (setLines: string[], day = 1) => [
  'Plan Notes: TEST plan note',
  'Week 1 | notes: TEST week note',
  `Day ${day} | notes: TEST day note ${day}`,
  'Exercise: TEST Squat Pattern | variation: TEST paused | notes: TEST exercise note',
  ...setLines,
].join('\n');

describe('raw planText metadata merge', () => {
  it('matches canonical Top Single and Back-off aliases before structural matching', () => {
    const result = mergePlanTextMetadata(importedPlan([
      set(1, 1, 'top_single'), set(2, 5, 'backoff'),
    ]), metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1 | percentage: 88',
      'Set: Back-off | sets: 1 | reps: 5 | percentage: 70',
    ]));

    expect(result.weeks[0].days[0].exercises[0].sets).toEqual(expect.arrayContaining([
      expect.objectContaining({ setLabel: 'Top Single', targetReps: 1, targetPercent: 88 }),
      expect.objectContaining({ setLabel: 'Back-off', targetReps: 5, targetPercent: 70 }),
    ]));
  });

  it('recovers missing AI set labels using unique in-exercise structure', () => {
    const result = mergePlanTextMetadata(importedPlan([
      set(1, 1), set(2, 5), set(3, 5), set(4, 5), set(5, 5),
    ]), metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1 | rpe: 8 | percentage: 88 | weightKg: 180 | restSeconds: 240 | notes: TEST top single note',
      'Set: Back-off | sets: 4 | reps: 5 | rpe: 7 | percentage: 70 | weightKg: 140 | restSeconds: 150 | notes: TEST back-off note',
    ]));

    const sets = result.weeks[0].days[0].exercises[0].sets;
    expect(sets[0]).toMatchObject({ setLabel: 'Top Single', targetReps: 1, targetRpe: 8, targetPercent: 88, targetLoad: 180, restSeconds: 240, notes: 'TEST top single note' });
    expect(sets.slice(1)).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ setLabel: 'Back-off', targetReps: 5, targetRpe: 7, targetPercent: 70, targetLoad: 140, restSeconds: 150, notes: 'TEST back-off note' })));
    expect(result.weeks[0].days[0].exercises[0]).toMatchObject({ variation: 'TEST paused', notes: 'TEST exercise note' });
  });

  it('restores a multi-set exercise in its safe source order after canonical matching', () => {
    const result = mergePlanTextMetadata(importedPlan([
      set(1, 1), set(2, 3), set(3, 3), set(4, 3), set(5, 5), set(6, 5),
    ]), metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1 | percentage: 90',
      'Set: Top Set | sets: 3 | reps: 3 | percentage: 82',
      'Set: Back-off | sets: 2 | reps: 5 | percentage: 72',
    ]));

    expect(result.weeks[0].days[0].exercises[0].sets.map((item) => item.setLabel)).toEqual([
      'Top Single', 'Top Set', 'Top Set', 'Top Set', 'Back-off', 'Back-off',
    ]);
  });

  it('prefers explicit role labels when sets/reps are otherwise identical', () => {
    const result = mergePlanTextMetadata(importedPlan([
      set(1, 5, 'top_set'), set(2, 5, 'backoff'),
    ]), metadataPlanText([
      'Set: Top Set | sets: 1 | reps: 5 | percentage: 80 | notes: TEST top note',
      'Set: Back-off | sets: 1 | reps: 5 | percentage: 70 | notes: TEST back-off note',
    ]));

    expect(result.weeks[0].days[0].exercises[0].sets).toEqual([
      expect.objectContaining({ setLabel: 'Top Set', targetPercent: 80, notes: 'TEST top note' }),
      expect.objectContaining({ setLabel: 'Back-off', targetPercent: 70, notes: 'TEST back-off note' }),
    ]);
  });

  it('fails closed when unlabeled multi-set matching is ambiguous', () => {
    expect(() => mergePlanTextMetadata(importedPlan([
      set(1, 5), set(2, 5),
    ]), metadataPlanText([
      'Set: Top Set | sets: 1 | reps: 5 | percentage: 80',
      'Set: Back-off | sets: 1 | reps: 5 | percentage: 70',
    ]))).toThrow('缺少唯一的 sets/reps 结构匹配');
  });

  it('fails closed when the AI set count differs from the raw planText', () => {
    expect(() => mergePlanTextMetadata(importedPlan([set(1, 1)]), metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1',
      'Set: Back-off | sets: 1 | reps: 5',
    ]))).toThrow('组数量不一致');
  });

  it('fails closed when both source order and set structure conflict', () => {
    expect(() => mergePlanTextMetadata(importedPlan([
      set(1, 5), set(2, 4),
    ]), metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1',
      'Set: Back-off | sets: 1 | reps: 5',
    ]))).toThrow('顺序匹配存在歧义或冲突');
  });

  it('never crosses a same-name exercise into another day', () => {
    const result = mergePlanTextMetadata(importedPlan([set(1, 1)], [set(1, 5)]), metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1 | percentage: 88',
    ]));

    expect(result.weeks[0].days[0].exercises[0].sets[0]).toMatchObject({ setLabel: 'Top Single', targetPercent: 88 });
    expect(result.weeks[0].days[1].exercises[0].sets[0]).toMatchObject({ targetReps: 5 });
    expect(result.weeks[0].days[1].exercises[0].sets[0]).not.toHaveProperty('setLabel');
  });

  it('recovers the GPT Builder Week 1 Day 1 TEST Squat Pattern Top Single fixture with metadata', () => {
    const result = mergePlanTextMetadata(importedPlan([
      set(1, 1), set(2, 5), set(3, 5), set(4, 5), set(5, 5),
    ]), metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1 | rpe: 8 | percentage: 88 | weightKg: 180 | restSeconds: 240 | notes: TEST builder top single note',
      'Set: Back-off | sets: 4 | reps: 5 | rpe: 7 | percentage: 70 | weightKg: 140 | restSeconds: 150 | notes: TEST builder back-off note',
    ]));

    const exercise = result.weeks[0].days[0].exercises[0];
    expect(exercise).toMatchObject({ variation: 'TEST paused', notes: 'TEST exercise note' });
    expect(exercise.sets[0]).toMatchObject({ setLabel: 'Top Single', targetPercent: 88, targetLoad: 180, restSeconds: 240, notes: 'TEST builder top single note' });
    expect(exercise.sets.slice(1)).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ setLabel: 'Back-off', targetPercent: 70, targetLoad: 140, restSeconds: 150, notes: 'TEST builder back-off note' })));
  });

  it('collapses same-name AI prescription entries only within the matched exercise', () => {
    const splitPlan = importedPlan([set(1, 1)]);
    splitPlan.weeks[0].days[0].exercises.push({ exerciseNameEn: 'TEST Squat Pattern', role: 'competition', targetSets: 1, targetReps: 5, sets: [set(2, 5)] });

    const result = mergePlanTextMetadata(splitPlan, metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1',
      'Set: Back-off | sets: 1 | reps: 5',
    ]));

    expect(result.weeks[0].days[0].exercises).toEqual([
      expect.objectContaining({ exerciseNameEn: 'TEST Squat Pattern', sets: [
        expect.objectContaining({ setLabel: 'Top Single', targetReps: 1 }),
        expect.objectContaining({ setLabel: 'Back-off', targetReps: 5 }),
      ] }),
    ]);
  });

  it('collapses only canonical set-role suffixes appended to the source exercise anchor', () => {
    const splitPlan = importedPlan([set(1, 1)]);
    splitPlan.weeks[0].days[0].exercises[0].exerciseNameEn = 'TEST Squat Pattern - Top Single';
    splitPlan.weeks[0].days[0].exercises.push({ exerciseNameEn: 'TEST Squat Pattern - Back-off', role: 'competition', targetSets: 1, targetReps: 5, sets: [set(2, 5)] });

    const result = mergePlanTextMetadata(splitPlan, metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1',
      'Set: Back-off | sets: 1 | reps: 5',
    ]));

    expect(result.weeks[0].days[0].exercises).toEqual([
      expect.objectContaining({ sets: [
        expect.objectContaining({ setLabel: 'Top Single', targetReps: 1 }),
        expect.objectContaining({ setLabel: 'Back-off', targetReps: 5 }),
      ] }),
    ]);
  });

  it('rejects a non-role suffix when structural matching is not unique', () => {
    const mismatchedPlan = importedPlan([set(1, 1)]);
    mismatchedPlan.weeks[0].days[0].exercises[0].exerciseNameEn = 'TEST Squat Pattern Variation';
    mismatchedPlan.weeks[0].days[0].exercises.push({ exerciseNameEn: 'Other Exercise', role: 'variation', targetSets: 1, targetReps: 1, sets: [set(2, 1)] });

    expect(() => mergePlanTextMetadata(mismatchedPlan, metadataPlanText([
      'Set: Top Single | sets: 1 | reps: 1',
    ]))).toThrow('AI 解析未保留原始动作锚点');
  });

  it('recovers a uniquely matching local exercise structure when AI rewrites the exercise name', () => {
    const splitPlan = importedPlan([set(1, 1)]);
    splitPlan.weeks[0].days[0].exercises[0].exerciseNameEn = 'Squat';
    splitPlan.weeks[0].days[0].exercises.push(
      { exerciseNameEn: 'Squat', role: 'variation', targetSets: 3, targetReps: 3, sets: [set(2, 3), set(3, 3), set(4, 3)] },
      { exerciseNameEn: 'Squat', role: 'variation', targetSets: 2, targetReps: 5, sets: [set(5, 5), set(6, 5)] },
    );

    const result = mergePlanTextMetadata(splitPlan, metadataPlanText([
      'Set: Top Single | sets=1 | reps=1 | percentage: 88',
      'Set: Top Set | sets=3 | reps=3 | percentage: 78',
      'Set: Back-off | sets=2 | reps=5 | percentage: 70',
    ]));

    expect(result.weeks[0].days[0].exercises).toEqual([
      expect.objectContaining({ exerciseNameEn: 'TEST Squat Pattern', sets: [
        expect.objectContaining({ setLabel: 'Top Single', targetPercent: 88 }),
        expect.objectContaining({ setLabel: 'Top Set', targetPercent: 78 }),
        expect.objectContaining({ setLabel: 'Top Set', targetPercent: 78 }),
        expect.objectContaining({ setLabel: 'Top Set', targetPercent: 78 }),
        expect.objectContaining({ setLabel: 'Back-off', targetPercent: 70 }),
        expect.objectContaining({ setLabel: 'Back-off', targetPercent: 70 }),
      ] }),
    ]);
  });

  it('rejects structurally identical raw exercises instead of crossing exercise anchors', () => {
    const duplicateSignaturePlan = [
      metadataPlanText(['Set: Top Single | sets=1 | reps=1']),
      'Exercise: TEST Bench Pattern',
      'Set: Top Single | sets=1 | reps=1',
    ].join('\n');
    const parsed = importedPlan([set(1, 1)]);
    parsed.weeks[0].days[0].exercises[0].exerciseNameEn = 'Squat';

    expect(() => mergePlanTextMetadata(parsed, duplicateSignaturePlan)).toThrow('AI 解析未保留原始动作锚点');
  });

  it('recovers legacy equals-delimited set signatures from split AI prescriptions', () => {
    const splitPlan = importedPlan([set(1, 1)]);
    splitPlan.weeks[0].days[0].exercises.push(
      { exerciseNameEn: 'TEST Squat Pattern', role: 'competition', targetSets: 3, targetReps: 3, sets: [set(2, 3), set(3, 3), set(4, 3)] },
      { exerciseNameEn: 'TEST Squat Pattern', role: 'competition', targetSets: 2, targetReps: 5, sets: [set(5, 5), set(6, 5)] },
    );

    const result = mergePlanTextMetadata(splitPlan, metadataPlanText([
      'Set: Top Single | sets=1 | reps=1 | percentage: 88',
      'Set: Top Set | sets=3 | reps=3 | percentage: 78',
      'Set: Back-off | sets=2 | reps=5 | percentage: 70',
    ]));

    expect(result.weeks[0].days[0].exercises).toEqual([
      expect.objectContaining({ exerciseNameEn: 'TEST Squat Pattern', sets: [
        expect.objectContaining({ setLabel: 'Top Single', targetReps: 1, targetPercent: 88 }),
        expect.objectContaining({ setLabel: 'Top Set', targetReps: 3, targetPercent: 78 }),
        expect.objectContaining({ setLabel: 'Top Set', targetReps: 3, targetPercent: 78 }),
        expect.objectContaining({ setLabel: 'Top Set', targetReps: 3, targetPercent: 78 }),
        expect.objectContaining({ setLabel: 'Back-off', targetReps: 5, targetPercent: 70 }),
        expect.objectContaining({ setLabel: 'Back-off', targetReps: 5, targetPercent: 70 }),
      ] }),
    ]);
  });

  it('fails before any save or ack caller can run when the raw exercise anchor is ambiguous', () => {
    const duplicateRawPlan = [
      metadataPlanText(['Set: Top Single | sets: 1 | reps: 1']),
      'Exercise: TEST Squat Pattern',
      'Set: Back-off | sets: 1 | reps: 5',
    ].join('\n');

    expect(() => mergePlanTextMetadata(importedPlan([set(1, 1), set(2, 5)]), duplicateRawPlan)).toThrow('原始 planText 的动作锚点不唯一');
  });
});
