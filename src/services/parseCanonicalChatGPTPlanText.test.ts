import { parseCanonicalChatGPTPlanText } from './parseCanonicalChatGPTPlanText';

const canonicalPlan = (overrides: { replace?: (text: string) => string } = {}): string => {
  const weeks = Array.from({ length: 5 }, (_, weekIndex) => {
    const weekNumber = weekIndex + 1;
    const phase = weekNumber === 5 ? 'Deload' : weekNumber === 4 ? 'Realization' : weekNumber === 3 ? 'Intensification' : 'Accumulation';
    const days = Array.from({ length: 4 }, (_, dayIndex) => {
      const dayNumber = dayIndex + 1;
      return [
        `Day ${dayNumber} | TEST ${weekNumber}-${dayNumber} Squat Pattern`,
        `DayNotes: TEST day ${weekNumber}-${dayNumber} note.`,
        'Exercise: TEST Squat Pattern',
        'Variation: Paused Squat',
        'ExerciseNotes: TEST exercise note.',
        'Set: top_single | sets=1 | reps=1 | rpe=7.5 | percentage=85 | weightKg=160 | restSeconds=180',
        'SetNotes: TEST top note.',
        'Set: backoff | sets=2 | reps=5 | rpe=7 | percentage=72.5 | weightKg=135.5 | restSeconds=150',
        'SetNotes: TEST back-off note.',
      ].join('\n');
    }).join('\n\n');
    return [`Week ${weekNumber}`, `WeekPhase: ${phase}`, `WeekNotes: TEST week ${weekNumber} note.`, days].join('\n');
  }).join('\n\n');
  const text = ['Plan: TEST 5-Week Plan', 'DurationWeeks: 5', 'PlanNotes: TEST plan note.', weeks].join('\n\n');
  return overrides.replace ? overrides.replace(text) : text;
};

describe('parseCanonicalChatGPTPlanText', () => {
  it('parses complete ChatGPT canonical plan text without AI', () => {
    const result = parseCanonicalChatGPTPlanText(canonicalPlan());
    expect(result).toMatchObject({ name: 'TEST 5-Week Plan', description: 'TEST plan note.' });
    expect(result.weeks).toHaveLength(5);
    expect(result.weeks.flatMap((week) => week.days)).toHaveLength(20);
    expect(result.weeks[4]).toMatchObject({ phase: 'deload', focus: 'Deload', notes: 'TEST week 5 note.' });
    expect(result.weeks[0].days[0]).toMatchObject({ title: 'TEST 1-1 Squat Pattern', notes: 'TEST day 1-1 note.' });
    expect(result.weeks[0].days[0].exercises[0]).toMatchObject({ exerciseNameEn: 'TEST Squat Pattern', variation: 'Paused Squat', notes: 'TEST exercise note.', targetSets: 3 });
    expect(result.weeks[0].days[0].exercises[0].sets).toEqual([
      expect.objectContaining({ setLabel: 'Top Single', targetReps: 1, targetRpe: 7.5, targetPercent: 85, targetLoad: 160, restSeconds: 180, notes: 'TEST top note.' }),
      expect.objectContaining({ setLabel: 'Back-off', targetReps: 5, targetPercent: 72.5, targetLoad: 135.5, restSeconds: 150, notes: 'TEST back-off note.' }),
      expect.objectContaining({ setLabel: 'Back-off', targetReps: 5, targetPercent: 72.5, targetLoad: 135.5, restSeconds: 150, notes: 'TEST back-off note.' }),
    ]);
  });

  it('does not call AI parse for canonical ChatGPT pending text', () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    parseCanonicalChatGPTPlanText(canonicalPlan());
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('accepts CRLF, trailing whitespace, and Set key order changes', () => {
    const text = canonicalPlan({ replace: (value) => value
      .replace('Set: top_single | sets=1 | reps=1 | rpe=7.5 | percentage=85 | weightKg=160 | restSeconds=180', 'Set: top_single | restSeconds=180 | weightKg=160 | percentage=85 | reps=1 | sets=1 | rpe=7.5')
      .replace(/\n/g, '\r\n')
      .replace('Plan: TEST 5-Week Plan', 'Plan: TEST 5-Week Plan   ') });
    expect(parseCanonicalChatGPTPlanText(text).weeks[0].days[0].exercises[0].sets[0]).toMatchObject({ targetPercent: 85, targetLoad: 160, restSeconds: 180 });
  });

  it.each([
    ['unknown line', (text: string) => `${text}\nUnexpected: value`, '未知非空行'],
    ['unknown set key', (text: string) => text.replace('rpe=7.5', 'tempo=301'), '未知字段'],
    ['duplicate set key', (text: string) => text.replace('rpe=7.5', 'rpe=7.5 | rpe=8'), '重复字段'],
    ['missing sets', (text: string) => text.replace('sets=1 | ', ''), 'sets 必须是纯数字'],
    ['missing reps', (text: string) => text.replace('reps=1 | ', ''), 'reps 必须是纯数字'],
    ['invalid rpe', (text: string) => text.replace('rpe=7.5', 'rpe=10.5'), 'rpe 超出允许范围'],
    ['invalid percentage', (text: string) => text.replace('percentage=85', 'percentage=101'), 'percentage 超出允许范围'],
    ['negative load', (text: string) => text.replace('weightKg=160', 'weightKg=-1'), 'weightKg 必须是纯数字'],
    ['negative rest', (text: string) => text.replace('restSeconds=180', 'restSeconds=-1'), 'restSeconds 必须是纯数字'],
    ['duplicate week', (text: string) => text.replace('Week 2', 'Week 1'), 'Week 1 重复'],
    ['missing exercise set', (text: string) => text.replace(/Set: top_single[^\n]*\nSetNotes:[^\n]*\nSet: backoff[^\n]*\nSetNotes:[^\n]*/, ''), '缺少 Set'],
    ['duration mismatch', (text: string) => text.replace('DurationWeeks: 5', 'DurationWeeks: 4'), '实际解析 5 周'],
    ['ellipsis', (text: string) => text.replace('TEST plan note.', '...'), '不允许省略'],
  ])('fails closed on %s', (_name, replace, message) => {
    expect(() => parseCanonicalChatGPTPlanText(canonicalPlan({ replace }))).toThrow(message);
  });

  it('rejects a day before WeekPhase and an incomplete Day', () => {
    expect(() => parseCanonicalChatGPTPlanText(canonicalPlan({ replace: (text) => text.replace('WeekPhase: Accumulation\n', '') }))).toThrow('Day 之前必须有 Week 和 WeekPhase');
    expect(() => parseCanonicalChatGPTPlanText(canonicalPlan({ replace: (text) => text.replace(/Exercise: TEST Squat Pattern[\s\S]*?SetNotes: TEST back-off note\./, '') }))).toThrow('缺少 Exercise');
  });
});
