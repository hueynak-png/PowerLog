import { buildRestReminderPayload, formatWeightKg } from './restReminderPayload';
import type { BuildRestReminderInput } from './restReminderPayload';

type ReminderSet = BuildRestReminderInput['exercises'][number]['sets'][number];

const makeSet = (
  overrides: Partial<ReminderSet> & Pick<ReminderSet, 'id' | 'setNumber'>,
): ReminderSet => ({
  plannedWeight: null,
  plannedReps: null,
  plannedRepRange: null,
  plannedRpe: null,
  plannedPercent: null,
  setLabel: null,
  isWarmup: false,
  completed: false,
  ...overrides,
});

const makeExercise = (
  sets: ReminderSet[],
  overrides: Partial<BuildRestReminderInput['exercises'][number]> = {},
): BuildRestReminderInput['exercises'][number] => ({
  id: 'ex-1',
  exercise: { nameEn: 'Bench Press', nameZh: '卧推' },
  sets,
  ...overrides,
});

const makeInput = (
  overrides: Partial<BuildRestReminderInput> = {},
): BuildRestReminderInput => ({
  exercises: [
    makeExercise([
      makeSet({
        id: 'set-1',
        setNumber: 1,
        plannedWeight: 80,
        plannedReps: 8,
        plannedRpe: 8,
        completed: true,
      }),
      makeSet({
        id: 'set-2',
        setNumber: 2,
        plannedWeight: 100,
        plannedReps: 5,
        plannedRpe: 8.5,
      }),
      makeSet({
        id: 'set-3',
        setNumber: 3,
        plannedWeight: 80,
        plannedReps: 8,
        plannedRpe: 8,
      }),
      makeSet({
        id: 'set-4',
        setNumber: 4,
        plannedWeight: 80,
        plannedReps: 8,
        plannedRpe: 8,
      }),
    ]),
  ],
  nextTarget: { setId: 'set-3', exerciseId: 'ex-1' },
  sessionId: 'sess-1',
  locale: 'zh-CN',
  ...overrides,
});

describe('formatWeightKg', () => {
  it('formats whole and decimal weights without trailing zeros', () => {
    expect(formatWeightKg(80)).toBe('80kg');
    expect(formatWeightKg(82.5)).toBe('82.5kg');
    expect(formatWeightKg(100.0)).toBe('100kg');
  });
});

describe('buildRestReminderPayload in zh-CN', () => {
  it('builds the payload for a weighted set with reps and RPE', () => {
    const payload = buildRestReminderPayload(makeInput());

    expect(payload.title).toBe('休息结束 · 第 3/4 组');
    expect(payload.body).toContain('卧推');
    expect(payload.body).toContain('80kg × 8次');
    expect(payload.body).toContain('@ RPE 8');
    expect(payload.url).toBe('/workout/sess-1');
    expect(payload.nextSetSummary.startsWith('下一组：')).toBe(true);
  });

  it('includes rep range and percentage of 1RM', () => {
    const payload = buildRestReminderPayload(
      makeInput({
        exercises: [
          makeExercise([
            makeSet({
              id: 'set-1',
              setNumber: 1,
              plannedRepRange: '8-10',
              plannedPercent: 75,
            }),
          ]),
        ],
        nextTarget: { setId: 'set-1', exerciseId: 'ex-1' },
      }),
    );

    expect(payload.body).toContain('8-10次');
    expect(payload.body).toContain('@ 75% 1RM');
  });

  it('marks warmup sets', () => {
    const payload = buildRestReminderPayload(
      makeInput({
        exercises: [
          makeExercise([
            makeSet({
              id: 'set-1',
              setNumber: 1,
              plannedWeight: 40,
              plannedReps: 10,
              isWarmup: true,
            }),
          ]),
        ],
        nextTarget: { setId: 'set-1', exerciseId: 'ex-1' },
      }),
    );

    expect(payload.body).toContain('(热身)');
  });

  it('omits weight cleanly for bodyweight/no-weight sets', () => {
    const payload = buildRestReminderPayload(
      makeInput({
        exercises: [
          makeExercise([
            makeSet({
              id: 'set-1',
              setNumber: 1,
              plannedWeight: null,
              plannedReps: 12,
            }),
          ]),
        ],
        nextTarget: { setId: 'set-1', exerciseId: 'ex-1' },
      }),
    );

    expect(payload.body).toContain('12次');
    expect(payload.body).not.toContain('×');
    expect(payload.body).not.toContain('kg');
  });

  it('handles no next target when all planned sets are complete', () => {
    const payload = buildRestReminderPayload(makeInput({ nextTarget: null }));

    expect(payload.title).toBe('本组休息结束');
    expect(payload.body).toContain('所有计划组已完成');
  });
});

describe('buildRestReminderPayload in en', () => {
  it('builds the English payload with exercise name and prescription', () => {
    const payload = buildRestReminderPayload(
      makeInput({
        locale: 'en',
        nextTarget: { setId: 'set-2', exerciseId: 'ex-1' },
      }),
    );

    expect(payload.title).toBe('Rest Done · Set 2/4');
    expect(payload.body).toContain('Bench Press');
    expect(payload.body).not.toContain('卧推');
    expect(payload.body).toContain('100kg × 5 reps @ RPE 8.5');
    expect(payload.nextSetSummary.startsWith('Next: ')).toBe(true);
  });

  it('handles no next target', () => {
    const payload = buildRestReminderPayload(
      makeInput({
        locale: 'en',
        nextTarget: null,
      }),
    );

    expect(payload.title).toBe('Rest Done');
    expect(payload.body).toContain('All planned sets are complete');
  });
});
